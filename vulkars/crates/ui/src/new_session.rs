//! 新建会话首页：欢迎语、项目与模型选择器、输入卡片。
//!
//! 组件只读取调用方投影的只读视图；点击、提交等动作经 [`ScreenAction`] 回传，
//! 选择项数据与状态留在 app 层。

use gpui::{
    AnyElement, App, ClickEvent, CursorStyle, Div, FocusHandle, FontWeight, KeyDownEvent, Window,
    div, prelude::*, px,
};

use crate::theme::Theme;
use crate::widgets;

/// 选择器触发按钮的只读视图。
pub struct TriggerView<'a> {
    pub label: &'a str,
    pub open: bool,
}

/// 下拉列表中的一行。
pub struct MenuRowView<'a> {
    pub label: &'a str,
    pub selected: bool,
    pub disabled: bool,
}

/// 下拉列表内容。
pub struct MenuView<'a> {
    pub rows: &'a [MenuRowView<'a>],
    pub empty_label: &'a str,
}

/// 新建会话首页的只读视图。
pub struct ScreenView<'a> {
    pub title: &'a str,
    pub subtitle: &'a str,
    pub project: TriggerView<'a>,
    pub project_menu: Option<MenuView<'a>>,
    pub model: TriggerView<'a>,
    pub model_menu: Option<MenuView<'a>>,
    pub prompt: &'a str,
    pub prompt_placeholder: &'a str,
    pub focus: &'a FocusHandle,
    pub submitting: bool,
    pub error: Option<&'a str>,
}

/// 首页交互动作。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScreenAction {
    ToggleProject,
    ToggleModel,
    ChooseProject(usize),
    ChooseModel(usize),
    Submit,
}

/// 渲染新建会话首页。
pub fn render<F, K>(
    theme: &Theme,
    view: &ScreenView<'_>,
    on_action: F,
    on_key: K,
) -> Div
where
    F: Fn(ScreenAction, &mut Window, &mut App) + Clone + 'static,
    K: Fn(&KeyDownEvent, &mut Window, &mut App) + 'static,
{
    let project_trigger = selector(
        theme,
        "new-session-project",
        &view.project,
        view.project_menu.as_ref(),
        ScreenAction::ToggleProject,
        ScreenAction::ChooseProject,
        &on_action,
    );
    let model_trigger = selector(
        theme,
        "new-session-model",
        &view.model,
        view.model_menu.as_ref(),
        ScreenAction::ToggleModel,
        ScreenAction::ChooseModel,
        &on_action,
    );

    let header = div()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.))
        .mb(px(20.))
        .child(
            div()
                .text_size(px(26.))
                .line_height(px(32.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(view.title.to_owned()),
        )
        .child(
            div()
                .text_size(px(14.))
                .line_height(px(22.))
                .text_color(theme.colors.text_muted)
                .child(view.subtitle.to_owned()),
        );

    let card = composer_card(
        theme,
        view,
        project_trigger,
        model_trigger,
        &on_action,
        on_key,
    );

    div()
        .size_full()
        .flex()
        .flex_col()
        .bg(theme.colors.main_bg)
        .text_color(theme.colors.text_base)
        .child(
            div()
                .flex_1()
                .min_h(px(0.))
                .flex()
                .flex_col()
                .justify_end()
                .items_center()
                .px(px(24.))
                .child(
                    div()
                        .w_full()
                        .max_w(theme.layout.conversation_max_width)
                        .flex()
                        .flex_col()
                        .items_center()
                        .child(header),
                ),
        )
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .justify_center()
                .px(px(24.))
                .child(
                    div()
                        .w_full()
                        .max_w(theme.layout.conversation_max_width)
                        .child(card),
                ),
        )
        .child(div().flex_1().min_h(px(0.)))
}

fn composer_card<F, K>(
    theme: &Theme,
    view: &ScreenView<'_>,
    project_trigger: AnyElement,
    model_trigger: AnyElement,
    on_action: &F,
    on_key: K,
) -> Div
where
    F: Fn(ScreenAction, &mut Window, &mut App) + Clone + 'static,
    K: Fn(&KeyDownEvent, &mut Window, &mut App) + 'static,
{
    let (prompt, color) = if view.prompt.is_empty() {
        (view.prompt_placeholder, theme.colors.text_muted)
    } else {
        (view.prompt, theme.colors.text_base)
    };
    let focus_for_click = view.focus.clone();
    let input = div()
        .id("new-session-input")
        .w_full()
        .min_h(px(48.))
        .flex()
        .flex_col()
        .justify_start()
        .text_size(px(14.))
        .line_height(px(21.))
        .text_color(color)
        .when(!view.submitting, |el| el.cursor(CursorStyle::IBeam))
        .track_focus(view.focus)
        .on_key_down(on_key)
        .on_click(move |_, window, cx| {
            window.focus(&focus_for_click, cx);
        })
        .child(prompt.to_owned());

    let enabled = !view.submitting && !view.prompt.trim().is_empty();
    let send_button = div()
        .id("new-session-send")
        .h(px(30.))
        .px(px(14.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(999.))
        .bg(theme.colors.send_bg)
        .text_size(px(13.))
        .line_height(px(20.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(theme.colors.text_base)
        .when(enabled, |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.active_bg))
                .on_click(click(on_action, ScreenAction::Submit))
        })
        .when(!enabled, |el| el.opacity(0.5))
        .child(if view.submitting { "发送中…" } else { "发送" });

    let tray = div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .child(
            div()
                .min_w(px(0.))
                .flex()
                .items_center()
                .gap(px(4.))
                .child(project_trigger)
                .child(model_trigger),
        )
        .child(send_button);

    div()
        .w_full()
        .rounded(px(12.))
        .bg(theme.colors.raised_bg)
        .shadow(theme.input_shadow())
        .border(px(1.))
        .border_color(theme.colors.hairline)
        .flex()
        .flex_col()
        .gap(px(8.))
        .p(px(12.))
        .child(input)
        .child(tray)
        .when_some(view.error, |el, message| {
            el.child(
                div()
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(theme.colors.danger)
                    .child(message.to_owned()),
            )
        })
}

fn selector<F>(
    theme: &Theme,
    id: &'static str,
    view: &TriggerView<'_>,
    menu: Option<&MenuView<'_>>,
    toggle: ScreenAction,
    choose: fn(usize) -> ScreenAction,
    on_action: &F,
) -> AnyElement
where
    F: Fn(ScreenAction, &mut Window, &mut App) + Clone + 'static,
{
    let trigger = div()
        .id(id)
        .h(px(28.))
        .px(px(10.))
        .flex()
        .items_center()
        .gap(px(6.))
        .rounded(px(999.))
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_secondary)
        .cursor_pointer()
        .when(view.open, |el| el.bg(theme.colors.active_bg))
        .when(!view.open, |el| {
            el.hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(click(on_action, toggle))
        .child(view.label.to_owned())
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child("▾"),
        );

    let panel = menu.map(|menu| {
        let rows: Vec<AnyElement> = menu
            .rows
            .iter()
            .enumerate()
            .map(|(index, row)| {
                widgets::list_row(
                    theme,
                    format!("{id}-row-{index}"),
                    row.label,
                    row.selected,
                    row.disabled,
                    click(on_action, choose(index)),
                )
                .into_any_element()
            })
            .collect();
        div()
            .id(format!("{id}-panel"))
            .absolute()
            .top(px(34.))
            .left(px(0.))
            .child(
                widgets::popover(theme)
                    .min_w(px(220.))
                    .when(rows.is_empty(), |el| {
                        el.child(
                            div()
                                .px(px(8.))
                                .py(px(8.))
                                .text_size(px(13.))
                                .line_height(px(20.))
                                .text_color(theme.colors.text_muted)
                                .child(menu.empty_label.to_owned()),
                        )
                    })
                    .children(rows),
            )
    });

    div()
        .relative()
        .flex_shrink_0()
        .child(trigger)
        .children(panel)
        .into_any_element()
}

fn click<F>(
    on_action: &F,
    action: ScreenAction,
) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static
where
    F: Fn(ScreenAction, &mut Window, &mut App) + Clone + 'static,
{
    let handler = on_action.clone();
    move |_, window, cx| handler(action, window, cx)
}
