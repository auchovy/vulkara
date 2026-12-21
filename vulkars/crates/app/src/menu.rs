//! 桌面菜单安装与动作分发（对应 `shell/commands/desktop-menu.ts` 与
//! `main/native/menu.ts`）。
//!
//! macOS 使用 GPUI 的原生菜单栏，Windows 等平台在标题栏自绘，但两者共用同一份
//! [`platform::menu`] 数据与 [`MenuAction`] 分发路径。

use gpui::{Action, App, KeyBinding, Menu, MenuItem, OsAction, Window};

use platform::menu::{self, Entry, Platform, Role};

/// 菜单项被选中或按下快捷键时派发的动作；`id` 对应菜单条目的键。
#[derive(Clone, PartialEq, Eq, Action)]
#[action(namespace = menu, no_json)]
pub struct MenuAction {
    pub id: &'static str,
}

/// 安装平台菜单与快捷键。macOS 先注册快捷键再设置原生菜单，因为菜单项的
/// 快捷键文本由 keymap 反查得到。
pub fn install(cx: &mut App) {
    let host = Platform::host();
    let bindings = menu::visible_menus(host)
        .flat_map(|definition| definition.items)
        .filter_map(|entry| match entry {
            Entry::Item(item) => item
                .accelerator(host)
                // Windows 的编辑快捷键交给焦点编辑器处理，避免覆盖文本框行为。
                .filter(|_| host != Platform::Windows || !item.key.starts_with("edit."))
                .map(|keystroke| KeyBinding::new(keystroke, MenuAction { id: item.key }, None)),
            Entry::Separator => None,
        });
    cx.bind_keys(bindings);

    if host == Platform::Macos {
        let menus = menu::visible_menus(host).map(build_menu);
        cx.set_menus(menus);
    }

    cx.on_action::<MenuAction>(perform);
}

fn build_menu(definition: &'static menu::Menu) -> Menu {
    Menu::new(definition.label).items(definition.items.iter().map(build_item))
}

fn build_item(entry: &'static Entry) -> MenuItem {
    match entry {
        Entry::Separator => MenuItem::separator(),
        Entry::Item(item) => {
            let action = MenuAction { id: item.key };
            match item.role.and_then(os_action) {
                Some(os_action) => MenuItem::os_action(item.label, action, os_action),
                None => MenuItem::action(item.label, action),
            }
        }
    }
}

fn os_action(role: Role) -> Option<OsAction> {
    match role {
        Role::Undo => Some(OsAction::Undo),
        Role::Redo => Some(OsAction::Redo),
        Role::Cut => Some(OsAction::Cut),
        Role::Copy => Some(OsAction::Copy),
        Role::Paste => Some(OsAction::Paste),
        Role::SelectAll => Some(OsAction::SelectAll),
        _ => None,
    }
}

fn perform(action: &MenuAction, cx: &mut App) {
    let Some(item) = menu::find(action.id) else {
        return;
    };
    if let Some(href) = item.href {
        cx.open_url(href);
        return;
    }
    match action.id {
        "app.relaunch" => cx.restart(),
        "app.hide" => cx.hide(),
        "app.hideOthers" => cx.hide_other_apps(),
        "app.unhide" => cx.unhide_other_apps(),
        "app.quit" => cx.quit(),
        "window.new" => crate::root::open_window(cx),
        "window.close" => with_active_window(cx, |window| window.remove_window()),
        "window.minimize" => with_active_window(cx, |window| window.minimize_window()),
        "window.toggleMaximize" => with_active_window(cx, |window| {
            if !window.is_maximized() {
                window.zoom_window();
            }
        }),
        "view.toggleFullscreen" => {
            with_active_window(cx, |window| window.toggle_fullscreen())
        }
        _ => {}
    }
}

fn with_active_window(cx: &mut App, run: impl FnOnce(&mut Window)) {
    let Some(handle) = cx.active_window() else {
        return;
    };
    let _ = handle.update(cx, |_, window, _| run(window));
}
