//! 左侧导航栏（对应 `packages/app/src/shell/replica/sidebar.tsx` 与
//! `primary-nav.tsx`）。
//!
//! 保留无参的 [`render`] 供静态演示调用；实际窗口使用 [`Sidebar`] 实体，
//! 它观察 [`Navigation`] 并在点击后通过 `Navigation::navigate` 切换路由。

use gpui::{
    AnyElement, App, ClickEvent, Context, Div, Entity, FontWeight, Render, Stateful, Window,
    div, prelude::*, px,
};

use crate::navigation::{Navigation, Route};
use ui::theme::Theme;
use ui::widgets;

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

/// 一级导航目的地，对应 `primary-nav.tsx` 的 `DESTINATIONS`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SidebarDestination {
    Home,
    NewSession,
    Inbox,
    Scheduled,
    Explore,
    Knowledge,
    Settings,
}

impl SidebarDestination {
    pub const PRIMARY: [Self; 6] = [
        Self::Home,
        Self::NewSession,
        Self::Inbox,
        Self::Scheduled,
        Self::Explore,
        Self::Knowledge,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Home => "首页",
            Self::NewSession => "新会话",
            Self::Inbox => "收件箱",
            Self::Scheduled => "定时任务",
            Self::Explore => "探索",
            Self::Knowledge => "知识库",
            Self::Settings => "设置",
        }
    }

    pub fn glyph(self) -> &'static str {
        match self {
            Self::Home => "⌂",
            Self::NewSession => "＋",
            Self::Inbox => "▤",
            Self::Scheduled => "◷",
            Self::Explore => "◎",
            Self::Knowledge => "▦",
            Self::Settings => "⚙",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::NewSession => "new-session",
            Self::Inbox => "inbox",
            Self::Scheduled => "scheduled",
            Self::Explore => "explore",
            Self::Knowledge => "knowledge",
            Self::Settings => "settings",
        }
    }

    pub fn route(self) -> Route {
        match self {
            Self::Home => Route::Home,
            Self::NewSession => Route::NewSession { draft_id: None },
            Self::Inbox => Route::Inbox,
            Self::Scheduled => Route::Scheduled,
            Self::Explore => Route::Explore {
                section: None,
                id: None,
            },
            Self::Knowledge => Route::Knowledge,
            Self::Settings => Route::Settings { page: None },
        }
    }

    /// 当前路由是否属于该导航项；探索子路由与设置子页也算对应项。
    pub fn is_active(self, route: &Route) -> bool {
        match self {
            Self::Home => matches!(route, Route::Home),
            Self::NewSession => matches!(route, Route::NewSession { .. }),
            Self::Inbox => matches!(route, Route::Inbox),
            Self::Scheduled => matches!(route, Route::Scheduled),
            Self::Explore => matches!(route, Route::Explore { .. }),
            Self::Knowledge => matches!(route, Route::Knowledge),
            Self::Settings => matches!(route, Route::Settings { .. }),
        }
    }
}

/// 侧栏会话行。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SidebarSession {
    pub server: String,
    pub id: String,
    pub title: String,
    pub unread: bool,
}

impl SidebarSession {
    pub fn new(
        server: impl Into<String>,
        id: impl Into<String>,
        title: impl Into<String>,
    ) -> Self {
        Self {
            server: server.into(),
            id: id.into(),
            title: title.into(),
            unread: false,
        }
    }

    pub fn unread(mut self, unread: bool) -> Self {
        self.unread = unread;
        self
    }

    pub fn route(&self) -> Route {
        Route::Session {
            server: self.server.clone(),
            session_id: self.id.clone(),
        }
    }
}

/// 项目分组。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SidebarProject {
    pub id: String,
    pub name: String,
    pub expanded: bool,
    pub sessions: Vec<SidebarSession>,
}

impl SidebarProject {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            expanded: true,
            sessions: Vec::new(),
        }
    }

    pub fn with_sessions(mut self, sessions: Vec<SidebarSession>) -> Self {
        self.sessions = sessions;
        self
    }
}

/// 侧栏数据模型；项目、会话、账户均由驱动层注入。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SidebarModel {
    pub account_name: Option<String>,
    pub reconnecting: bool,
    pub projects: Vec<SidebarProject>,
}

/// 观察导航状态的侧栏实体。
pub struct Sidebar {
    navigation: Entity<Navigation>,
    model: SidebarModel,
}

impl Sidebar {
    pub fn new(navigation: Entity<Navigation>, cx: &mut Context<Self>) -> Self {
        Self::with_model(navigation, SidebarModel::default(), cx)
    }

    pub fn with_model(
        navigation: Entity<Navigation>,
        model: SidebarModel,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe(&navigation, |_, _, cx| cx.notify()).detach();
        Self { navigation, model }
    }

    pub fn model(&self) -> &SidebarModel {
        &self.model
    }

    pub fn set_model(&mut self, model: SidebarModel, cx: &mut Context<Self>) {
        self.model = model;
        cx.notify();
    }

    fn navigate_handler(&self, cx: &mut Context<Self>, destination: SidebarDestination) -> ClickHandler {
        let navigation = self.navigation.clone();
        Box::new(cx.listener(move |_this, _: &ClickEvent, _window, cx| {
            let route = destination.route();
            navigation.update(cx, |navigation, cx| navigation.navigate(route, cx));
        }))
    }

    fn route_handler(&self, cx: &mut Context<Self>, route: Route) -> ClickHandler {
        let navigation = self.navigation.clone();
        Box::new(cx.listener(move |_this, _: &ClickEvent, _window, cx| {
            let route = route.clone();
            navigation.update(cx, |navigation, cx| navigation.navigate(route, cx));
        }))
    }
}

impl Render for Sidebar {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let route = self.navigation.read(cx).route().clone();
        let mut children = vec![
            brand(&theme).into_any_element(),
            search_box(&theme).into_any_element(),
        ];

        let mut nav = div()
            .flex()
            .flex_col()
            .gap_0p5()
            .px_2()
            .mt_4()
            .child(widgets::section_label(&theme, "导航"));
        for destination in SidebarDestination::PRIMARY {
            let selected = destination.is_active(&route);
            let handler = self.navigate_handler(cx, destination);
            nav = nav.child(nav_row(
                &theme,
                destination.key(),
                Some(destination.glyph()),
                destination.label().to_string(),
                selected,
                false,
                Some(handler),
            ));
        }
        children.push(nav.into_any_element());

        let mut projects = div()
            .flex()
            .flex_col()
            .gap_0p5()
            .px_2()
            .mt_4()
            .child(widgets::section_label(&theme, "项目"));
        if self.model.projects.is_empty() {
            projects = projects.child(
                div()
                    .px_2()
                    .py_1()
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(theme.colors.text_muted)
                    .child("还没有项目，新建工作区后会显示在这里。"),
            );
        }
        for (index, project) in self.model.projects.iter().enumerate() {
            let on_toggle = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                if let Some(project) = this.model.projects.get_mut(index) {
                    project.expanded = !project.expanded;
                    cx.notify();
                }
            });
            projects = projects.child(nav_row(
                &theme,
                &format!("project-{index}"),
                Some(if project.expanded { "▾" } else { "▸" }),
                project.name.clone(),
                false,
                false,
                Some(Box::new(on_toggle)),
            ));
            if !project.expanded {
                continue;
            }
            if project.sessions.is_empty() {
                projects = projects.child(
                    div()
                        .h(theme.layout.sidebar_row_height)
                        .flex()
                        .items_center()
                        .pl(px(30.))
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child("暂无会话"),
                );
                continue;
            }
            for session in &project.sessions {
                let selected = matches!(
                    &route,
                    Route::Session { server, session_id }
                        if server == &session.server && session_id == &session.id
                );
                let handler = self.route_handler(cx, session.route());
                projects = projects.child(nav_row(
                    &theme,
                    &format!("session-{}-{}", session.server, session.id),
                    Some("◇"),
                    session.title.clone(),
                    selected,
                    true,
                    Some(handler),
                ).when(session.unread, |el| {
                    el.child(
                        div()
                            .size(px(6.))
                            .rounded_full()
                            .bg(theme.colors.accent),
                    )
                }));
            }
        }
        children.push(projects.into_any_element());

        let on_settings = {
            let navigation = self.navigation.clone();
            cx.listener(move |_this, _: &ClickEvent, _window, cx| {
                let route = Route::Settings { page: None };
                navigation.update(cx, |navigation, cx| navigation.navigate(route, cx));
            })
        };
        children.push(account(&theme, &self.model, Some(Box::new(on_settings))).into_any_element());

        let shell = div()
            .w(theme.layout.sidebar_width)
            .h_full()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .bg(theme.colors.sidebar_bg)
            .pt_3()
            .pb_2()
            .children(children);
        shell.into_any_element()
    }
}

/// 无交互的静态侧栏，保留原有调用签名。
pub fn render(theme: &Theme) -> AnyElement {
    let model = SidebarModel::default();
    let route = Route::Home;
    let mut children = vec![
        brand(theme).into_any_element(),
        search_box(theme).into_any_element(),
    ];

    let mut nav = div()
        .flex()
        .flex_col()
        .gap_0p5()
        .px_2()
        .mt_4()
        .child(widgets::section_label(theme, "导航"));
    for destination in SidebarDestination::PRIMARY {
        nav = nav.child(nav_row(
            theme,
            destination.key(),
            Some(destination.glyph()),
            destination.label().to_string(),
            destination.is_active(&route),
            false,
            None,
        ));
    }
    children.push(nav.into_any_element());

    let mut projects = div()
        .flex()
        .flex_col()
        .gap_0p5()
        .px_2()
        .mt_4()
        .child(widgets::section_label(theme, "项目"));
    if model.projects.is_empty() {
        projects = projects.child(
            div()
                .px_2()
                .py_1()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.text_muted)
                .child("还没有项目，新建工作区后会显示在这里。"),
        );
    }
    children.push(projects.into_any_element());
    children.push(account(theme, &model, None).into_any_element());

    div()
        .w(theme.layout.sidebar_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .bg(theme.colors.sidebar_bg)
        .pt_3()
        .pb_2()
        .children(children)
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
                .text_color(theme.colors.text_base)
                .child("Vulkara"),
        )
        .child(
            div()
                .px_1p5()
                .rounded(px(6.))
                .bg(theme.colors.raised_bg)
                .text_size(px(10.))
                .text_color(theme.colors.text_muted)
                .child("预览版"),
        )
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
        .rounded(px(8.))
        .border_1()
        .border_color(theme.colors.border_base)
        .bg(theme.colors.main_bg)
        .text_size(px(13.))
        .text_color(theme.colors.text_muted)
        .child("⌕")
        .child("搜索文件、命令和会话")
}

fn nav_row(
    theme: &Theme,
    key: &str,
    icon: Option<&str>,
    label: String,
    selected: bool,
    indent: bool,
    on_click: Option<ClickHandler>,
) -> Stateful<Div> {
    let clickable = on_click.is_some();
    let row = div()
        .id(format!("sidebar-row-{key}"))
        .h(theme.layout.sidebar_row_height)
        .w_full()
        .flex()
        .items_center()
        .gap_2()
        .px_2()
        .rounded(px(8.))
        .text_size(px(13.))
        .text_color(if selected {
            theme.colors.text_base
        } else {
            theme.colors.text_row
        })
        .when(indent, |el| el.pl(px(26.)))
        .when(selected, |el| el.bg(theme.colors.raised_bg))
        .when(clickable, |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .when_some(icon.map(str::to_string), |el, glyph| {
            el.child(
                div()
                    .w(px(14.))
                    .flex_shrink_0()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child(glyph),
            )
        })
        .child(div().flex_1().min_w(px(0.)).overflow_hidden().child(label));
    match on_click {
        Some(handler) => row.on_click(handler),
        None => row,
    }
}

fn account(theme: &Theme, model: &SidebarModel, on_settings: Option<ClickHandler>) -> Div {
    let status_color = if model.reconnecting {
        theme.colors.accent
    } else {
        theme.colors.text_muted
    };
    let name = if model.reconnecting {
        "正在连接…"
    } else {
        model.account_name.as_deref().unwrap_or("本地账户")
    };
    let settings = {
        let el = div()
            .id("sidebar-settings")
            .rounded(px(8.))
            .when_some(on_settings, |el, handler| el.on_click(handler))
            .child(widgets::icon_chip(theme, SidebarDestination::Settings.glyph()));
        el
    };
    div()
        .flex_shrink_0()
        .mx_2()
        .mt_2()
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
                .text_color(theme.colors.on_accent)
                .child(
                    model
                        .account_name
                        .as_deref()
                        .and_then(|name| name.chars().next())
                        .unwrap_or('V')
                        .to_uppercase()
                        .to_string(),
                ),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .flex()
                .flex_col()
                .child(
                    div()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_base)
                        .child(name.to_string()),
                )
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(status_color)
                        .child(if model.reconnecting {
                            "正在连接…"
                        } else {
                            "Vulkara"
                        }),
                ),
        )
        .child(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::SettingsPage;

    #[test]
    fn destinations_map_to_routes_and_match_subroutes() {
        for destination in SidebarDestination::PRIMARY {
            assert!(destination.is_active(&destination.route()));
        }
        assert!(SidebarDestination::Explore.is_active(&Route::Explore {
            section: Some("plugins".into()),
            id: Some("x".into()),
        }));
        assert!(SidebarDestination::Settings.is_active(&Route::Settings {
            page: Some(SettingsPage::Models),
        }));
        assert!(!SidebarDestination::Settings.is_active(&Route::Home));
        assert!(!SidebarDestination::Home.is_active(&Route::Session {
            server: "local".into(),
            session_id: "s1".into(),
        }));
        assert!(SidebarDestination::NewSession.is_active(&Route::NewSession {
            draft_id: Some("d1".into()),
        }));
        assert_eq!(
            SidebarDestination::PRIMARY.map(SidebarDestination::label),
            ["首页", "新会话", "收件箱", "定时任务", "探索", "知识库"]
        );
    }

    #[test]
    fn session_routes_and_default_model_stay_empty() {
        let session = SidebarSession::new("local", "s-1", "调试登录").unread(true);
        assert_eq!(
            session.route(),
            Route::Session {
                server: "local".into(),
                session_id: "s-1".into(),
            }
        );
        assert!(session.unread);

        let project = SidebarProject::new("p1", "vulkara").with_sessions(vec![session]);
        assert!(project.expanded);
        assert_eq!(project.sessions.len(), 1);

        let model = SidebarModel::default();
        assert!(model.projects.is_empty());
        assert!(model.account_name.is_none());
        assert!(!model.reconnecting);
    }
}
