use gpui::{AnyElement, Div, FontWeight, div, prelude::*, px};

use super::widgets;
use crate::theme::Theme;

pub fn render(theme: &Theme) -> AnyElement {
    div()
        .w(theme.layout.sidebar_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .bg(theme.colors.sidebar_bg)
        .pt_3()
        .pb_2()
        .child(brand(theme))
        .child(new_chat_row(theme))
        .child(search_box(theme))
        .child(navigation(theme))
        .child(account(theme))
        .into_any_element()
}

fn brand(theme: &Theme) -> Div {
    div()
        .flex()
        .items_center()
        .gap_2()
        .h(px(32.))
        .px_4()
        .child(
            div()
                .size(px(20.))
                .rounded_md()
                .flex()
                .items_center()
                .justify_center()
                .bg(theme.colors.text_base)
                .text_size(px(12.))
                .font_weight(FontWeight::BOLD)
                .text_color(theme.colors.sidebar_bg)
                .child("V"),
        )
        .child(
            div()
                .text_size(px(15.))
                .font_weight(FontWeight::SEMIBOLD)
                .child("Vulkara"),
        )
}

fn new_chat_row(theme: &Theme) -> Div {
    div()
        .h(theme.layout.sidebar_new_chat_height)
        .mx_2()
        .mt_2()
        .px_2()
        .flex()
        .items_center()
        .gap_2()
        .rounded_md()
        .text_size(px(14.))
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .child(div().text_color(theme.colors.text_secondary).child("＋"))
        .child("新对话")
}

fn search_box(theme: &Theme) -> Div {
    div()
        .h(theme.layout.sidebar_search_height)
        .mx_2()
        .mt_2()
        .px_2()
        .flex()
        .items_center()
        .gap_1p5()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.main_bg)
        .text_size(px(13.))
        .text_color(theme.colors.text_muted)
        .child("⌕")
        .child("搜索对话")
}

fn navigation(theme: &Theme) -> Div {
    div()
        .flex_1()
        .min_h(px(0.))
        .overflow_hidden()
        .flex()
        .flex_col()
        .gap_0p5()
        .px_2()
        .mt_4()
        .child(widgets::section_label(theme, "项目"))
        .child(nav_row(theme, Some("▾"), "vulkara", false, false))
        .child(nav_row(theme, None, "流式输出界面", true, true))
        .child(nav_row(theme, None, "GPUI 布局骨架", false, true))
        .child(widgets::section_label(theme, "最近"))
        .child(nav_row(theme, Some("◇"), "重构标题栏配色", false, false))
        .child(nav_row(theme, Some("◇"), "依赖升级记录", false, false))
        .child(nav_row(theme, Some("◇"), "窗口透明材质调研", false, false))
}

fn nav_row(
    theme: &Theme,
    icon: Option<&'static str>,
    label: &'static str,
    selected: bool,
    indent: bool,
) -> Div {
    div()
        .h(theme.layout.sidebar_row_height)
        .w_full()
        .flex()
        .items_center()
        .gap_2()
        .px_2()
        .rounded_md()
        .text_size(px(14.))
        .text_color(if selected {
            theme.colors.text_base
        } else {
            theme.colors.text_row
        })
        .when(indent, |el| el.pl(px(22.)))
        .when(selected, |el| el.bg(theme.colors.raised_bg))
        .hover(|style| style.bg(theme.colors.hover_bg))
        .when_some(icon, |el, glyph| {
            el.child(
                div()
                    .w(px(12.))
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(glyph),
            )
        })
        .child(label)
}

fn account(theme: &Theme) -> Div {
    div()
        .flex_shrink_0()
        .mx_2()
        .border_t_1()
        .border_color(theme.colors.hairline)
        .flex()
        .items_center()
        .gap_2()
        .px_2()
        .pt_2()
        .child(
            div()
                .size(px(24.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .bg(theme.colors.avatar_bg)
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .child("E"),
        )
        .child(div().text_size(px(14.)).child("ekko"))
        .child(div().flex_1())
        .child(
            div()
                .text_size(px(14.))
                .text_color(theme.colors.text_muted)
                .child("⚙"),
        )
}
