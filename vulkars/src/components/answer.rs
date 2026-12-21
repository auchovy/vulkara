use gpui::{
    AnyElement, Div, FontWeight, HighlightStyle, Stateful, StyledText, div, prelude::*, px, relative,
};

use crate::stream::Stream;
use crate::theme::Theme;

pub fn render(theme: &Theme, stream: &Stream) -> AnyElement {
    div()
        .flex_1()
        .min_w(px(0.))
        .h_full()
        .flex()
        .flex_col()
        .bg(theme.colors.main_bg)
        .child(conversation(theme, stream))
        .child(meta_row(theme, stream))
        .child(composer(theme))
        .into_any_element()
}

fn conversation(theme: &Theme, stream: &Stream) -> Stateful<Div> {
    div()
        .id("conversation")
        .flex_1()
        .min_h(px(0.))
        .overflow_y_scroll()
        .track_scroll(stream.scroll_handle())
        .flex()
        .flex_col()
        .items_center()
        .px_6()
        .pt_6()
        .child(
            div()
                .w_full()
                .max_w(theme.layout.conversation_max_width)
                .flex()
                .flex_col()
                .child(user_bubble(theme))
                .child(assistant_answer(theme, stream)),
        )
}

fn user_bubble(theme: &Theme) -> Div {
    div().flex().justify_end().child(
        div()
            .max_w(px(420.))
            .px_3()
            .py_2()
            .rounded_lg()
            .bg(theme.colors.raised_bg)
            .text_size(px(14.))
            .line_height(relative(1.6))
            .child("演示一下 GPUI 的流式输出界面。"),
    )
}

fn assistant_answer(theme: &Theme, stream: &Stream) -> Div {
    let streaming = stream.is_active();
    let (text, cursor_range) = stream.display();
    let highlights = cursor_range.map(|range| {
        (
            range,
            HighlightStyle {
                color: Some(theme.colors.accent.into()),
                ..Default::default()
            },
        )
    });

    div()
        .mt_5()
        .flex()
        .flex_col()
        .gap_2()
        .child(answer_header(theme, streaming))
        .child(
            div()
                .text_size(px(14.))
                .line_height(relative(1.75))
                .text_color(theme.colors.text_row)
                .child(StyledText::new(text).with_highlights(highlights)),
        )
}

fn answer_header(theme: &Theme, streaming: bool) -> Div {
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(
            div()
                .size(px(6.))
                .rounded_full()
                .bg(if streaming {
                    theme.colors.accent
                } else {
                    theme.colors.success
                }),
        )
        .child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .child("Vulkara"),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(if streaming { "输出中…" } else { "已完成" }),
        )
}

fn meta_row(theme: &Theme, stream: &Stream) -> Div {
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .px_6()
        .pb_3()
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(format!(
                    "{} / {} 字符",
                    stream.produced_chars(),
                    stream.total_chars()
                )),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child("Vulkara 布局骨架"),
        )
}

fn composer(theme: &Theme) -> Div {
    div()
        .flex_shrink_0()
        .flex()
        .justify_center()
        .px_6()
        .pb(px(14.))
        .child(
            div()
                .w_full()
                .max_w(theme.layout.conversation_max_width)
                .h(theme.layout.composer_height)
                .flex()
                .flex_col()
                .justify_between()
                .px_3()
                .py_3()
                .rounded_xl()
                .border_1()
                .border_color(theme.colors.hairline)
                .bg(theme.colors.raised_bg)
                .child(
                    div()
                        .text_size(px(14.))
                        .text_color(theme.colors.text_muted)
                        .child("给 Vulkara 发送消息…"),
                )
                .child(composer_toolbar(theme)),
        )
}

fn composer_toolbar(theme: &Theme) -> Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .size(px(24.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .bg(theme.colors.active_bg)
                        .text_size(px(14.))
                        .text_color(theme.colors.text_secondary)
                        .child("＋"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_secondary)
                        .child("Auto"),
                ),
        )
        .child(
            div()
                .size(px(28.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .bg(theme.colors.send_bg)
                .text_size(px(14.))
                .text_color(theme.colors.text_secondary)
                .child("↑"),
        )
}
