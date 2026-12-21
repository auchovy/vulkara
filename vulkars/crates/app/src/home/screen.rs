//! 首页屏幕（对应 Electron `packages/app/src/home/{route,model}.tsx` 与
//! `home/{projects,sessions}/view.tsx`）。
//!
//! 双栏布局：左侧是服务器分组、项目列表与本机草稿入口，右侧是会话搜索、
//! 分组列表与空态/加载态/错误态。界面只读模型派生的结果，所有需要 I/O 的
//! 动作写成副作用队列交给外部驱动层。

use gpui::{
    AnyElement, ClickEvent, Context, Div, Entity, FontWeight, Render, Stateful, Subscription,
    Window, div, prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

use super::model::{
    HomeProjectSelection, LocalDraft, LocalProject, ProjectServer,
    focused_server_key, get_filename, latest_local_draft, local_draft_title,
    open_home_draft_route, path_key, selected_project_directories,
    toggle_home_project_selection,
};
use super::projects::{
    HomeProjectsState, ProjectDeleteConfirm, ProjectDeleteDialog, ProjectMenuAction,
    ProjectMenuContext, ProjectRenameDraft, ProjectRenamePlan, project_delete_dialog,
    project_groups, project_key, project_menu_items, plan_project_rename,
};
use super::sessions::{
    HOME_SESSION_LIMIT, HomeSession, HomeSessionEffect, HomeSessionRecord, HomeSessionsEvent,
    HomeSessionsMachine, HomeSessionsState, PinnedSessions, build_home_session_records,
    filter_home_sessions, group_sessions, home_session_location, home_session_search_key,
    local_day, looks_like_session_id, merge_home_session_index, merge_pinned_records,
    next_search_key, parse_home_session_index, plan_archive_session, plan_delete_session,
    plan_open_session, plan_session_rename,
    retain_home_sessions, search_placeholder, session_tree_descendants,
};

/// 项目重命名请求：界面完成校验后交给驱动层写回服务端。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectRenameRequest {
    pub server_key: String,
    pub directory: String,
    pub plan: ProjectRenamePlan,
}

/// 首页屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    navigation: Entity<Navigation>,
    _navigation_sub: Subscription,
    pub servers: Vec<ProjectServer>,
    pub projects: Vec<LocalProject>,
    /// 待合并的远端索引分页（按到达顺序累加）。
    fetched_sessions: Vec<HomeSession>,
    /// 本地已知会话与待移除会话。
    known_sessions: Vec<HomeSession>,
    removed_ids: Vec<String>,
    pub pinned: PinnedSessions,
    pub selection: HomeProjectSelection,
    pub projects_state: HomeProjectsState,
    pub sessions: HomeSessionsMachine,
    pub search_query: String,
    pub search_focused: bool,
    pub search_highlighted: String,
    pub search_exact: Option<HomeSessionRecord>,
    pub drafts: Vec<LocalDraft>,
    pub rename_draft: Option<ProjectRenameDraft>,
    pub delete_confirm: Option<ProjectDeleteConfirm>,
    pub session_rename: Option<(String, String)>,
    pub loading: bool,
    error_message: Option<String>,
    pub project_rename_request: Option<ProjectRenameRequest>,
    project_delete_request: Option<ProjectDeleteConfirm>,
    pub add_project_requested: bool,
    pub pending_new_session_project: Option<String>,
    pub refresh_requested: bool,
    effects: Vec<HomeSessionEffect>,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            navigation,
            _navigation_sub: subscription,
            servers: Vec::new(),
            projects: Vec::new(),
            fetched_sessions: Vec::new(),
            known_sessions: Vec::new(),
            removed_ids: Vec::new(),
            pinned: PinnedSessions::default(),
            selection: HomeProjectSelection::default(),
            projects_state: HomeProjectsState::default(),
            sessions: HomeSessionsMachine::default(),
            search_query: String::new(),
            search_focused: false,
            search_highlighted: String::new(),
            search_exact: None,
            drafts: Vec::new(),
            rename_draft: None,
            delete_confirm: None,
            session_rename: None,
            loading: true,
            error_message: None,
            project_rename_request: None,
            project_delete_request: None,
            add_project_requested: false,
            pending_new_session_project: None,
            refresh_requested: false,
            effects: Vec::new(),
        }
    }

    pub fn set_servers(&mut self, servers: Vec<ProjectServer>, cx: &mut Context<Self>) {
        self.servers = servers;
        if focused_server_key(&self.servers, &self.selection).is_none() {
            self.selection.server = None;
        }
        cx.notify();
    }

    pub fn set_projects(&mut self, projects: Vec<LocalProject>, cx: &mut Context<Self>) {
        self.projects = projects;
        cx.notify();
    }

    pub fn set_drafts(&mut self, drafts: Vec<LocalDraft>, cx: &mut Context<Self>) {
        self.drafts = drafts;
        cx.notify();
    }

    pub fn set_pinned(&mut self, ids: Vec<String>, cx: &mut Context<Self>) {
        self.pinned = PinnedSessions::from_ids(ids);
        cx.notify();
    }

    /// 清空并替换远端索引（首次加载或重试后的分页）。
    pub fn reset_fetched_sessions(&mut self, fetched: Vec<HomeSession>, cx: &mut Context<Self>) {
        self.fetched_sessions = fetched;
        cx.notify();
    }

    pub fn append_fetched_sessions(&mut self, fetched: Vec<HomeSession>, cx: &mut Context<Self>) {
        let now = now_millis();
        let merged = retain_home_sessions(
            &[self.fetched_sessions.clone(), fetched].concat(),
            super::sessions::HOME_SESSION_INDEX_LIMIT,
            now,
        );
        self.fetched_sessions = merged;
        cx.notify();
    }

    pub fn set_known_sessions(&mut self, known: Vec<HomeSession>, cx: &mut Context<Self>) {
        self.known_sessions = known;
        cx.notify();
    }

    /// 本地移除后立即生效的待清理会话 ID（归档/删除）。
    pub fn mark_removed(&mut self, session_ids: &[String], cx: &mut Context<Self>) {
        self.removed_ids.extend(session_ids.iter().cloned());
        self.pinned.remove(session_ids);
        cx.notify();
    }

    /// 驱动层加载完成：更新状态机并按传入计数决定 ready / empty。
    pub fn sessions_loaded(&mut self, count: usize, cx: &mut Context<Self>) {
        self.loading = false;
        self.error_message = None;
        self.sessions.dispatch(HomeSessionsEvent::Loaded { count });
        cx.notify();
    }

    pub fn sessions_failed(&mut self, message: impl Into<String>, cx: &mut Context<Self>) {
        let message = message.into();
        self.loading = false;
        self.error_message = Some(message.clone());
        self.sessions.dispatch(HomeSessionsEvent::Failed { message });
        cx.notify();
    }

    /// 重试：清空错误并请求驱动层重新加载。
    pub fn retry(&mut self, cx: &mut Context<Self>) {
        self.loading = true;
        self.error_message = None;
        self.sessions.dispatch(HomeSessionsEvent::Reset);
        self.refresh_requested = true;
        cx.notify();
    }

    pub fn take_refresh_requested(&mut self) -> bool {
        std::mem::take(&mut self.refresh_requested)
    }

    pub fn take_effects(&mut self) -> Vec<HomeSessionEffect> {
        std::mem::take(&mut self.effects)
    }

    pub fn take_project_rename_request(&mut self) -> Option<ProjectRenameRequest> {
        self.project_rename_request.take()
    }

    /// 确认删除后交给驱动层的请求（用户点下「删除」后才会返回）。
    pub fn take_delete_confirm(&mut self) -> Option<ProjectDeleteConfirm> {
        self.project_delete_request.take()
    }

    /// 驱动层读取后重置「添加项目」请求。
    pub fn take_add_project_request(&mut self) -> bool {
        std::mem::take(&mut self.add_project_requested)
    }

    /// 供输入层更新项目重命名输入框内容。
    pub fn set_project_rename_draft(&mut self, label: String, cx: &mut Context<Self>) {
        if let Some(draft) = &mut self.rename_draft {
            draft.label = label;
            cx.notify();
        }
    }

    /// 当前服务器下的项目列表（会话与项目侧栏共用）。
    pub fn visible_projects(&self) -> Vec<LocalProject> {
        let server = focused_server_key(&self.servers, &self.selection);
        match server {
            Some(server) => self
                .projects
                .iter()
                .filter(|project| project.server_key == server)
                .cloned()
                .collect(),
            None => self.projects.clone(),
        }
    }

    /// 经过置顶排序和数量上限后的当前会话记录（按选中项目过滤）。
    pub fn visible_records(&self) -> Vec<HomeSessionRecord> {
        let now = now_millis();
        let merged = merge_home_session_index(&self.fetched_sessions, &self.known_sessions);
        let alive: Vec<HomeSession> = merged
            .into_iter()
            .filter(|session| !self.removed_ids.iter().any(|id| id == &session.id))
            .collect();
        let indexed = retain_home_sessions(&alive, HOME_SESSION_LIMIT, now);
        let directories = selected_project_directories(&self.projects, &self.selection);
        let all = build_home_session_records(
            &indexed,
            directories.as_deref(),
            &self.projects,
            None,
        );
        merge_pinned_records(&all, self.pinned.ids(), HOME_SESSION_LIMIT)
    }

    /// 搜索使用的完整记录（已按选中项目过滤，但不受置顶上限影响）。
    pub fn search_records(&self) -> Vec<HomeSessionRecord> {
        let merged = merge_home_session_index(&self.fetched_sessions, &self.known_sessions);
        let alive: Vec<HomeSession> = merged
            .into_iter()
            .filter(|session| !self.removed_ids.iter().any(|id| id == &session.id))
            .collect();
        let directories = selected_project_directories(&self.projects, &self.selection);
        build_home_session_records(
            &alive,
            directories.as_deref(),
            &self.projects,
            None,
        )
    }

    pub fn visible_groups(&self) -> Vec<super::sessions::HomeSessionGroup> {
        let now = now_millis();
        let today = local_day(now);
        let yesterday = today - 1;
        group_sessions(&self.visible_records(), self.pinned.ids(), today, yesterday)
    }

    /// 搜索框占位文案。
    pub fn search_placeholder(&self) -> String {
        let project_name = self
            .visible_projects()
            .into_iter()
            .find(|project| {
                self.selection
                    .directory
                    .as_deref()
                    .is_some_and(|directory| path_key(directory) == path_key(&project.worktree))
            })
            .map(|project| project.display_name().to_string());
        let server_label = (self.servers.len() > 1).then(|| {
            self.servers
                .iter()
                .find(|server| self.selection.server.as_deref() == Some(server.key.as_str()))
                .map(|server| server.name.clone())
        }).flatten();
        search_placeholder(project_name.as_deref(), server_label.as_deref())
    }

    fn is_search_open(&self) -> bool {
        self.search_focused && !self.search_query.trim().is_empty()
    }

    fn toggle_collapsed(&mut self, server_key: &str) {
        self.projects_state.toggle_collapsed(server_key);
    }

    fn select_project(&mut self, server_key: &str, project: &LocalProject, cx: &mut Context<Self>) {
        let server = server_key.to_string();
        if self
            .servers
            .iter()
            .find(|item| item.key == server)
            .is_some_and(|item| !item.is_ready())
        {
            return;
        }
        self.selection =
            toggle_home_project_selection(self.selection.clone(), &server, project);
        cx.notify();
    }

    /// 打开首页入口：最近一份草稿，没有时新建。
    pub fn open_local_draft(&mut self, cx: &mut Context<Self>) {
        let route = open_home_draft_route(&self.drafts);
        self.navigation
            .update(cx, |navigation, cx| navigation.navigate(route, cx));
        cx.notify();
    }

    /// 「新会话」按钮：优先带选中项目打开，否则与草稿入口一致。
    pub fn open_new_session(&mut self, cx: &mut Context<Self>) {
        self.pending_new_session_project = self
            .visible_projects()
            .into_iter()
            .find(|project| {
                self.selection
                    .directory
                    .as_deref()
                    .is_some_and(|directory| path_key(directory) == path_key(&project.worktree))
            })
            .map(|project| project.worktree);
        self.open_local_draft(cx);
    }

    /// 在指定项目下新建会话。
    pub fn open_project_new_session(
        &mut self,
        server_key: &str,
        directory: &str,
        cx: &mut Context<Self>,
    ) {
        self.selection = HomeProjectSelection {
            server: Some(server_key.to_string()),
            directory: Some(directory.to_string()),
        };
        self.pending_new_session_project = Some(directory.to_string());
        self.navigation.update(cx, |navigation, cx| {
            navigation.navigate(Route::NewSession { draft_id: None }, cx)
        });
        cx.notify();
    }

    pub fn open_draft(&mut self, draft_id: &str, cx: &mut Context<Self>) {
        self.navigation.update(cx, |navigation, cx| {
            navigation.navigate(
                Route::NewSession {
                    draft_id: Some(draft_id.to_string()),
                },
                cx,
            )
        });
        cx.notify();
    }

    /// 打开会话；`background` 为真时只登记副作用不跳转。
    pub fn open_session(&mut self, record: &HomeSessionRecord, background: bool, cx: &mut Context<Self>) {
        self.effects.push(plan_open_session(&record.session, background));
        if !background {
            let server = focused_server_key(&self.servers, &self.selection)
                .unwrap_or_else(|| record.project.server_key.clone());
            let session_id = record.session.id.clone();
            self.navigation.update(cx, |navigation, cx| {
                navigation.navigate(
                    Route::Session {
                        server,
                        session_id,
                    },
                    cx,
                )
            });
        }
        cx.notify();
    }

    pub fn toggle_pin(&mut self, session_id: &str, cx: &mut Context<Self>) {
        self.pinned.toggle(session_id);
        cx.notify();
    }

    /// 归档：立刻乐观移除并返回归档副作用。
    pub fn archive_session(&mut self, record: &HomeSessionRecord, cx: &mut Context<Self>) {
        let descendants: Vec<String> = self
            .search_records()
            .into_iter()
            .filter(|item| {
                item.session.directory == record.session.directory && item.session.id != record.session.id
            })
            .map(|item| item.session.id)
            .collect();
        let plan = plan_archive_session(&record.session, &descendants);
        self.effects.push(plan.effect);
        self.mark_removed(&plan.session_ids, cx);
        cx.notify();
    }

    /// 取消归档：交给驱动层写回服务端后重新加载。
    pub fn unarchive_session(&mut self, session_id: &str, cx: &mut Context<Self>) {
        self.effects.push(HomeSessionEffect::Unarchive {
            session_id: session_id.to_string(),
        });
        self.removed_ids.retain(|id| id != session_id);
        cx.notify();
    }

    pub fn begin_session_rename(&mut self, session_id: &str, cx: &mut Context<Self>) {
        let current = self
            .search_records()
            .into_iter()
            .find(|record| record.session.id == session_id)
            .map(|record| record.session.title.unwrap_or_default())
            .unwrap_or_default();
        self.session_rename = Some((session_id.to_string(), current));
        cx.notify();
    }

    pub fn set_session_rename_draft(&mut self, draft: String, cx: &mut Context<Self>) {
        if let Some((_, value)) = &mut self.session_rename {
            *value = draft;
            cx.notify();
        }
    }

    pub fn commit_session_rename(&mut self, cx: &mut Context<Self>) {
        let Some((session_id, draft)) = self.session_rename.clone() else {
            return;
        };
        let current = self
            .search_records()
            .into_iter()
            .find(|record| record.session.id == session_id)
            .and_then(|record| record.session.title);
        if let Some(title) = plan_session_rename(&draft, current.as_deref()) {
            self.effects.push(HomeSessionEffect::Rename {
                session_id,
                title,
            });
        }
        self.session_rename = None;
        cx.notify();
    }

    pub fn cancel_session_rename(&mut self, cx: &mut Context<Self>) {
        self.session_rename = None;
        cx.notify();
    }

    pub fn confirm_delete_session(&mut self, record: &HomeSessionRecord, cx: &mut Context<Self>) {
        let descendants =
            session_tree_descendants(&self.search_records().into_iter().map(|item| item.session).collect::<Vec<_>>(), &record.session.id);
        self.effects.extend(plan_delete_session(&record.session, &descendants));
        self.mark_removed(&[record.session.id.clone()], cx);
        cx.notify();
    }

    pub fn update_search(&mut self, query: String, cx: &mut Context<Self>) {
        self.search_query = query;
        self.search_highlighted.clear();
        self.search_exact = None;
        cx.notify();
    }

    pub fn focus_search(&mut self, cx: &mut Context<Self>) {
        self.search_focused = true;
        cx.notify();
    }

    pub fn close_search(&mut self, cx: &mut Context<Self>) {
        self.search_query.clear();
        self.search_focused = false;
        self.search_exact = None;
        cx.notify();
    }

    /// 驱动层按会话 ID 精确查询后的回填（已归档会话返回 `None`）。
    pub fn set_search_exact(&mut self, session: Option<HomeSession>, cx: &mut Context<Self>) {
        self.search_exact = session.and_then(|session| {
            let record = build_home_session_records(
                &[session],
                None,
                &self.projects,
                None,
            );
            record.into_iter().next()
        });
        cx.notify();
    }

    pub fn search_active_key(&self) -> Option<String> {
        let records = self.current_search_results();
        if records.iter().any(|record| home_session_search_key(record) == self.search_highlighted) {
            return Some(self.search_highlighted.clone());
        }
        records.first().map(home_session_search_key)
    }

    pub fn move_search_highlight(&mut self, delta: isize, cx: &mut Context<Self>) {
        let records = self.current_search_results();
        let active = self.search_active_key().unwrap_or_default();
        if let Some(next) = next_search_key(&records, &active, delta) {
            self.search_highlighted = next;
            cx.notify();
        }
    }

    fn current_search_results(&self) -> Vec<HomeSessionRecord> {
        let all = self.search_records();
        filter_home_sessions(&all, &self.search_query, self.search_exact.as_ref())
            .into_iter()
            .cloned()
            .collect()
    }

    pub fn open_search_active(&mut self, cx: &mut Context<Self>) {
        let active = self.search_active_key();
        let Some(active) = active else { return };
        let record = self
            .current_search_results()
            .into_iter()
            .find(|record| home_session_search_key(record) == active);
        if let Some(record) = record {
            self.open_session(&record, false, cx);
            self.close_search(cx);
        }
    }

    /// 触发项目重命名：输入为空或未变化时忽略。
    pub fn commit_project_rename(&mut self, label: &str, cx: &mut Context<Self>) {
        let Some(draft) = self.rename_draft.clone() else {
            return;
        };
        let project = self
            .projects
            .iter()
            .find(|project| {
                project.server_key == draft.server_key
                    && path_key(&project.worktree) == path_key(&draft.directory)
            })
            .cloned();
        if let Some(project) = project {
            if let Some(plan) = plan_project_rename(label, &project.worktree, project.display_name())
            {
                self.project_rename_request = Some(ProjectRenameRequest {
                    server_key: draft.server_key.clone(),
                    directory: draft.directory.clone(),
                    plan,
                });
            }
        }
        self.rename_draft = None;
        cx.notify();
    }

    pub fn cancel_project_rename(&mut self, cx: &mut Context<Self>) {
        self.rename_draft = None;
        cx.notify();
    }

    pub fn request_delete_project(&mut self, project: &LocalProject, cx: &mut Context<Self>) {
        if let Some(dialog) = project_delete_dialog(project) {
            self.delete_confirm = Some(ProjectDeleteConfirm {
                server_key: project.server_key.clone(),
                directory: project.worktree.clone(),
                dialog,
            });
        }
        cx.notify();
    }

    pub fn cancel_delete_project(&mut self, cx: &mut Context<Self>) {
        self.delete_confirm = None;
        cx.notify();
    }

    fn on_project_menu_action(
        &mut self,
        server_key: &str,
        project: &LocalProject,
        action: ProjectMenuAction,
        cx: &mut Context<Self>,
    ) {
        self.projects_state.close_menu();
        match action {
            ProjectMenuAction::NewSession => {
                self.open_project_new_session(server_key, &project.worktree, cx);
            }
            ProjectMenuAction::Rename => {
                self.rename_draft = Some(ProjectRenameDraft::new(server_key, project));
                cx.notify();
            }
            ProjectMenuAction::Delete => self.request_delete_project(project, cx),
            _ => cx.notify(),
        }
    }

    fn render_sidebar(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut sidebar = div()
            .id("home-projects-scroll")
            .w(theme.layout.sidebar_width)
            .h_full()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap(px(2.))
            .p(px(8.))
            .overflow_y_scroll()
            .bg(theme.colors.sidebar_bg)
            .border_r(px(1.))
            .border_color(theme.colors.hairline);

        let on_add_project = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.add_project_requested = true;
            cx.notify();
        });

        sidebar = sidebar.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .px(px(8.))
                .py(px(6.))
                .child(
                    div()
                        .text_size(px(13.))
                        .line_height(px(20.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(theme.colors.text_secondary)
                        .child("项目"),
                )
                .child(
                    div()
                        .id("home-add-project")
                        .h(px(26.))
                        .px(px(8.))
                        .flex()
                        .items_center()
                        .rounded(px(8.))
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.colors.text_secondary)
                        .cursor_pointer()
                        .hover(|style| style.bg(theme.colors.hover_bg))
                        .on_click(on_add_project)
                        .child("添加项目"),
                ),
        );

        let groups = project_groups(&self.servers, &self.projects);
        for group in groups {
            let collapsed = self.projects_state.is_collapsed(&group.server.key);
            let arrow = if collapsed { "▸" } else { "▾" };
            let server_name = if self.servers.len() > 1 {
                format!("{} {}", arrow, group.server.name)
            } else {
                format!("{arrow} 本机项目")
            };
            let server_key = group.server.key.clone();
            let on_toggle = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.toggle_collapsed(&server_key);
                cx.notify();
            });
            sidebar = sidebar.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(1.))
                    .child(
                        div()
                            .id(format!("home-server-{}", group.server.key))
                            .h(theme.layout.sidebar_row_height)
                            .px(px(8.))
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .rounded(px(6.))
                            .text_size(px(12.))
                            .line_height(px(18.))
                            .text_color(theme.colors.text_muted)
                            .cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_toggle)
                            .child(server_name)
                            .when(group.server.sign_in_required, |el| {
                                el.child(
                                    div()
                                        .text_color(theme.colors.accent)
                                        .child("需要登录"),
                                )
                            })
                            .when(group.server.connecting, |el| {
                                el.child(
                                    div()
                                        .text_color(theme.colors.accent)
                                        .child("连接中"),
                                )
                            }),
                    ),
            );

            if collapsed {
                continue;
            }

            if group.projects.is_empty() {
                sidebar = sidebar.child(
                    div()
                        .px(px(12.))
                        .py(px(4.))
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.colors.text_muted)
                        .child("暂无项目"),
                );
                continue;
            }

            for project in &group.projects {
                let selected = self.selection.server.as_deref() == Some(group.server.key.as_str())
                    && self
                        .selection
                        .directory
                        .as_deref()
                        .is_some_and(|directory| path_key(directory) == path_key(&project.worktree));
                let server_key = group.server.key.clone();
                let project_choice = project.clone();
                let on_select = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.select_project(&server_key, &project_choice, cx);
                });
                let menu_key = project_key(&group.server.key, &project.worktree);
                let menu_open = self.projects_state.is_menu_open(&menu_key);
                let menu_server = group.server.key.clone();
                let menu_project = project.clone();
                let on_menu = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.projects_state.toggle_menu(&project_key(&menu_server, &menu_project.worktree));
                    cx.notify();
                });
                let label = project.display_name().to_string();

                sidebar = sidebar.child(
                    div()
                        .relative()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .child(
                            div()
                                .id(format!("home-project-{}", menu_key))
                                .flex_1()
                                .min_w(px(0.))
                                .h(theme.layout.sidebar_row_height)
                                .px(px(8.))
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .rounded(px(6.))
                                .text_size(px(13.))
                                .line_height(px(20.))
                                .text_color(if selected {
                                    theme.colors.text_base
                                } else {
                                    theme.colors.text_main
                                })
                                .when(selected, |el| el.bg(theme.colors.active_bg))
                                .when(!selected, |el| {
                                    el.hover(|style| style.bg(theme.colors.hover_bg))
                                })
                                .cursor_pointer()
                                .on_click(on_select)
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w(px(0.))
                                        .overflow_hidden()
                                        .whitespace_nowrap()
                                        .text_ellipsis()
                                        .child(label),
                                )
                                .when(project.unread, |el| {
                                    el.child(
                                        div()
                                            .size(px(6.))
                                            .rounded(px(999.))
                                            .bg(theme.colors.accent),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .id(format!("home-project-menu-trigger-{}", menu_key))
                                .size(px(24.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .rounded(px(6.))
                                .text_size(px(13.))
                                .text_color(theme.colors.text_muted)
                                .cursor_pointer()
                                .hover(|style| style.bg(theme.colors.hover_bg))
                                .on_click(on_menu)
                                .child("⋯"),
                        )
                        .when(menu_open, |el| {
                            let items = project_menu_items(&ProjectMenuContext {
                                unread: project.unread,
                                can_import_session: false,
                                can_reveal: true,
                                is_global: project.is_global,
                            });
                            let menu_rows: Vec<AnyElement> = items
                                .into_iter()
                                .map(|item| {
                                    let server = group.server.key.clone();
                                    let project = project.clone();
                                    let action = item.action;
                                    let on_item = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                                        this.on_project_menu_action(&server, &project, action, cx);
                                    });
                                    let row = ui::widgets::list_row(theme, item.label, false)
                                        .id(format!("home-project-menu-item-{}", item.id))
                                        .when(item.disabled, |row| row.opacity(0.45))
                                        .when(!item.disabled, |row| row.on_click(on_item));
                                    div()
                                        .flex()
                                        .flex_col()
                                        .gap(px(4.))
                                        .child(
                                            div()
                                                .w_full()
                                                .h(px(1.))
                                                .bg(theme.colors.menu_separator),
                                        )
                                        .child(row)
                                        .into_any_element()
                                })
                                .collect();
                            el.child(
                                div()
                                    .id("home-project-menu")
                                    .absolute()
                                    .top(px(28.))
                                    .left(px(0.))
                                    .child(
                                        ui::widgets::popover(theme)
                                            .w(px(200.))
                                            .p(px(4.))
                                            .children(menu_rows),
                                    ),
                            )
                        }),
                );
            }
        }

        // 本机草稿入口。
        let latest = latest_local_draft(&self.drafts).cloned();
        let draft_label = latest
            .as_ref()
            .map(local_draft_title)
            .unwrap_or_else(|| "新会话".to_string());
        let on_draft = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.open_local_draft(cx);
        });
        sidebar = sidebar.child(
            div()
                .mt(px(8.))
                .pt(px(8.))
                .border_t(px(1.))
                .border_color(theme.colors.hairline)
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .px(px(8.))
                        .py(px(4.))
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.colors.text_muted)
                        .child("未提交草稿"),
                )
                .child(
                    div()
                        .id("home-local-draft")
                        .h(theme.layout.sidebar_row_height)
                        .px(px(8.))
                        .flex()
                        .items_center()
                        .rounded(px(6.))
                        .text_size(px(13.))
                        .line_height(px(20.))
                        .text_color(theme.colors.text_main)
                        .cursor_pointer()
                        .hover(|style| style.bg(theme.colors.hover_bg))
                        .on_click(on_draft)
                        .child(
                            div()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .child(draft_label),
                        ),
                ),
        );

        sidebar
    }

    fn render_session_row(
        &self,
        theme: &Theme,
        record: &HomeSessionRecord,
        show_project_name: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let title = super::model::session_label(record.session.title.as_deref());
        let location = home_session_location(&record.session.directory, None);
        let session_id = record.session.id.clone();
        let record_choice = record.clone();
        let on_open = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.open_session(&record_choice, false, cx);
        });
        let pin_id = session_id.clone();
        let on_pin = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.toggle_pin(&pin_id, cx);
        });
        let menu_key = format!("session:{session_id}");
        let menu_open = self.projects_state.is_menu_open(&menu_key);
        let menu_toggle_key = menu_key.clone();
        let on_menu = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.projects_state.toggle_menu(&menu_toggle_key);
            cx.notify();
        });
        let rename_id = session_id.clone();
        let on_rename = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.begin_session_rename(&rename_id, cx);
        });
        let pinned = self.pinned.is_pinned(&session_id);
        let open_tab = matches!(
            self.navigation.read(cx).route(),
            Route::Session { session_id: active, .. } if active == &session_id
        );

        let mut subtitle = location.worktree;
        if let Some(branch) = location.branch {
            subtitle = format!("{subtitle} · {branch}");
        }

        let row = div()
            .id(format!("home-session-{}", session_id))
            .h(px(44.))
            .px(px(10.))
            .flex()
            .flex_col()
            .justify_center()
            .gap(px(1.))
            .rounded(px(8.))
            .cursor_pointer()
            .when(open_tab, |el| el.bg(theme.colors.raised_bg))
            .when(!open_tab, |el| {
                el.hover(|style| style.bg(theme.colors.hover_bg))
            })
            .on_click(on_open)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .text_size(px(13.))
                            .line_height(px(20.))
                            .text_color(theme.colors.text_base)
                            .child(title),
                    )
                    .when(pinned, |el| {
                        el.child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child("置顶"),
                        )
                    }),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(theme.colors.text_muted)
                    .when(show_project_name, |el| {
                        el.child(
                            div()
                                .max_w(px(140.))
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .child(record.project_name.clone()),
                        )
                    })
                    .child(
                        div()
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(subtitle),
                    ),
            );

        let actions = div()
            .id(format!("home-session-menu-trigger-{}", session_id))
            .size(px(24.))
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(6.))
            .text_size(px(13.))
            .text_color(theme.colors.text_muted)
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.hover_bg))
            .on_click(on_menu)
            .child("⋯");

        let mut container = div()
            .relative()
            .flex()
            .items_center()
            .gap(px(4.))
            .child(div().flex_1().min_w(px(0.)).child(row))
            .child(actions);

        if menu_open {
            let pin_row = ui::widgets::list_row(
                theme,
                if pinned { "取消置顶" } else { "置顶" },
                false,
            )
            .id(format!("home-session-action-pin-{}", session_id))
            .on_click(on_pin);
            let archive_choice = record.clone();
            let archive_row = ui::widgets::list_row(theme, "归档", false)
                .id(format!("home-session-action-archive-{}", session_id))
                .on_click(cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.archive_session(&archive_choice, cx);
                }));
            let rename_row = ui::widgets::list_row(theme, "重命名", false)
                .id(format!("home-session-action-rename-{}", session_id))
                .on_click(on_rename);
            container = container.child(
                div()
                    .id("home-session-menu")
                    .absolute()
                    .top(px(28.))
                    .left(px(0.))
                    .child(
                        ui::widgets::popover(theme)
                            .w(px(180.))
                            .p(px(4.))
                            .child(pin_row)
                            .child(archive_row)
                            .child(rename_row),
                    ),
            );
        }

        container
    }

    fn render_search_results(&self, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let results = self.current_search_results();
        if results.is_empty() {
            return vec![div()
                .p(px(16.))
                .text_size(px(13.))
                .line_height(px(20.))
                .text_color(theme.colors.text_muted)
                .child(format!("未找到与 {} 相关的会话", self.search_query.trim()))
                .into_any_element()];
        }
        let active = self.search_active_key();
        results
            .iter()
            .map(|record| {
                let key = home_session_search_key(record);
                let record_choice = record.clone();
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.open_session(&record_choice, false, cx);
                    this.close_search(cx);
                });
                let label = format!(
                    "{}  ·  {}",
                    super::model::session_label(record.session.title.as_deref()),
                    record.project_name
                );
                ui::widgets::list_row(theme, label, active.as_deref() == Some(key.as_str()))
                    .id(format!("home-search-{}", key))
                    .on_click(on_click)
                    .into_any_element()
            })
            .collect()
    }

    fn render_sessions(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut body = div()
            .id("home-sessions-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap(px(4.))
            .px(px(20.))
            .py(px(12.));

        if self.search_query.trim().is_empty() {
            match &self.sessions.state {
                HomeSessionsState::Loading => {
                    body = body.child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .py(px(24.))
                            .child(ui::widgets::spinner(theme))
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_muted)
                                    .child("正在加载会话…"),
                            ),
                    );
                    return body;
                }
                HomeSessionsState::Error { message, .. } => {
                    let on_retry = cx.listener(|this, _: &ClickEvent, _window, cx| {
                        this.retry(cx);
                    });
                    body = body.child(
                        div()
                            .flex()
                            .flex_col()
                            .items_center()
                            .gap(px(8.))
                            .py(px(24.))
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.danger)
                                    .child(message.clone()),
                            )
                            .child(
                                div()
                                    .id("home-sessions-retry")
                                    .h(px(28.))
                                    .px(px(12.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .border(px(1.))
                                    .border_color(theme.colors.hairline)
                                    .bg(theme.colors.raised_bg)
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_base)
                                    .cursor_pointer()
                                    .hover(|style| style.bg(theme.colors.hover_bg))
                                    .on_click(on_retry)
                                    .child("重试"),
                            ),
                    );
                    return body;
                }
                HomeSessionsState::Empty => {
                    let on_new = cx.listener(|this, _: &ClickEvent, _window, cx| {
                        this.open_new_session(cx);
                    });
                    body = body.child(
                        div()
                            .flex()
                            .flex_col()
                            .items_center()
                            .gap(px(8.))
                            .py(px(48.))
                            .child(
                                div()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(theme.colors.text_base)
                                    .child("这里还没有内容"),
                            )
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_muted)
                                    .child("创建一个会话以开始。"),
                            )
                            .child(
                                div()
                                    .id("home-empty-new-session")
                                    .h(px(28.))
                                    .px(px(12.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .bg(theme.colors.send_bg)
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_base)
                                    .cursor_pointer()
                                    .hover(|style| style.bg(theme.colors.active_bg))
                                    .on_click(on_new)
                                    .child("新会话"),
                            ),
                    );
                    return body;
                }
                HomeSessionsState::Ready { .. } => {}
            }
        }

        let groups = if self.search_query.trim().is_empty() {
            self.visible_groups()
        } else {
            Vec::new()
        };
        let show_project_name = self.selection.directory.is_none();

        if !self.search_query.trim().is_empty() {
            body = body.children(self.render_search_results(theme, cx));
            return body;
        }

        for group in groups {
            body = body.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px(px(4.))
                    .py(px(4.))
                    .child(
                        div()
                            .text_size(px(12.))
                            .line_height(px(18.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(theme.colors.text_muted)
                            .child(group.title),
                    )
                    .child(
                        div()
                            .text_size(px(11.))
                            .line_height(px(16.))
                            .text_color(theme.colors.text_muted)
                            .child(group.sessions.len().to_string()),
                    ),
            );
            for record in &group.sessions {
                if self.session_rename.as_ref().is_some_and(|(id, _)| id == &record.session.id) {
                    let draft = self
                        .session_rename
                        .as_ref()
                        .map(|(_, draft)| draft.clone())
                        .unwrap_or_default();
                    let on_save = cx.listener(|this, _: &ClickEvent, _window, cx| {
                        this.commit_session_rename(cx);
                    });
                    let on_cancel = cx.listener(|this, _: &ClickEvent, _window, cx| {
                        this.cancel_session_rename(cx);
                    });
                    body = body.child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .p(px(6.))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w(px(0.))
                                    .h(px(30.))
                                    .px(px(8.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .bg(theme.colors.main_bg)
                                    .border(px(1.))
                                    .border_color(theme.colors.hairline)
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_base)
                                    .child(draft),
                            )
                            .child(
                                div()
                                    .id(format!("home-session-rename-save-{}", record.session.id))
                                    .h(px(28.))
                                    .px(px(10.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .bg(theme.colors.send_bg)
                                    .text_size(px(12.))
                                    .line_height(px(18.))
                                    .cursor_pointer()
                                    .on_click(on_save)
                                    .child("保存"),
                            )
                            .child(
                                div()
                                    .id(format!("home-session-rename-cancel-{}", record.session.id))
                                    .h(px(28.))
                                    .px(px(10.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .text_size(px(12.))
                                    .line_height(px(18.))
                                    .text_color(theme.colors.text_secondary)
                                    .cursor_pointer()
                                    .hover(|style| style.bg(theme.colors.hover_bg))
                                    .on_click(on_cancel)
                                    .child("取消"),
                            ),
                    );
                } else {
                    body = body.child(self.render_session_row(
                        theme,
                        record,
                        show_project_name,
                        cx,
                    ));
                }
            }
        }

        body
    }
}

fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let placeholder = self.search_placeholder();
        let search_value = self.search_query.clone();
        let search_open = self.is_search_open();
        let on_search_focus = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.focus_search(cx);
        });
        let on_new_session = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.open_new_session(cx);
        });

        let mut header = div()
            .h(px(52.))
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_between()
            .gap(px(12.))
            .px(px(20.))
            .border_b(px(1.))
            .border_color(theme.colors.hairline)
            .child(
                div()
                    .id("home-search")
                    .flex_1()
                    .max_w(px(320.))
                    .child(
                        ui::widgets::search_input(&theme, &search_value, &placeholder)
                            .id("home-search-input")
                            .cursor_pointer()
                            .on_click(on_search_focus),
                    ),
            )
            .child(
                div()
                    .id("home-new-session")
                    .h(px(30.))
                    .px(px(14.))
                    .flex()
                    .items_center()
                    .rounded(px(999.))
                    .bg(theme.colors.send_bg)
                    .text_size(px(13.))
                    .line_height(px(20.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(theme.colors.text_base)
                    .cursor_pointer()
                    .hover(|style| style.bg(theme.colors.active_bg))
                    .on_click(on_new_session)
                    .child("新会话"),
            );

        if search_open {
            let active_key = self.search_active_key();
            let hint = if active_key.is_some() {
                "Enter 打开 · Esc 关闭"
            } else {
                "Esc 关闭"
            };
            header = header.child(
                div()
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(theme.colors.text_muted)
                    .child(hint),
            );
        }

        let mut right = div()
            .flex_1()
            .min_w(px(0.))
            .h_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .child(header)
            .child(self.render_sessions(&theme, cx));

        if let Some(draft) = &self.rename_draft {
            let label = project_delete_dialog_label(self, draft);
            let save_label = label.clone();
            let on_save = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.commit_project_rename(&save_label, cx);
            });
            let on_cancel = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.cancel_project_rename(cx);
            });
            right = right.child(
                div()
                    .absolute()
                    .bottom(px(16.))
                    .right(px(16.))
                    .child(
                        ui::widgets::popover(&theme)
                            .w(px(280.))
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .child("重命名项目"),
                            )
                            .child(
                                div()
                                    .h(px(30.))
                                    .px(px(8.))
                                    .flex()
                                    .items_center()
                                    .rounded(px(8.))
                                    .bg(theme.colors.main_bg)
                                    .border(px(1.))
                                    .border_color(theme.colors.hairline)
                                    .text_size(px(13.))
                                    .child(label.clone()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_end()
                                    .gap(px(6.))
                                    .child(
                                        div()
                                            .id("home-project-rename-cancel")
                                            .h(px(26.))
                                            .px(px(10.))
                                            .flex()
                                            .items_center()
                                            .rounded(px(8.))
                                            .text_size(px(12.))
                                            .line_height(px(18.))
                                            .cursor_pointer()
                                            .hover(|style| style.bg(theme.colors.hover_bg))
                                            .on_click(on_cancel)
                                            .child("取消"),
                                    )
                                    .child(
                                        div()
                                            .id("home-project-rename-save")
                                            .h(px(26.))
                                            .px(px(10.))
                                            .flex()
                                            .items_center()
                                            .rounded(px(8.))
                                            .bg(theme.colors.send_bg)
                                            .text_size(px(12.))
                                            .line_height(px(18.))
                                            .cursor_pointer()
                                            .on_click(on_save)
                                            .child("保存"),
                                    ),
                            ),
                    ),
            );
        }

        if let Some(confirm) = &self.delete_confirm {
            let dialog: &ProjectDeleteDialog = &confirm.dialog;
            let on_cancel = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.cancel_delete_project(cx);
            });
            let on_confirm = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.project_delete_request = this.delete_confirm.take();
                cx.notify();
            });
            right = right.child(
                div()
                    .absolute()
                    .bottom(px(16.))
                    .right(px(16.))
                    .child(
                        ui::widgets::dialog(&theme)
                            .w(px(360.))
                            .p(px(16.))
                            .gap(px(10.))
                            .child(
                                div()
                                    .text_size(px(15.))
                                    .line_height(px(22.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(dialog.title),
                            )
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .line_height(px(20.))
                                    .text_color(theme.colors.text_secondary)
                                    .child(dialog.description.clone()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_end()
                                    .gap(px(8.))
                                    .child(
                                        div()
                                            .id("home-project-delete-cancel")
                                            .h(px(28.))
                                            .px(px(12.))
                                            .flex()
                                            .items_center()
                                            .rounded(px(8.))
                                            .text_size(px(12.))
                                            .line_height(px(18.))
                                            .cursor_pointer()
                                            .hover(|style| style.bg(theme.colors.hover_bg))
                                            .on_click(on_cancel)
                                            .child(dialog.cancel_label),
                                    )
                                    .child(
                                        div()
                                            .id("home-project-delete-confirm")
                                            .h(px(28.))
                                            .px(px(12.))
                                            .flex()
                                            .items_center()
                                            .rounded(px(8.))
                                            .bg(theme.colors.danger)
                                            .text_color(theme.colors.contrast_fg)
                                            .text_size(px(12.))
                                            .line_height(px(18.))
                                            .cursor_pointer()
                                            .on_click(on_confirm)
                                            .child(dialog.confirm_label),
                                    ),
                            ),
                    ),
            );
        }

        let sidebar = self.render_sidebar(&theme, cx);

        div()
            .relative()
            .size_full()
            .flex()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(sidebar)
            .child(right)
    }
}

fn project_delete_dialog_label(_screen: &Screen, draft: &ProjectRenameDraft) -> String {
    draft.label.clone()
}

/// 侧栏项目行使用的外部驱动标记：需要选择目录时读取该字段。
pub fn sidebar_has_projects(projects: &[LocalProject]) -> bool {
    projects.iter().any(|project| !get_filename(&project.worktree).is_empty())
}

/// 保留给外部导航辅助：当前是否处于首页路由。
pub fn is_home_route(route: &Route) -> bool {
    matches!(route, Route::Home)
}

/// 过滤无效的搜索 ID 查询，保证只对形如 `ses_...` 的值发起精确查询。
pub fn should_lookup_session_id(query: &str) -> bool {
    looks_like_session_id(query.trim())
}

/// 导出给屏幕外部读取索引分页常量（对应 `HOME_V2_SESSION_PAGE_LIMIT`）。
pub fn fetched_page_limit() -> usize {
    super::sessions::HOME_V2_SESSION_PAGE_LIMIT
}

/// 解析远端分页并在客户端先过滤不可见项。
pub fn accept_fetched_page(page: Vec<HomeSession>) -> Vec<HomeSession> {
    parse_home_session_index(&page)
}

/// 首页静默错误态文案（当前无需展示额外文案时返回 `None`）。
pub fn home_error_banner(message: Option<&str>) -> Option<String> {
    message.map(str::to_string)
}
