//! 时间线 UI 组件（对应 `packages/app/src/session/timeline/**`）。
//!
//! 上半部分是滚动跟随状态机的纯逻辑移植（`timeline/machine.ts`），
//! 下半部分只负责把 [`SessionModel`] 渲染成气泡、工具卡片、工作步骤和流式光标；
//! 颜色与尺寸全部来自 [`Theme`]，基础控件复用 [`ui::widgets`]。

use std::collections::HashSet;
use std::rc::Rc;

use gpui::{AnyElement, App, ClickEvent, Div, FontWeight, Window, div, prelude::*, px};
use serde_json::Value;
use ui::theme::Theme;
use ui::widgets;

use super::model::{
    ExecutionState, MessagePart, SessionModel, TimelineMessage, ToolPart, ToolStatus,
    WorkingStep,
};

/// 距离底部不超过该值就算“在末尾”。
pub const END_EPSILON: f32 = 0.5;
/// 页面缩放时滚动位置可能离底部最多 4px。
pub const ZOOM_SLACK: f32 = 4.0;
/// 滚动范围不超过该值表示内容没有溢出。
pub const MIN_OVERFLOW: f32 = 1.0;

/// 揭示出来的工具调用或恢复到的行，其顶部在用户主动滚动前保持不动。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FollowAnchor {
    pub key: String,
    pub part_id: Option<String>,
}

impl FollowAnchor {
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            part_id: None,
        }
    }

    pub fn with_part(key: impl Into<String>, part_id: Option<String>) -> Self {
        Self {
            key: key.into(),
            part_id,
        }
    }
}

/// 用户与时间线的接触方式。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FollowGesture {
    Pointer,
    Touch,
    NestedTouch,
    Momentum,
}

#[derive(Clone, Debug, PartialEq)]
pub enum FollowState {
    /// 把最新内容保持在视图底部。
    Following { gesture: Option<FollowGesture> },
    /// 仍在跟随，下一帧会排队滚动到底部。
    Returning {
        attempt: u32,
        gesture: Option<FollowGesture>,
    },
    /// 保持用户当前的位置。
    Detached {
        gesture: Option<FollowGesture>,
        end_pending: bool,
    },
    /// 把展开的工具调用固定在原位。
    Anchored { anchor: FollowAnchor },
    /// 本次激活仍欠一次落到底部的滚动。
    Landing { deadline: u64 },
}

#[derive(Clone, Debug, PartialEq)]
pub enum FollowEvent {
    Follow,
    ReturnStart { attempt: u32 },
    ReturnRun { attempt: u32 },
    Detach,
    Anchor(FollowAnchor),
    Release,
    ScrollIntent { upward: bool, overflow: bool },
    PointerDown,
    PointerUp,
    TouchStart { nested: bool },
    TouchDrag { overflow: bool },
    TouchEnd { scrolling: bool },
    Scroll {
        scroll_top: f32,
        previous_top: f32,
        max_scroll: f32,
        previous_max_scroll: f32,
    },
    ScrollSettled { at_reachable_end: bool },
    LandingStart { deadline: u64 },
    LandingCancel,
    Landed,
    LandingExpire { now: u64 },
}

pub fn create_follow_state() -> FollowState {
    FollowState::Following { gesture: None }
}

/// 纯状态迁移；不适用的事件返回等价状态。
pub fn transition_follow(state: &FollowState, event: &FollowEvent) -> FollowState {
    match event {
        FollowEvent::Anchor(anchor) => FollowState::Anchored {
            anchor: anchor.clone(),
        },
        FollowEvent::LandingStart { deadline } => FollowState::Landing {
            deadline: *deadline,
        },
        FollowEvent::LandingCancel => match state {
            FollowState::Landing { .. } => detached_state(None, false),
            _ => state.clone(),
        },
        FollowEvent::Landed => match state {
            FollowState::Landing { .. } => following_state(None),
            _ => state.clone(),
        },
        FollowEvent::LandingExpire { now } => match state {
            FollowState::Landing { deadline } if *now >= *deadline => detached_state(None, false),
            _ => state.clone(),
        },
        FollowEvent::ReturnStart { attempt } => FollowState::Returning {
            attempt: *attempt,
            gesture: match state {
                FollowState::Anchored { .. } | FollowState::Landing { .. } => None,
                _ => contact(state_gesture(state)),
            },
        },
        FollowEvent::ReturnRun { attempt } => match state {
            FollowState::Returning {
                attempt: current,
                gesture,
            } if current == attempt => following_state(gesture.clone()),
            _ => state.clone(),
        },
        FollowEvent::Follow => match state {
            FollowState::Anchored { .. } => following_state(None),
            FollowState::Detached { gesture, .. } => following_state(contact(gesture.clone())),
            FollowState::Following { .. } => {
                with_gesture(state, contact(state_gesture(state)))
            }
            _ => state.clone(),
        },
        _ => match state {
            FollowState::Anchored { .. } => release_anchor(state, event),
            _ => transition_unanchored(state, event),
        },
    }
}

fn transition_unanchored(state: &FollowState, event: &FollowEvent) -> FollowState {
    match event {
        FollowEvent::Detach => {
            if matches!(state, FollowState::Detached { .. }) {
                state.clone()
            } else {
                let gesture = match state {
                    FollowState::Landing { .. } => None,
                    _ => state_gesture(state),
                };
                detached_state(gesture, false)
            }
        }
        FollowEvent::Release => match state {
            FollowState::Landing { .. } => detached_state(None, false),
            _ => with_gesture(state, contact(state_gesture(state))),
        },
        FollowEvent::ScrollIntent { upward, overflow } => {
            if *upward && *overflow && !matches!(state, FollowState::Detached { .. }) {
                let gesture = match state {
                    FollowState::Landing { .. } => None,
                    _ => state_gesture(state),
                };
                detached_state(gesture, false)
            } else {
                state.clone()
            }
        }
        FollowEvent::PointerDown => {
            if matches!(state, FollowState::Landing { .. }) {
                detached_state(Some(FollowGesture::Pointer), false)
            } else if touch_held(state_gesture(state).as_ref()) {
                state.clone()
            } else {
                with_gesture(state, Some(FollowGesture::Pointer))
            }
        }
        FollowEvent::PointerUp => {
            if !matches!(state, FollowState::Landing { .. })
                && state_gesture(state) == Some(FollowGesture::Pointer)
            {
                with_gesture(state, None)
            } else {
                state.clone()
            }
        }
        FollowEvent::TouchStart { nested } => {
            let gesture = if *nested {
                FollowGesture::NestedTouch
            } else {
                FollowGesture::Touch
            };
            with_gesture(state, Some(gesture))
        }
        FollowEvent::TouchDrag { overflow } => {
            if !matches!(state, FollowState::Detached { .. } | FollowState::Landing { .. })
                && state_gesture(state) == Some(FollowGesture::Touch)
                && *overflow
            {
                detached_state(Some(FollowGesture::Touch), false)
            } else {
                state.clone()
            }
        }
        FollowEvent::TouchEnd { scrolling } => {
            if !matches!(state, FollowState::Landing { .. })
                && touch_held(state_gesture(state).as_ref())
            {
                let gesture = if *scrolling {
                    Some(FollowGesture::Momentum)
                } else {
                    None
                };
                with_gesture(state, gesture)
            } else {
                state.clone()
            }
        }
        FollowEvent::Scroll {
            scroll_top,
            previous_top,
            max_scroll,
            previous_max_scroll,
        } => scrolled(
            state,
            *scroll_top,
            *previous_top,
            *max_scroll,
            *previous_max_scroll,
        ),
        FollowEvent::ScrollSettled { at_reachable_end } => {
            settled(state, *at_reachable_end)
        }
        _ => state.clone(),
    }
}

pub fn is_following(state: &FollowState) -> bool {
    matches!(
        state,
        FollowState::Following { .. }
            | FollowState::Returning { .. }
            | FollowState::Landing { .. }
    )
}

pub fn follow_anchor(state: &FollowState) -> Option<&FollowAnchor> {
    match state {
        FollowState::Anchored { anchor } => Some(anchor),
        _ => None,
    }
}

/// iOS 在惯性滚动结束前会延迟应用滚动位置，因此需要延迟尺寸补偿。
pub fn defers_adjustments(state: &FollowState) -> bool {
    match state {
        FollowState::Detached { gesture: Some(gesture), .. } => *gesture != FollowGesture::Pointer,
        _ => false,
    }
}

/// 探测缩放后的底部会写 `scrollTop`，因此要等滚动停下且手指抬起。
pub fn needs_end_probe(state: &FollowState) -> bool {
    match state {
        FollowState::Detached {
            gesture,
            end_pending: true,
        } => !touch_held(gesture.as_ref()),
        _ => false,
    }
}

fn release_anchor(state: &FollowState, event: &FollowEvent) -> FollowState {
    match event {
        FollowEvent::Release | FollowEvent::ScrollIntent { .. } => detached_state(None, false),
        FollowEvent::PointerDown => detached_state(Some(FollowGesture::Pointer), false),
        FollowEvent::TouchStart { nested } => detached_state(
            Some(if *nested {
                FollowGesture::NestedTouch
            } else {
                FollowGesture::Touch
            }),
            false,
        ),
        _ => state.clone(),
    }
}

fn scrolled(
    state: &FollowState,
    scroll_top: f32,
    previous_top: f32,
    max_scroll: f32,
    previous_max_scroll: f32,
) -> FollowState {
    if matches!(state, FollowState::Landing { .. }) {
        return state.clone();
    }
    let arrived = scroll_top > previous_top + END_EPSILON || max_scroll < previous_max_scroll;
    let moved_up = scroll_top < previous_top - END_EPSILON;
    let at_end = (max_scroll <= MIN_OVERFLOW && previous_max_scroll > MIN_OVERFLOW)
        || (arrived && max_scroll - scroll_top <= END_EPSILON);
    let gesture = state_gesture(state);

    let FollowState::Detached {
        gesture: current_gesture,
        end_pending: previous_end_pending,
    } = state
    else {
        return if !at_end && moved_up && gesture.is_some() {
            detached_state(gesture, false)
        } else {
            state.clone()
        };
    };

    if at_end {
        return following_state(current_gesture.clone());
    }
    let end_pending = if arrived
        && max_scroll - scroll_top <= ZOOM_SLACK
        && !(moved_up && current_gesture.is_some())
    {
        true
    } else if scroll_top < previous_top {
        false
    } else {
        *previous_end_pending
    };
    if end_pending == *previous_end_pending {
        state.clone()
    } else {
        detached_state(current_gesture.clone(), end_pending)
    }
}

fn settled(state: &FollowState, at_reachable_end: bool) -> FollowState {
    if matches!(state, FollowState::Landing { .. }) {
        return state.clone();
    }
    let gesture = state_gesture(state);
    if touch_held(gesture.as_ref()) {
        return state.clone();
    }
    let gesture = contact(gesture);
    match state {
        FollowState::Detached {
            end_pending: true, ..
        } => {
            if at_reachable_end {
                following_state(gesture)
            } else {
                detached_state(gesture, false)
            }
        }
        _ => with_gesture(state, gesture),
    }
}

fn following_state(gesture: Option<FollowGesture>) -> FollowState {
    FollowState::Following { gesture }
}

fn detached_state(gesture: Option<FollowGesture>, end_pending: bool) -> FollowState {
    FollowState::Detached {
        gesture,
        end_pending,
    }
}

fn state_gesture(state: &FollowState) -> Option<FollowGesture> {
    match state {
        FollowState::Following { gesture }
        | FollowState::Returning { gesture, .. }
        | FollowState::Detached { gesture, .. } => gesture.clone(),
        FollowState::Anchored { .. } | FollowState::Landing { .. } => None,
    }
}

fn with_gesture(state: &FollowState, gesture: Option<FollowGesture>) -> FollowState {
    if matches!(state, FollowState::Landing { .. }) {
        return detached_state(gesture, false);
    }
    if state_gesture(state) == gesture {
        return state.clone();
    }
    match state {
        FollowState::Following { .. } => following_state(gesture),
        FollowState::Detached { end_pending, .. } => detached_state(gesture, *end_pending),
        FollowState::Returning { attempt, .. } => FollowState::Returning {
            attempt: *attempt,
            gesture,
        },
        FollowState::Anchored { .. } => state.clone(),
        FollowState::Landing { .. } => detached_state(gesture, false),
    }
}

/// 只有仍在接触期间才保留手势，惯性滚动结束。
fn contact(gesture: Option<FollowGesture>) -> Option<FollowGesture> {
    gesture.filter(|item| *item != FollowGesture::Momentum)
}

fn touch_held(gesture: Option<&FollowGesture>) -> bool {
    matches!(
        gesture,
        Some(FollowGesture::Touch) | Some(FollowGesture::NestedTouch)
    )
}

/// 时间线交互回调；由 [`Screen`](crate::session::Screen) 组装。
pub struct TimelineHandlers {
    pub toggle_tool: Rc<dyn Fn(String, &ClickEvent, &mut Window, &mut App)>,
}

impl std::fmt::Debug for TimelineHandlers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TimelineHandlers").finish_non_exhaustive()
    }
}

/// 渲染完整时间线（不含外层滚动容器）。
pub fn render(
    theme: &Theme,
    model: &SessionModel,
    expanded_tools: &HashSet<String>,
    handlers: &TimelineHandlers,
) -> AnyElement {
    let messages = model
        .visible_messages()
        .map(|message| render_message(theme, message, expanded_tools, handlers))
        .collect::<Vec<_>>();

    let mut column = div().flex().flex_col().gap(px(16.)).w_full();
    if messages.is_empty() {
        column = column.child(widgets::empty_state(
            theme,
            "还没有消息",
            "发送一条消息开始新的对话。",
        ));
    } else {
        column = column.children(messages);
    }
    if let Some(step) = model.working_step() {
        column = column.child(working_step_row(theme, &step));
    }
    if let Some(retry) = &model.retry {
        column = column.child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(widgets::badge(theme, "重试", widgets::BadgeVariant::Subtle))
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.colors.text_secondary)
                        .child(format!(
                            "第 {} 次重试：{}",
                            retry.attempt, retry.error.message
                        )),
                ),
        );
    }
    if let ExecutionState::Failed(error) = &model.execution {
        column = column.child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.danger)
                .child(format!("执行失败：{}", error.message)),
        );
    }
    column.into_any_element()
}

fn render_message(
    theme: &Theme,
    message: &TimelineMessage,
    expanded_tools: &HashSet<String>,
    handlers: &TimelineHandlers,
) -> AnyElement {
    if message.is_user() {
        return user_bubble(theme, message);
    }
    assistant_message(theme, message, expanded_tools, handlers)
}

fn user_bubble(theme: &Theme, message: &TimelineMessage) -> AnyElement {
    let mut bubble = div().flex().flex_col().gap(px(6.));
    let text = message.text();
    if !text.is_empty() {
        bubble = bubble.child(
            div()
                .text_size(px(14.))
                .line_height(px(22.))
                .text_color(theme.colors.text_base)
                .child(text),
        );
    }
    for part in &message.parts {
        if let MessagePart::File(file) = part {
            let label = file
                .name
                .clone()
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| file.uri.clone());
            bubble = bubble.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(widgets::badge(theme, label, widgets::BadgeVariant::Subtle)),
            );
        }
    }
    div()
        .flex()
        .justify_end()
        .w_full()
        .child(
            div()
                .max_w(px(520.))
                .px(px(12.))
                .py(px(8.))
                .rounded(theme.layout.menu_radius)
                .bg(theme.colors.raised_bg)
                .border_1()
                .border_color(theme.colors.hairline)
                .child(bubble),
        )
        .into_any_element()
}

fn assistant_message(
    theme: &Theme,
    message: &TimelineMessage,
    expanded_tools: &HashSet<String>,
    handlers: &TimelineHandlers,
) -> AnyElement {
    let mut column = div().flex().flex_col().gap(px(8.)).w_full();
    for part in &message.parts {
        let element = match part {
            MessagePart::Text(text) => text_block(theme, text),
            MessagePart::Reasoning(reasoning) => reasoning_block(theme, reasoning),
            MessagePart::Tool(tool) => tool_card(theme, tool, expanded_tools, handlers),
            MessagePart::File(file) => file_chip(theme, file),
        };
        column = column.child(element);
    }
    if message.parts.is_empty() && message.streaming {
        column = column.child(stream_cursor(theme));
    }
    column.into_any_element()
}

fn text_block(theme: &Theme, part: &super::model::TextPart) -> AnyElement {
    let mut block = div().flex().flex_col().gap(px(4.)).w_full();
    if let Some(title) = part
        .step_title
        .as_deref()
        .map(str::trim)
        .filter(|title| !title.is_empty())
    {
        block = block.child(widgets::section_label(theme, "步骤"));
        block = block.child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.text_muted)
                .child(title.to_owned()),
        );
    }
    let row = div()
        .flex()
        .flex_wrap()
        .items_end()
        .gap(px(2.))
        .child(
            div()
                .text_size(px(14.))
                .line_height(px(22.))
                .text_color(theme.colors.text_base)
                .child(part.text.clone()),
        )
        .when(part.streaming, |el| el.child(stream_cursor(theme)));
    block.child(row).into_any_element()
}

fn reasoning_block(theme: &Theme, part: &super::model::ReasoningPart) -> AnyElement {
    let mut block = div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .p(px(8.))
        .rounded(theme.layout.menu_item_radius)
        .bg(theme.colors.raised_bg)
        .child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_secondary)
                .child("思考过程"),
        );
    if !part.text.trim().is_empty() {
        block = block.child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.text_secondary)
                .child(part.text.clone()),
        );
    }
    if part.streaming {
        block = block.child(stream_cursor(theme));
    }
    block.into_any_element()
}

fn file_chip(theme: &Theme, file: &super::model::FilePart) -> AnyElement {
    let label = file
        .name
        .clone()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| file.uri.clone());
    div()
        .flex()
        .items_center()
        .gap(px(6.))
        .child(widgets::badge(theme, label, widgets::BadgeVariant::Subtle))
        .into_any_element()
}

fn stream_cursor(theme: &Theme) -> Div {
    div()
        .w(px(7.))
        .h(px(15.))
        .rounded(px(2.))
        .bg(theme.colors.accent)
}

fn status_text(theme: &Theme, status: &ToolStatus) -> (&'static str, gpui::Rgba) {
    match status {
        ToolStatus::Inputting(_) => ("生成参数中", theme.colors.text_muted),
        ToolStatus::Running(_) => ("运行中", theme.colors.accent),
        ToolStatus::Succeeded { .. } => ("已完成", theme.colors.success),
        ToolStatus::Failed { .. } => ("失败", theme.colors.danger),
    }
}

fn tool_card(
    theme: &Theme,
    tool: &ToolPart,
    expanded_tools: &HashSet<String>,
    handlers: &TimelineHandlers,
) -> AnyElement {
    let (label, color) = status_text(theme, &tool.status);
    let open = expanded_tools.contains(&tool.id);
    let handler = handlers.toggle_tool.clone();
    let tool_id = tool.id.clone();

    let header = div()
        .flex()
        .items_center()
        .gap(px(8.))
        .w_full()
        .child(
            div()
                .text_size(px(13.))
                .line_height(px(20.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(if tool.name.is_empty() {
                    "工具调用".to_owned()
                } else {
                    tool.name.clone()
                }),
        )
        .child(widgets::badge(theme, label, widgets::BadgeVariant::Neutral))
        .child(
            div()
                .text_size(px(12.))
                .text_color(color)
                .child(if open { "▾" } else { "▸" }),
        );

    let mut card = div()
        .id(format!("session-tool-{}", tool.id))
        .flex()
        .flex_col()
        .gap(px(8.))
        .w_full()
        .p(px(10.))
        .rounded(theme.layout.menu_item_radius)
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(move |event, window, cx| {
            handler(tool_id.clone(), event, window, cx);
        })
        .child(header);

    if open {
        card = card.child(tool_detail(theme, &tool.status));
    }
    card.into_any_element()
}

fn tool_detail(theme: &Theme, status: &ToolStatus) -> Div {
    let mut detail = div().flex().flex_col().gap(px(6.)).w_full();
    match status {
        ToolStatus::Inputting(raw) if !raw.is_empty() => {
            detail = detail.child(detail_label(theme, "参数"));
            detail = detail.child(code_block(theme, raw.clone(), theme.colors.text_secondary));
        }
        ToolStatus::Inputting(_) => {
            detail = detail.child(detail_label(theme, "参数"));
        }
        ToolStatus::Running(input) => {
            detail = detail.child(detail_label(theme, "参数"));
            detail = detail.child(code_block(theme, format_json(input), theme.colors.text_secondary));
        }
        ToolStatus::Succeeded { input, output } => {
            detail = detail.child(detail_label(theme, "参数"));
            detail = detail.child(code_block(theme, format_json(input), theme.colors.text_secondary));
            detail = detail.child(detail_label(theme, "结果"));
            detail = detail.child(code_block(theme, output.clone(), theme.colors.text_secondary));
        }
        ToolStatus::Failed { input, error } => {
            let has_input = !input.is_null();
            if has_input {
                detail = detail.child(detail_label(theme, "参数"));
                detail =
                    detail.child(code_block(theme, format_json(input), theme.colors.text_secondary));
            }
            detail = detail.child(detail_label(theme, "错误"));
            detail = detail.child(code_block(theme, error.message.clone(), theme.colors.danger));
        }
    }
    detail
}

fn detail_label(theme: &Theme, text: &'static str) -> Div {
    div()
        .text_size(px(11.))
        .line_height(px(16.))
        .text_color(theme.colors.text_muted)
        .child(text)
}

fn code_block(theme: &Theme, text: String, color: gpui::Rgba) -> Div {
    div()
        .w_full()
        .p(px(8.))
        .rounded(theme.layout.menu_item_radius)
        .bg(theme.colors.main_bg)
        .text_size(px(12.))
        .line_height(px(18.))
        .text_color(color)
        .child(text)
}

fn format_json(value: &Value) -> String {
    if value.is_null() {
        return String::new();
    }
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

fn working_step_row(theme: &Theme, step: &WorkingStep) -> AnyElement {
    let label = step
        .label
        .clone()
        .filter(|label| !label.is_empty())
        .unwrap_or_else(|| step.kind.label().to_owned());
    let mut row = div().flex().items_center().gap(px(8.));
    if step.running {
        row = row.child(widgets::spinner(theme));
    }
    row = row.child(
        div()
            .text_size(px(13.))
            .line_height(px(20.))
            .text_color(theme.colors.text_secondary)
            .child(label),
    );
    if let Some(detail) = step
        .detail
        .as_deref()
        .map(str::trim)
        .filter(|detail| !detail.is_empty())
    {
        row = row.child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.text_muted)
                .child(detail.to_owned()),
        );
    }
    if let Some(path) = step.path.as_deref().or(step.file.as_deref()) {
        row = row.child(widgets::badge(theme, path.to_owned(), widgets::BadgeVariant::Subtle));
    }
    if step.extra_files > 0 {
        row = row.child(widgets::badge(
            theme,
            format!("+{}", step.extra_files),
            widgets::BadgeVariant::Subtle,
        ));
    }
    row.into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detached() -> FollowState {
        transition_follow(
            &create_follow_state(),
            &FollowEvent::ScrollIntent {
                upward: true,
                overflow: true,
            },
        )
    }

    #[test]
    fn upward_scroll_detaches_only_when_overflowing() {
        let following = create_follow_state();
        let same = transition_follow(
            &following,
            &FollowEvent::ScrollIntent {
                upward: true,
                overflow: false,
            },
        );
        assert_eq!(same, following);

        let left = transition_follow(
            &following,
            &FollowEvent::ScrollIntent {
                upward: true,
                overflow: true,
            },
        );
        assert!(matches!(
            left,
            FollowState::Detached {
                end_pending: false,
                ..
            }
        ));
        assert!(!is_following(&left));
    }

    #[test]
    fn returning_ignores_stale_attempts_and_follow_resumes() {
        let start = transition_follow(&detached(), &FollowEvent::ReturnStart { attempt: 2 });
        assert_eq!(
            start,
            FollowState::Returning {
                attempt: 2,
                gesture: None
            }
        );
        let stale = transition_follow(&start, &FollowEvent::ReturnRun { attempt: 1 });
        assert_eq!(stale, start);
        let run = transition_follow(&start, &FollowEvent::ReturnRun { attempt: 2 });
        assert!(is_following(&run));

        let followed = transition_follow(&detached(), &FollowEvent::Follow);
        assert_eq!(
            followed,
            FollowState::Following { gesture: None }
        );
    }

    #[test]
    fn anchoring_holds_until_reader_input_releases_it() {
        let anchor = FollowAnchor::with_part("msg-1", Some("tool-1".to_owned()));
        let anchored = transition_follow(&create_follow_state(), &FollowEvent::Anchor(anchor.clone()));
        assert_eq!(follow_anchor(&anchored), Some(&anchor));

        // 内容变化导致的滚动不会释放锚点。
        assert_eq!(
            transition_follow(
                &anchored,
                &FollowEvent::Scroll {
                    scroll_top: 120.,
                    previous_top: 100.,
                    max_scroll: 200.,
                    previous_max_scroll: 200.,
                }
            ),
            anchored
        );
        assert_eq!(transition_follow(&anchored, &FollowEvent::PointerUp), anchored);

        let released = transition_follow(&anchored, &FollowEvent::PointerDown);
        assert_eq!(
            released,
            FollowState::Detached {
                gesture: Some(FollowGesture::Pointer),
                end_pending: false
            }
        );
        assert_eq!(
            transition_follow(&released, &FollowEvent::PointerUp),
            FollowState::Detached {
                gesture: None,
                end_pending: false
            }
        );

        // 用户的滚轮输入会直接释放锚点。
        assert_eq!(
            transition_follow(
                &anchored,
                &FollowEvent::ScrollIntent {
                    upward: false,
                    overflow: true,
                }
            ),
            FollowState::Detached {
                gesture: None,
                end_pending: false
            }
        );
    }

    #[test]
    fn scrolling_back_to_the_end_resumes_following() {
        let state = detached();
        let arrived = transition_follow(
            &state,
            &FollowEvent::Scroll {
                scroll_top: 100.,
                previous_top: 90.,
                max_scroll: 100.,
                previous_max_scroll: 100.,
            },
        );
        assert!(is_following(&arrived));

        // 在末尾附近上移 1px 不会吸附回底部。
        let nudged = transition_follow(
            &create_follow_state(),
            &FollowEvent::ScrollIntent { upward: true, overflow: true },
        );
        let stay = transition_follow(
            &nudged,
            &FollowEvent::Scroll {
                scroll_top: 99.,
                previous_top: 100.,
                max_scroll: 100.,
                previous_max_scroll: 100.,
            },
        );
        assert!(!is_following(&stay));

        // 内容缩短导致已处于底部时恢复跟随。
        let shrunk = transition_follow(
            &state,
            &FollowEvent::Scroll {
                scroll_top: 0.,
                previous_top: 0.,
                max_scroll: 0.,
                previous_max_scroll: 50.,
            },
        );
        assert!(is_following(&shrunk));
    }

    #[test]
    fn zoom_end_probe_waits_for_settle_and_waits_out_touch() {
        let state = detached();
        let near_end = transition_follow(
            &state,
            &FollowEvent::Scroll {
                scroll_top: 97.,
                previous_top: 90.,
                max_scroll: 100.,
                previous_max_scroll: 100.,
            },
        );
        let FollowState::Detached { end_pending, .. } = near_end else {
            panic!("应当保持在 detached");
        };
        assert!(end_pending);
        assert!(needs_end_probe(&near_end));

        let settled = transition_follow(&near_end, &FollowEvent::ScrollSettled { at_reachable_end: true });
        assert!(is_following(&settled));

        let missed = transition_follow(&near_end, &FollowEvent::ScrollSettled { at_reachable_end: false });
        assert_eq!(
            missed,
            FollowState::Detached {
                gesture: None,
                end_pending: false
            }
        );

        // 触摸按住期间不做底部探测，渲染补偿也延后。
        let touch = transition_follow(&create_follow_state(), &FollowEvent::TouchStart { nested: false });
        let touch_drag = transition_follow(&touch, &FollowEvent::TouchDrag { overflow: true });
        assert!(defers_adjustments(&touch_drag));
        let touch_near_end = transition_follow(
            &touch_drag,
            &FollowEvent::Scroll {
                scroll_top: 97.,
                previous_top: 90.,
                max_scroll: 100.,
                previous_max_scroll: 100.,
            },
        );
        assert!(!needs_end_probe(&touch_near_end));
        let momentum = transition_follow(
            &touch_near_end,
            &FollowEvent::TouchEnd { scrolling: true },
        );
        // 惯性滚动结束前仍延后补偿，但手指已经抬起，可以做底部探测。
        assert!(defers_adjustments(&momentum));
        assert!(needs_end_probe(&momentum));
        let settled = transition_follow(&momentum, &FollowEvent::ScrollSettled { at_reachable_end: true });
        assert_eq!(
            settled,
            FollowState::Following {
                gesture: None
            }
        );
        assert!(!defers_adjustments(&settled));
    }

    #[test]
    fn landing_owns_position_until_landed_or_expired() {
        let landing = transition_follow(
            &create_follow_state(),
            &FollowEvent::LandingStart { deadline: 100 },
        );
        assert_eq!(landing, FollowState::Landing { deadline: 100 });
        assert!(is_following(&landing));

        // 落地期间的滚动事件被忽略。
        assert_eq!(
            transition_follow(
                &landing,
                &FollowEvent::Scroll {
                    scroll_top: 0.,
                    previous_top: 80.,
                    max_scroll: 100.,
                    previous_max_scroll: 100.,
                }
            ),
            landing
        );
        assert_eq!(
            transition_follow(&landing, &FollowEvent::LandingExpire { now: 99 }),
            landing
        );
        assert_eq!(
            transition_follow(&landing, &FollowEvent::LandingExpire { now: 100 }),
            FollowState::Detached {
                gesture: None,
                end_pending: false
            }
        );

        // 读者输入会提前结束落地并接管位置。
        let pointer = transition_follow(&landing, &FollowEvent::PointerDown);
        assert_eq!(
            pointer,
            FollowState::Detached {
                gesture: Some(FollowGesture::Pointer),
                end_pending: false
            }
        );
        assert_eq!(
            transition_follow(&landing, &FollowEvent::Landed),
            FollowState::Following { gesture: None }
        );
        assert_eq!(
            transition_follow(&landing, &FollowEvent::LandingCancel),
            FollowState::Detached {
                gesture: None,
                end_pending: false
            }
        );
        // 非 landing 状态下 landed/expire/cancel 不改变状态。
        let following = create_follow_state();
        assert_eq!(transition_follow(&following, &FollowEvent::Landed), following);
        assert_eq!(
            transition_follow(&following, &FollowEvent::LandingExpire { now: 1000 }),
            following
        );
        assert_eq!(
            transition_follow(&following, &FollowEvent::LandingCancel),
            following
        );
    }
}
