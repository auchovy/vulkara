use gpui::{Div, FontWeight, div, prelude::*, px};

use crate::theme::Theme;

pub fn icon_chip(theme: &Theme, glyph: &'static str) -> Div {
    div()
        .size(px(26.))
        .rounded_md()
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(13.))
        .text_color(theme.colors.text_secondary)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .child(glyph)
}

pub fn tab_chip(theme: &Theme, label: &'static str, selected: bool) -> Div {
    div()
        .h(px(26.))
        .px_2()
        .flex()
        .items_center()
        .rounded_md()
        .text_size(px(12.))
        .when(selected, |el| {
            el.bg(theme.colors.raised_bg).text_color(theme.colors.text_base)
        })
        .when(!selected, |el| {
            el.text_color(theme.colors.text_secondary)
                .cursor_pointer()
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .child(label)
}

pub fn section_label(theme: &Theme, label: &'static str) -> Div {
    div()
        .h(theme.layout.section_height)
        .px_2()
        .flex()
        .items_center()
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(theme.colors.text_secondary)
        .child(label)
}
