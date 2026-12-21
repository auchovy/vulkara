//! 语音通话浮层组件：对应 Electron `packages/app/src/voice/composer.tsx` 的面板与 `voice.css`。
//!
//! 返回的组件只负责浮层自身的尺寸与内容；`right: 16px; bottom: 168px` 的定位由挂载点决定。

use std::sync::Arc;

use gpui::{
    App, ClickEvent, CursorStyle, Div, FontWeight, SharedString, Stateful, Window, div, prelude::*,
    px,
};
use ui::theme::Theme;

use super::machine::{VoiceCallView, VoiceCaption};

/// 浮层按钮的点击回调；主 agent 用它把事件派发到 [`super::machine::transition_voice_call`]。
pub type VoiceAction = Arc<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

/// 浮层各按钮的操作入口；未设置的回调只渲染按钮等待接线。
#[derive(Clone, Default)]
pub struct VoiceOverlayActions {
    pub start: Option<VoiceAction>,
    pub end: Option<VoiceAction>,
    pub toggle_mute: Option<VoiceAction>,
    pub rejoin: Option<VoiceAction>,
    pub toggle_captions: Option<VoiceAction>,
}

/// 只渲染语音浮层，不挂交互回调。
///
/// `expanded` 为 true 时展示可滚动的字幕列表，否则只展示最新一条字幕。
pub fn render_overlay(theme: &Theme, view: &VoiceCallView, expanded: bool) -> Div {
    render_overlay_with(theme, view, expanded, &VoiceOverlayActions::default())
}

/// 渲染语音浮层并绑定按钮回调。面板未打开且不可呼叫时返回空元素。
pub fn render_overlay_with(
    theme: &Theme,
    view: &VoiceCallView,
    expanded: bool,
    actions: &VoiceOverlayActions,
) -> Div {
    if !view.panel_open {
        return if view.can_start {
            render_call_action(theme, actions.start.as_ref())
        } else {
            div()
        };
    }

    let mut panel = div()
        .w(px(340.))
        .p(px(6.))
        .pl(px(12.))
        .flex()
        .flex_col()
        .rounded(px(8.))
        .bg(theme.colors.titlebar_bg)
        .border(px(1.))
        .border_color(theme.colors.hairline)
        .shadow(theme.menu_shadow())
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .min_h(px(28.))
                .child(render_level(theme, view.level))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .ml(px(4.))
                        .truncate()
                        .text_size(px(14.))
                        .line_height(px(20.))
                        .text_color(theme.colors.text_base)
                        .child(view.title.clone()),
                )
                .when(view.can_rejoin, |el| {
                    el.child(small_button(
                        theme,
                        "voice-rejoin",
                        "重新加入",
                        false,
                        true,
                        actions.rejoin.as_ref(),
                    ))
                })
                .child(small_button(
                    theme,
                    "voice-mute",
                    if view.muted { "取消静音" } else { "静音" },
                    !view.can_mute,
                    false,
                    actions.toggle_mute.as_ref(),
                ))
                .child(small_button(
                    theme,
                    "voice-end",
                    "挂断",
                    false,
                    false,
                    actions.end.as_ref(),
                ))
                .child(small_button(
                    theme,
                    "voice-captions",
                    if expanded { "隐藏字幕" } else { "显示字幕" },
                    false,
                    false,
                    actions.toggle_captions.as_ref(),
                )),
        );

    if view.connecting {
        panel = panel.child(
            div()
                .mt(px(4.))
                .mb(px(2.))
                .pr(px(6.))
                .text_size(px(14.))
                .line_height(px(20.))
                .text_color(theme.colors.text_secondary)
                .child("正在连接…"),
        );
    }

    if let Some(failure) = view.failure {
        panel = panel.child(
            div()
                .mt(px(4.))
                .mb(px(2.))
                .pr(px(6.))
                .text_size(px(14.))
                .line_height(px(20.))
                .text_color(theme.colors.danger)
                .child(failure.message()),
        );
    }

    if expanded {
        panel = panel.child(
            div()
                .id("voice-captions-scroll")
                .max_h(px(160.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .pb(px(2.))
                .children(view.captions.iter().map(|caption| caption_row(theme, caption))),
        );
    } else if let Some(latest) = &view.latest_caption {
        panel = panel.child(caption_row(theme, latest).line_clamp(2));
    }

    panel
}

fn render_call_action(theme: &Theme, action: Option<&VoiceAction>) -> Div {
    let button = div()
        .id("voice-start")
        .h(px(26.))
        .px(px(12.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(8.))
        .text_size(px(12.))
        .line_height(px(20.))
        .font_weight(FontWeight::MEDIUM)
        .bg(theme.colors.accent_bg)
        .text_color(theme.colors.on_accent)
        .child("呼叫");

    let button = match action {
        Some(handler) => {
            let handler = handler.clone();
            button
                .cursor_pointer()
                .hover(|style| style.opacity(0.9))
                .on_click(move |event, window, cx| handler(event, window, cx))
        }
        None => button,
    };

    div().flex().justify_end().pt(px(4.)).child(button)
}

fn render_level(theme: &Theme, level: f64) -> Div {
    let filled = (level.clamp(0.0, 1.0) * 32.0) as f32;
    div()
        .w(px(32.))
        .h(px(4.))
        .flex_shrink_0()
        .overflow_hidden()
        .rounded(px(4.))
        .bg(theme.colors.active_bg)
        .child(
            div()
                .h(px(4.))
                .w(px(filled))
                .bg(theme.colors.accent),
        )
}

fn caption_row(theme: &Theme, caption: &VoiceCaption) -> Div {
    div()
        .mt(px(4.))
        .mb(px(2.))
        .pr(px(6.))
        .flex()
        .items_start()
        .gap(px(4.))
        .text_size(px(14.))
        .line_height(px(20.))
        .text_color(theme.colors.text_base)
        .child(
            div()
                .flex_shrink_0()
                .text_color(theme.colors.text_secondary)
                .child(caption.speaker.label()),
        )
        .child(div().min_w(px(0.)).child(caption.text.clone()))
}

fn small_button(
    theme: &Theme,
    id: &'static str,
    label: impl Into<SharedString>,
    disabled: bool,
    outline: bool,
    action: Option<&VoiceAction>,
) -> Stateful<Div> {
    let label = label.into();
    let base = div()
        .id(id)
        .h(px(24.))
        .px(px(8.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(6.))
        .text_size(px(12.))
        .line_height(px(20.))
        .font_weight(FontWeight::NORMAL)
        .text_color(if disabled {
            theme.colors.text_muted
        } else {
            theme.colors.text_base
        })
        .when(outline, |el| {
            el.bg(theme.colors.raised_bg)
                .border(px(1.))
                .border_color(theme.colors.border_base)
        })
        .child(label);

    let base = if disabled {
        base.opacity(0.5).cursor(CursorStyle::OperationNotAllowed)
    } else {
        base.cursor_pointer()
            .hover(|style| style.bg(theme.colors.active_bg))
    };

    if disabled {
        return base;
    }
    match action {
        Some(handler) => {
            let handler = handler.clone();
            base.on_click(move |event, window, cx| handler(event, window, cx))
        }
        None => base,
    }
}
