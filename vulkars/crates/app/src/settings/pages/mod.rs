//! 设置页各分页视图与共享控件。
//!
//! 各分页只读取 [`Screen`] 上的设置快照，通过 `edit_settings` /
//! `edit_memory` 或分页专用方法回写，不在视图里保存独立状态。

use gpui::{
    AnyElement, ClickEvent, Context, Div, FontWeight, SharedString, Stateful, div, prelude::*,
    px, relative,
};

use ui::theme::Theme;

use crate::navigation::SettingsPage;

use super::Screen;

pub(crate) mod about;
pub(crate) mod appearance;
pub(crate) mod experimental;
pub(crate) mod general;
pub(crate) mod keybinds;
pub(crate) mod memory;
pub(crate) mod models;
pub(crate) mod notifications;
pub(crate) mod permissions;
pub(crate) mod providers;
pub(crate) mod servers;
pub(crate) mod trash;
pub(crate) mod workspaces;

/// 分页标题与说明。
pub(crate) fn page_header(theme: &Theme, title: &'static str, description: &'static str) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(
            div()
                .text_size(px(20.))
                .line_height(relative(1.4))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(theme.colors.text_base)
                .child(title),
        )
        .child(
            div()
                .text_size(px(13.))
                .line_height(relative(1.5))
                .text_color(theme.colors.text_secondary)
                .child(description),
        )
}

/// 带可选标题的一组卡片行。
pub(crate) fn section(theme: &Theme, title: Option<&'static str>, rows: Vec<AnyElement>) -> Div {
    let section = div().w_full().flex().flex_col().gap_2();
    let section = match title {
        Some(title) => section.child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_secondary)
                .child(title),
        ),
        None => section,
    };
    section.child(card(theme, rows))
}

/// 卡片容器；行之间用发丝线分隔。
pub(crate) fn card(theme: &Theme, rows: Vec<AnyElement>) -> Div {
    let mut column = div()
        .w_full()
        .flex()
        .flex_col()
        .rounded_lg()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .overflow_hidden();
    for (index, row) in rows.into_iter().enumerate() {
        if index > 0 {
            column = column.child(div().w_full().h(px(1.)).bg(theme.colors.hairline));
        }
        column = column.child(row);
    }
    column
}

/// 一行设置：左侧标题与说明，右侧由调用方追加控件。
pub(crate) fn row(
    theme: &Theme,
    title: impl Into<SharedString>,
    description: impl Into<SharedString>,
) -> Div {
    let title = title.into();
    let description = description.into();
    div()
        .px_4()
        .py_3()
        .flex()
        .items_center()
        .justify_between()
        .gap_4()
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .text_size(px(14.))
                        .line_height(relative(1.4))
                        .text_color(theme.colors.text_base)
                        .child(title),
                )
                .when(!description.is_empty(), |el| {
                    el.child(
                        div()
                            .text_size(px(12.))
                            .line_height(relative(1.5))
                            .text_color(theme.colors.text_muted)
                            .child(description),
                    )
                }),
        )
}

/// 开关控件；点击后把取反后的值交给回调。
pub(crate) fn toggle(
    theme: &Theme,
    id: (&'static str, usize),
    checked: bool,
    apply: impl Fn(&mut Screen, bool) + 'static,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        apply(screen, !checked);
        cx.notify();
    });
    div()
        .id(id)
        .w(px(34.))
        .h(px(20.))
        .px(px(2.))
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded_full()
        .cursor_pointer()
        .bg(if checked {
            theme.colors.accent
        } else {
            theme.colors.active_bg
        })
        .when(checked, |el| el.justify_end())
        .on_click(on_click)
        .child(
            div()
                .size(px(16.))
                .rounded_full()
                .bg(if checked {
                    theme.colors.main_bg
                } else {
                    theme.colors.text_muted
                }),
        )
}

/// 分段选择控件。
pub(crate) fn segmented<T: Copy + PartialEq + 'static>(
    theme: &Theme,
    id: &'static str,
    selected: T,
    options: &[(T, &'static str)],
    apply: impl Fn(&mut Screen, T) + Copy + 'static,
    cx: &mut Context<Screen>,
) -> Div {
    let mut control = div().flex().flex_row().items_center().gap_1();
    for (index, (value, label)) in options.iter().enumerate() {
        let value = *value;
        let selected_option = value == selected;
        let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
            apply(screen, value);
            cx.notify();
        });
        control = control.child(
            div()
                .id((id, index))
                .h(px(26.))
                .px_2()
                .flex()
                .flex_shrink_0()
                .items_center()
                .rounded_md()
                .text_size(px(12.))
                .cursor_pointer()
                .when(selected_option, |el| {
                    el.bg(theme.colors.accent)
                        .text_color(theme.colors.main_bg)
                })
                .when(!selected_option, |el| {
                    el.text_color(theme.colors.text_secondary)
                        .hover(|style| style.bg(theme.colors.hover_bg))
                })
                .on_click(on_click)
                .child(*label),
        );
    }
    control
}

/// 文字按钮，用于重置、清除等页内操作。
pub(crate) fn action_button(
    theme: &Theme,
    id: (&'static str, usize),
    label: impl Into<SharedString>,
    apply: impl Fn(&mut Screen) + 'static,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let label = label.into();
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        apply(screen);
        cx.notify();
    });
    div()
        .id(id)
        .h(px(26.))
        .px_2()
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .text_size(px(12.))
        .text_color(theme.colors.text_row)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(on_click)
        .child(label)
}

/// 跳转到另一设置分页的文字按钮。
pub(crate) fn navigate_button(
    theme: &Theme,
    id: (&'static str, usize),
    label: impl Into<SharedString>,
    page: SettingsPage,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let label = label.into();
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        screen.navigate(page, cx);
    });
    div()
        .id(id)
        .h(px(26.))
        .px_2()
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .text_size(px(12.))
        .text_color(theme.colors.text_row)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(on_click)
        .child(label)
}

/// 下一项循环按钮，用于档位或音效这类固定选项。
pub(crate) fn cycle_button(
    theme: &Theme,
    id: (&'static str, usize),
    label: impl Into<SharedString>,
    apply: impl Fn(&mut Screen) + 'static,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let label = label.into();
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        apply(screen);
        cx.notify();
    });
    div()
        .id(id)
        .h(px(26.))
        .px_2()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap_1()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.main_bg)
        .text_size(px(12.))
        .text_color(theme.colors.text_row)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(on_click)
        .child(label)
        .child(
            div()
                .text_size(px(10.))
                .text_color(theme.colors.text_muted)
                .child("▾"),
        )
}

/// 只读状态标签。
pub(crate) fn chip(theme: &Theme, label: impl Into<SharedString>) -> Div {
    div()
        .h(px(24.))
        .px_2()
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded_md()
        .bg(theme.colors.active_bg)
        .text_size(px(12.))
        .text_color(theme.colors.text_secondary)
        .child(label.into())
}

/// 卡片内的说明文字。
pub(crate) fn note(theme: &Theme, text: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(12.))
        .line_height(relative(1.5))
        .text_color(theme.colors.text_muted)
        .child(text.into())
}

/// 空状态卡片。
pub(crate) fn empty_state(
    theme: &Theme,
    title: &'static str,
    description: &'static str,
) -> Div {
    div()
        .w_full()
        .py(px(40.))
        .px_4()
        .flex()
        .flex_col()
        .items_center()
        .gap_1()
        .rounded_lg()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .child(
            div()
                .text_size(px(14.))
                .line_height(relative(1.5))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_row)
                .child(title),
        )
        .child(
            div()
                .text_size(px(12.))
                .line_height(relative(1.5))
                .text_color(theme.colors.text_muted)
                .child(description),
        )
}

/// 页面内容的纵向容器。
pub(crate) fn page_body(children: Vec<AnyElement>) -> Div {
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_6()
        .children(children)
}
