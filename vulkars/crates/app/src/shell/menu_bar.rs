//! 标题栏里的自绘菜单栏（对应 `shell/titlebar/windows-menu.tsx` 的
//! `WindowsMenuBar`）。只平铺 `BAR_MENU_IDS` 里的顶层菜单。
//!
//! 交互约定：点击触发器开合，已打开时悬停到其他触发器直接切换；
//! 点击面板外区域或按 Esc 关闭；面板与菜单行阻止鼠标按下事件继续传播，
//! 避免穿透到标题栏触发拖窗。

use gpui::{
    Anchor, AnchoredPositionMode, AnyElement, ClickEvent, Context, Div, FocusHandle, KeyDownEvent,
    MouseButton, MouseDownEvent, MouseMoveEvent, Render, Stateful, Window, anchored, deferred,
    div, point, prelude::*, px,
};

use platform::menu::{self, Entry, Platform};

use crate::menu::MenuAction;
use ui::theme::Theme;

pub struct MenuBar {
    open: Option<&'static str>,
    /// 打开菜单后才需要焦点来接收 Esc；`FocusHandle` 只能从 App 创建，
    /// 所以保持 `MenuBar::new()` 零参并在渲染时惰性获取。
    focus: Option<FocusHandle>,
}

impl MenuBar {
    pub fn new() -> Self {
        Self {
            open: None,
            focus: None,
        }
    }

    pub fn is_open(&self) -> bool {
        self.open.is_some()
    }

    fn ensure_focus(&mut self, cx: &Context<Self>) -> FocusHandle {
        if let Some(focus) = &self.focus {
            return focus.clone();
        }
        let focus = cx.focus_handle();
        self.focus = Some(focus.clone());
        focus
    }

    fn close(&mut self) -> bool {
        self.open.take().is_some()
    }
}

impl Default for MenuBar {
    fn default() -> Self {
        Self::new()
    }
}

impl Render for MenuBar {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let focus = self.ensure_focus(cx);
        let on_key_down = cx.listener(|this, event: &KeyDownEvent, _window, cx| {
            if !is_escape(&event.keystroke.key) || !this.close() {
                return;
            }
            // 菜单消费 Esc，避免同时关闭底层对话框或退出全屏。
            cx.stop_propagation();
            cx.notify();
        });
        let triggers = menu::bar_menus(Platform::host())
            .map(|definition| {
                trigger(
                    theme,
                    definition,
                    self.open == Some(definition.id),
                    &focus,
                    cx,
                )
            })
            .collect::<Vec<_>>();
        div()
            .id("app-menu-bar")
            .flex()
            .items_center()
            .gap_0p5()
            .track_focus(&focus)
            .on_key_down(on_key_down)
            .children(triggers)
    }
}

fn is_escape(key: &str) -> bool {
    key.eq_ignore_ascii_case("escape") || key.eq_ignore_ascii_case("esc")
}

fn trigger(
    theme: Theme,
    definition: &'static menu::Menu,
    open: bool,
    focus: &FocusHandle,
    cx: &mut Context<MenuBar>,
) -> AnyElement {
    let id = definition.id;
    let focus = focus.clone();
    let on_toggle = cx.listener(move |this, event: &MouseDownEvent, window, cx| {
        if event.button != MouseButton::Left {
            return;
        }
        this.open = if this.open == Some(id) {
            None
        } else {
            Some(id)
        };
        if this.open.is_some() {
            window.focus(&focus, cx);
        }
        // 拦住菜单面板的“点外关闭”和标题栏的拖窗监听，切换只需一次状态变更。
        cx.stop_propagation();
        cx.notify();
    });
    let on_hover = cx.listener(move |this, _: &MouseMoveEvent, _window, cx| {
        if this.open.is_some() && this.open != Some(id) {
            this.open = Some(id);
            cx.notify();
        }
    });

    div()
        .relative()
        .flex()
        .items_center()
        .child(
            div()
                .id(format!("menu-trigger-{id}"))
                .flex()
                .items_center()
                .h(theme.layout.menu_trigger_height)
                .px(theme.layout.menu_item_padding)
                .rounded(theme.layout.menu_item_radius)
                .text_size(px(13.))
                .line_height(px(20.))
                .text_color(if open {
                    theme.colors.text_base
                } else {
                    theme.colors.menu_bar_text
                })
                .when(open, |el| el.bg(theme.colors.raised_bg))
                .when(!open, |el| {
                    el.hover(|style| {
                        style
                            .bg(theme.colors.hover_bg)
                            .text_color(theme.colors.text_base)
                    })
                })
                .cursor_pointer()
                .capture_any_mouse_down(on_toggle)
                .on_mouse_move(on_hover)
                .child(definition.label),
        )
        .when(open, |el| {
            el.child(
                deferred(
                    anchored()
                        .anchor(Anchor::TopLeft)
                        .offset(point(px(0.), px(32.)))
                        .position_mode(AnchoredPositionMode::Local)
                        .snap_to_window_with_margin(px(8.))
                        .child(panel(theme, definition, cx)),
                )
                .with_priority(1),
            )
        })
        .into_any_element()
}

fn panel(
    theme: Theme,
    definition: &'static menu::Menu,
    cx: &mut Context<MenuBar>,
) -> Stateful<Div> {
    let on_out = cx.listener(|this, _: &MouseDownEvent, _window, cx| {
        if this.close() {
            cx.stop_propagation();
            cx.notify();
        }
    });
    let rows = definition
        .items
        .iter()
        .enumerate()
        .map(|(index, entry)| match entry {
            Entry::Separator => separator(theme).into_any_element(),
            Entry::Item(item) => {
                let key = item.key;
                let on_click = cx.listener(move |this, _: &ClickEvent, window, cx| {
                    this.close();
                    window.dispatch_action(Box::new(MenuAction { id: key }), cx);
                    cx.notify();
                });
                item_row(theme, definition.id, index, item, on_click).into_any_element()
            }
        })
        .collect::<Vec<_>>();

    div()
        .id("menu-panel")
        .flex()
        .flex_col()
        .p(theme.layout.menu_padding)
        .min_w(theme.layout.menu_min_width)
        .max_w(theme.layout.menu_max_width)
        .rounded(theme.layout.menu_radius)
        .border_1()
        .border_color(theme.colors.menu_border)
        .bg(theme.colors.menu_bg)
        .shadow(theme.menu_shadow())
        .on_mouse_down_out(on_out)
        // 面板自身的鼠标按下不向标题栏传播，避免打开菜单时拖窗。
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .children(rows)
}

fn item_row(
    theme: Theme,
    menu_id: &'static str,
    index: usize,
    item: &'static menu::Item,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    let shortcut = item
        .accelerator(Platform::host())
        .map(menu::accelerator_label);

    div()
        .id(format!("menu-item-{menu_id}-{index}"))
        .flex()
        .items_center()
        .justify_between()
        .gap_1()
        .h(theme.layout.menu_item_height)
        .px(theme.layout.menu_item_padding)
        .rounded(theme.layout.menu_item_radius)
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_base)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.menu_item_hover))
        // 菜单行点击先于面板处理并阻止传播，不触发拖窗或底层监听。
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(on_click)
        .child(item.label)
        .when_some(shortcut, |el, label| {
            el.child(
                div()
                    .text_size(px(11.))
                    .line_height(px(16.))
                    .text_color(theme.colors.text_weak)
                    .child(label),
            )
        })
}

fn separator(theme: Theme) -> Div {
    div()
        .h(px(0.5))
        .my(theme.layout.menu_padding)
        .mx(px(-4.))
        .bg(theme.colors.menu_separator)
}
