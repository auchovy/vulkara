//! 设置屏幕：左侧导航、顶部搜索与右侧分页（对应
//! `packages/app/src/settings/shell.tsx`、`navigation.tsx`、`search.tsx`）。
//!
//! 屏幕在内存中保存一份 [`Settings`] 与 [`MemorySettings`]，主 agent
//! 通过 [`Screen::set_settings`] / [`Screen::set_memory`] 从持久化层灌入，
//! 并读取 [`Screen::settings`] / [`Screen::memory`] 写回。

use gpui::{
    AnyElement, ClickEvent, Context, Div, Entity, FocusHandle, FontWeight, IntoElement,
    KeyDownEvent, Render, SharedString, Stateful, Window, div, prelude::*, px, relative,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route, SettingsPage};

use super::model::{MemorySettings, Settings};
use super::page_label;
use super::pages;
use super::search::{
    SettingsSearchCategory, SettingsSearchInput, SettingsSearchItem, SettingsSearchProject,
    SettingsSearchServer, group_results, rank, settings_search_index,
};

/// 配色方案偏好；实际主题仍由窗口外观决定，接入后由主程序落地。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum ColorScheme {
    Light,
    Dark,
    #[default]
    System,
}

/// 左侧导航顺序与分组起始位置。
const NAV_ITEMS: [SettingsPage; 13] = [
    SettingsPage::General,
    SettingsPage::Appearance,
    SettingsPage::Notifications,
    SettingsPage::Keybinds,
    SettingsPage::Permissions,
    SettingsPage::Workspaces,
    SettingsPage::Memory,
    SettingsPage::Models,
    SettingsPage::Providers,
    SettingsPage::Servers,
    SettingsPage::Trash,
    SettingsPage::Experimental,
    SettingsPage::About,
];

const NAV_GROUPS: &[(usize, &str)] = &[(0, "偏好"), (5, "服务端"), (11, "关于")];

/// 设置屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    navigation: Entity<Navigation>,
    page: SettingsPage,
    settings: Settings,
    memory: MemorySettings,
    query: String,
    search_focus: FocusHandle,
    keybind_query: String,
    keybind_focus: FocusHandle,
    pub(crate) color_scheme: ColorScheme,
    pub(crate) zoom_percent: f64,
    pub(crate) pinch_zoom: bool,
    pub(crate) spellcheck: bool,
    pub(crate) sound_preview: Option<String>,
}

impl Screen {
    /// 按当前路由创建屏幕，并在路由变化时同步分页。
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let page = match navigation.read(cx).route() {
            Route::Settings { page } => page.unwrap_or(SettingsPage::General),
            _ => SettingsPage::General,
        };

        let screen = Self {
            navigation,
            page,
            settings: Settings::default(),
            memory: MemorySettings::default(),
            query: String::new(),
            search_focus: cx.focus_handle(),
            keybind_query: String::new(),
            keybind_focus: cx.focus_handle(),
            color_scheme: ColorScheme::System,
            zoom_percent: 100.,
            pinch_zoom: true,
            spellcheck: true,
            sound_preview: None,
        };

        cx.observe(&screen.navigation, |this, navigation, cx| {
            let route = navigation.read(cx).route().clone();
            this.sync_route(&route, cx);
        })
        .detach();

        screen
    }

    /// 当前设置分页。
    pub fn page(&self) -> SettingsPage {
        self.page
    }

    /// 当前设置快照；主程序可在此读取以写回 `settings.v3`。
    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// 当前记忆设置快照（服务端全局配置）。
    pub fn memory(&self) -> &MemorySettings {
        &self.memory
    }

    /// 从持久化层灌入设置并刷新界面。
    pub fn set_settings(&mut self, settings: Settings, cx: &mut Context<Self>) {
        self.settings = settings;
        cx.notify();
    }

    /// 从服务端灌入记忆设置并刷新界面。
    pub fn set_memory(&mut self, memory: MemorySettings, cx: &mut Context<Self>) {
        self.memory = memory;
        cx.notify();
    }

    /// 切换到指定设置分页，并把路由同步为 `Route::Settings { page: Some(page) }`。
    pub fn navigate(&mut self, page: SettingsPage, cx: &mut Context<Self>) {
        self.page = page;
        self.query.clear();
        self.keybind_query.clear();
        self.navigation.update(cx, |navigation, cx| {
            navigation.navigate(Route::Settings { page: Some(page) }, cx);
        });
        cx.notify();
    }

    pub(crate) fn edit_settings(&mut self, apply: impl FnOnce(&mut Settings)) {
        apply(&mut self.settings);
    }

    pub(crate) fn edit_memory(&mut self, apply: impl FnOnce(&mut MemorySettings)) {
        apply(&mut self.memory);
    }

    pub(crate) fn keybind_query(&self) -> &str {
        &self.keybind_query
    }

    fn sync_route(&mut self, route: &Route, cx: &mut Context<Self>) {
        let Route::Settings { page } = route else {
            return;
        };
        let next = page.unwrap_or(SettingsPage::General);
        if self.page != next {
            self.page = next;
            self.query.clear();
            self.keybind_query.clear();
            cx.notify();
        }
    }

    fn sidebar(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut children: Vec<AnyElement> = Vec::with_capacity(NAV_ITEMS.len() + NAV_GROUPS.len() + 1);
        children.push(
            div()
                .px(theme.layout.menu_item_padding)
                .pb_2()
                .text_size(px(15.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(theme.colors.text_base)
                .child("设置")
                .into_any_element(),
        );

        for (index, page) in NAV_ITEMS.into_iter().enumerate() {
            if let Some((_, label)) = NAV_GROUPS.iter().find(|(start, _)| *start == index) {
                children.push(
                    div()
                        .mt_2()
                        .px(theme.layout.menu_item_padding)
                        .text_size(px(11.))
                        .text_color(theme.colors.text_muted)
                        .child(*label)
                        .into_any_element(),
                );
            }
            children.push(
                nav_item(theme, page, self.page == page, index, cx).into_any_element(),
            );
        }

        div()
            .id("settings-sidebar")
            .w(theme.layout.sidebar_width)
            .flex_shrink_0()
            .h_full()
            .min_h(px(0.))
            .overflow_y_scroll()
            .border_r_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.sidebar_bg)
            .flex()
            .flex_col()
            .gap(px(2.))
            .p(px(12.))
            .children(children)
    }

    fn search_header(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex_shrink_0()
            .px(px(24.))
            .py(px(12.))
            .border_b_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.titlebar_bg)
            .child(self.main_search(theme, cx))
    }

    fn main_search(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        search_field(
            theme,
            &self.query,
            "搜索设置",
            "settings-search",
            &self.search_focus,
            |screen, event, cx| {
                if apply_key_edit(&mut screen.query, event) {
                    cx.notify();
                }
            },
            cx,
        )
    }

    pub(crate) fn keybind_search(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        search_field(
            theme,
            &self.keybind_query,
            "搜索快捷键",
            "settings-keybind-search",
            &self.keybind_focus,
            |screen, event, cx| {
                if apply_key_edit(&mut screen.keybind_query, event) {
                    cx.notify();
                }
            },
            cx,
        )
    }

    fn content(&self, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        if !self.query.trim().is_empty() {
            return self.search_results(theme, cx);
        }

        let page_view = match self.page {
            SettingsPage::General => pages::general::render(self, theme, cx),
            SettingsPage::Appearance => pages::appearance::render(self, theme, cx),
            SettingsPage::Keybinds => pages::keybinds::render(self, theme, cx),
            SettingsPage::Permissions => pages::permissions::render(self, theme, cx),
            SettingsPage::Workspaces => pages::workspaces::render(self, theme, cx),
            SettingsPage::Experimental => pages::experimental::render(self, theme, cx),
            SettingsPage::Notifications => pages::notifications::render(self, theme, cx),
            SettingsPage::Memory => pages::memory::render(self, theme, cx),
            SettingsPage::Models => pages::models::render(self, theme, cx),
            SettingsPage::Providers => pages::providers::render(self, theme, cx),
            SettingsPage::Servers => pages::servers::render(self, theme, cx),
            SettingsPage::Trash => pages::trash::render(self, theme, cx),
            SettingsPage::About => pages::about::render(self, theme, cx),
        };

        div()
            .id("settings-page-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .child(
                div().w_full().flex().justify_center().child(
                    div()
                        .w_full()
                        .max_w(theme.layout.conversation_max_width)
                        .px(px(24.))
                        .py(px(24.))
                        .child(page_view),
                ),
            )
            .into_any_element()
    }

    fn search_results(&self, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let servers = search_servers();
        let index = settings_search_index(&SettingsSearchInput {
            servers: &servers,
            selected: Some("local"),
            desktop: true,
            mobile: false,
        });
        let ranked = rank(&self.query, &index);
        let shown = group_results(&ranked);

        let mut children: Vec<AnyElement> = Vec::new();
        if shown.is_empty() {
            children.push(
                pages::empty_state(
                    theme,
                    "没有匹配的设置项",
                    "换一个关键词，或从左侧导航进入具体分页。",
                )
                .into_any_element(),
            );
        } else {
            let mut category: Option<SettingsSearchCategory> = None;
            for item in &shown {
                let current = item.category();
                if category != Some(current) {
                    category = Some(current);
                    children.push(
                        div()
                            .text_size(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(theme.colors.text_secondary)
                            .child(current.label())
                            .into_any_element(),
                    );
                }
                children.push(result_row(theme, item, cx).into_any_element());
            }
        }

        div()
            .id("settings-search-results")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .child(
                div().w_full().flex().justify_center().child(
                    div()
                        .w_full()
                        .max_w(theme.layout.conversation_max_width)
                        .px(px(24.))
                        .py(px(24.))
                        .flex()
                        .flex_col()
                        .gap(px(12.))
                        .children(children),
                ),
            )
            .into_any_element()
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());

        div()
            .size_full()
            .flex()
            .flex_row()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(self.sidebar(&theme, cx))
            .child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .h_full()
                    .min_h(px(0.))
                    .flex()
                    .flex_col()
                    .bg(theme.colors.main_bg)
                    .child(self.search_header(&theme, cx))
                    .child(self.content(&theme, cx)),
            )
    }
}

fn nav_item(
    theme: &Theme,
    page: SettingsPage,
    active: bool,
    index: usize,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        screen.navigate(page, cx);
    });

    div()
        .id(("settings-nav", index))
        .h(theme.layout.menu_item_height)
        .px(theme.layout.menu_item_padding)
        .flex()
        .items_center()
        .rounded(theme.layout.menu_item_radius)
        .text_size(px(13.))
        .cursor_pointer()
        .when(active, |el| {
            el.bg(theme.colors.active_bg)
                .text_color(theme.colors.text_base)
                .font_weight(FontWeight::MEDIUM)
        })
        .when(!active, |el| {
            el.text_color(theme.colors.text_secondary)
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(on_click)
        .child(page_label(page))
}

fn result_row(
    theme: &Theme,
    item: &SettingsSearchItem,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let page = item.page;
    let id = SharedString::from(format!("settings-result-{}", item.id));
    let on_click = cx.listener(move |screen, _: &ClickEvent, _, cx| {
        screen.navigate(page, cx);
    });
    let meta = if item.owner.is_empty() {
        item.page_name.clone()
    } else {
        format!("{} · {}", item.page_name, item.owner)
    };

    div()
        .id(id)
        .w_full()
        .px(px(12.))
        .py(px(10.))
        .flex()
        .flex_col()
        .gap_1()
        .rounded(theme.layout.menu_item_radius)
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(on_click)
        .child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(item.title.clone()),
        )
        .when(!item.description.is_empty(), |el| {
            el.child(
                div()
                    .text_size(px(12.))
                    .line_height(relative(1.5))
                    .text_color(theme.colors.text_muted)
                    .child(item.description.clone()),
            )
        })
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_secondary)
                .child(meta),
        )
}

fn search_field(
    theme: &Theme,
    query: &str,
    placeholder: &str,
    id: &'static str,
    focus: &FocusHandle,
    on_key: impl Fn(&mut Screen, &KeyDownEvent, &mut Context<Screen>) + 'static,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let on_key = cx.listener(move |screen, event: &KeyDownEvent, _, cx| on_key(screen, event, cx));
    let focus_for_click = focus.clone();
    let on_click = cx.listener(move |_, _: &ClickEvent, window, cx| {
        window.focus(&focus_for_click, cx);
    });
    let text = if query.is_empty() {
        placeholder.to_string()
    } else {
        query.to_string()
    };

    div()
        .id(id)
        .h(theme.layout.sidebar_search_height)
        .w_full()
        .flex()
        .items_center()
        .px(px(10.))
        .rounded(theme.layout.menu_item_radius)
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .text_size(px(13.))
        .text_color(if query.is_empty() {
            theme.colors.text_muted
        } else {
            theme.colors.text_base
        })
        .track_focus(focus)
        .on_key_down(on_key)
        .on_click(on_click)
        .child(text)
}

fn apply_key_edit(target: &mut String, event: &KeyDownEvent) -> bool {
    let key = event.keystroke.key.to_lowercase();

    if key == "backspace" {
        return target.pop().is_some();
    }

    if key == "escape" {
        if target.is_empty() {
            return false;
        }
        target.clear();
        return true;
    }

    if let Some(ch) = event.keystroke.key_char.as_deref() {
        if !ch.is_empty() && !ch.chars().any(|c| c.is_control()) {
            target.push_str(ch);
            return true;
        }
    }

    false
}

fn search_servers() -> Vec<SettingsSearchServer> {
    vec![SettingsSearchServer {
        key: "local".to_string(),
        name: "本地服务器".to_string(),
        connected: true,
        projects: vec![SettingsSearchProject {
            id: "project-local".to_string(),
            name: "Vulkara".to_string(),
            worktree: "/projects/vulkara".to_string(),
            custom_icon: false,
        }],
    }]
}
