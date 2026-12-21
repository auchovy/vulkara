//! 时间线滚动跟随状态机与模型到视图的投影（对应 `packages/app/src/session/timeline/**`）。
//!
//! 上半部分是滚动跟随状态机的纯逻辑移植（`timeline/machine.ts`）；渲染组件位于
//! [`ui::session::timeline`]，本模块把 [`SessionModel`] 投影成借用视图。

use std::borrow::Cow;
use std::collections::HashSet;

use serde_json::Value;
use ui::session::timeline::{
    AssistantMessageView, FileChipView, MessageView, PartView, ReasoningView, RetryView,
    TextBlockView, TimelineView, ToolDetailView, ToolStatusKind, ToolView, UserMessageView,
    WorkingStepView,
};

use super::model::{
    ExecutionState, FilePart, MessagePart, SessionModel, TimelineMessage, ToolPart, ToolStatus,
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

/// 把会话模型投影成时间线借用视图。
///
/// `working_step` 由调用方持有（[`SessionModel::working_step`] 返回所有权），
/// 视图只借用其字段，避免逐帧复制。
pub fn project<'a>(
    model: &'a SessionModel,
    expanded_tools: &HashSet<String>,
    working_step: Option<&'a WorkingStep>,
) -> TimelineView<'a> {
    TimelineView {
        messages: model
            .visible_messages()
            .map(|message| project_message(message, expanded_tools))
            .collect(),
        working_step: working_step.map(project_working_step),
        retry: model.retry.as_ref().map(|retry| RetryView {
            attempt: retry.attempt,
            message: retry.error.message.as_str(),
        }),
        failure: match &model.execution {
            ExecutionState::Failed(error) => Some(error.message.as_str()),
            _ => None,
        },
    }
}

fn project_message<'a>(
    message: &'a TimelineMessage,
    expanded_tools: &HashSet<String>,
) -> MessageView<'a> {
    if message.is_user() {
        return MessageView::User(project_user_message(message));
    }
    MessageView::Assistant(AssistantMessageView {
        id: message.id.as_str(),
        parts: message
            .parts
            .iter()
            .map(|part| project_part(part, expanded_tools))
            .collect(),
        streaming: message.streaming,
    })
}

fn project_user_message<'a>(message: &'a TimelineMessage) -> UserMessageView<'a> {
    UserMessageView {
        id: message.id.as_str(),
        text: project_user_text(message),
        files: message
            .parts
            .iter()
            .filter_map(|part| match part {
                MessagePart::File(file) => Some(FileChipView {
                    label: file_label(file),
                }),
                _ => None,
            })
            .collect(),
    }
}

/// 多个文本片段以换行连接；单片段直接借用模型里的字符串。
fn project_user_text<'a>(message: &'a TimelineMessage) -> Cow<'a, str> {
    let mut texts = message.parts.iter().filter_map(|part| match part {
        MessagePart::Text(text) => Some(text.text.as_str()),
        _ => None,
    });
    match (texts.next(), texts.next()) {
        (None, _) => Cow::Borrowed(""),
        (Some(only), None) => Cow::Borrowed(only),
        (Some(first), Some(second)) => {
            let mut joined = String::from(first);
            joined.push('\n');
            joined.push_str(second);
            for text in texts {
                joined.push('\n');
                joined.push_str(text);
            }
            Cow::Owned(joined)
        }
    }
}

fn file_label(file: &FilePart) -> &str {
    file.name
        .as_deref()
        .filter(|name| !name.is_empty())
        .unwrap_or(&file.uri)
}

fn project_part<'a>(part: &'a MessagePart, expanded_tools: &HashSet<String>) -> PartView<'a> {
    match part {
        MessagePart::Text(text) => PartView::Text(TextBlockView {
            ordinal: text.ordinal,
            step_title: text.step_title.as_deref(),
            text: &text.text,
            streaming: text.streaming,
        }),
        MessagePart::Reasoning(reasoning) => PartView::Reasoning(ReasoningView {
            text: &reasoning.text,
            streaming: reasoning.streaming,
        }),
        MessagePart::Tool(tool) => PartView::Tool(project_tool(tool, expanded_tools)),
        MessagePart::File(file) => PartView::File(FileChipView {
            label: file_label(file),
        }),
    }
}

fn project_tool<'a>(tool: &'a ToolPart, expanded_tools: &HashSet<String>) -> ToolView<'a> {
    let open = expanded_tools.contains(&tool.id);
    let status = match &tool.status {
        ToolStatus::Inputting(_) => ToolStatusKind::Inputting,
        ToolStatus::Running(_) => ToolStatusKind::Running,
        ToolStatus::Succeeded { .. } => ToolStatusKind::Succeeded,
        ToolStatus::Failed { .. } => ToolStatusKind::Failed,
    };
    ToolView {
        id: &tool.id,
        name: &tool.name,
        open,
        status,
        // 折叠的工具卡片不渲染详情，避免每帧格式化未展开的参数。
        detail: open.then(|| project_tool_detail(&tool.status)),
    }
}

fn project_tool_detail<'a>(status: &'a ToolStatus) -> ToolDetailView<'a> {
    match status {
        ToolStatus::Inputting(raw) => ToolDetailView::Inputting(raw.as_str()),
        ToolStatus::Running(input) => ToolDetailView::Running(Cow::Owned(format_json(input))),
        ToolStatus::Succeeded { input, output } => ToolDetailView::Succeeded {
            input: Cow::Owned(format_json(input)),
            output: output.as_str(),
        },
        ToolStatus::Failed { input, error } => ToolDetailView::Failed {
            input: (!input.is_null()).then(|| Cow::Owned(format_json(input))),
            error: error.message.as_str(),
        },
    }
}

fn format_json(value: &Value) -> String {
    if value.is_null() {
        return String::new();
    }
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

fn project_working_step(step: &WorkingStep) -> WorkingStepView<'_> {
    WorkingStepView {
        kind_label: step.kind.label(),
        label: step.label.as_deref(),
        detail: step.detail.as_deref(),
        path: step.path.as_deref(),
        file: step.file.as_deref(),
        extra_files: step.extra_files,
        running: step.running,
    }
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
