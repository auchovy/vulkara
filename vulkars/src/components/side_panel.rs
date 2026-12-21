use gpui::{AnyElement, Div, FontWeight, div, prelude::*, px, relative};

use super::widgets;
use crate::theme::Theme;

pub fn render(theme: &Theme) -> AnyElement {
    div()
        .w(theme.layout.side_panel_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .gap_4()
        .px_4()
        .py_4()
        .bg(theme.colors.main_bg)
        .border_l_1()
        .border_color(theme.colors.hairline)
        .child(files_section(theme))
        .child(context_card(theme))
        .into_any_element()
}

fn files_section(theme: &Theme) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_0p5()
        .child(widgets::section_label(theme, "文件"))
        .child(file_row(theme, "▾", "vulkara", 0.))
        .child(file_row(theme, "▸", "src", 12.))
        .child(file_row(theme, "·", "main.rs", 24.))
        .child(file_row(theme, "·", "Cargo.toml", 12.))
        .child(file_row(theme, "▸", ".cargo", 12.))
}

fn file_row(theme: &Theme, icon: &'static str, name: &'static str, indent: f32) -> Div {
    div()
        .h(px(26.))
        .flex()
        .items_center()
        .gap_2()
        .pl(px(8. + indent))
        .pr_2()
        .rounded_md()
        .text_size(px(13.))
        .text_color(theme.colors.text_row)
        .hover(|style| style.bg(theme.colors.hover_bg))
        .child(
            div()
                .w(px(12.))
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(icon),
        )
        .child(name)
}

fn context_card(theme: &Theme) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_2()
        .rounded_lg()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.titlebar_bg)
        .p_3()
        .child(
            div()
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .child("上下文"),
        )
        .child(
            div()
                .text_size(px(12.))
                .line_height(relative(1.7))
                .text_color(theme.colors.text_muted)
                .child("右侧侧边栏用于展示文件预览、差异或终端输出。"),
        )
}
