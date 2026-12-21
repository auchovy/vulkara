//! 新建会话屏幕（对应 Electron `packages/app/src/new-session/{screen,view}.tsx`）。
//!
//! 屏幕持有选择模型与启动状态机：界面只读模型派生的结果，点击与提交转成
//! 状态变更；需要 I/O 的副作用排入队列，由外部驱动层消费。

use gpui::{
    ClickEvent, Context, Entity, FontWeight, Render, Subscription, Window, div, prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

use super::machine::{
    NewSessionStartEffect, NewSessionStartEvent, NewSessionStartState,
    create_new_session_start_state, transition_new_session_start, view_new_session_start,
};
use super::model::{
    AgentOption, ModelOption, NewSessionModel, PickerPane, PREPARING_DESCRIPTION, PREPARING_MCP,
    PromptProject, PromptServer, ProjectWorktree, StartValidationError, WELCOME_SUBTITLE,
    start_status_label,
};
use super::selectors;

/// 新建会话屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    navigation: Entity<Navigation>,
    _navigation_sub: Subscription,
    pub model: NewSessionModel,
    pub start: NewSessionStartState,
    /// 当前草稿对应的会话 ID；由路由或驱动层在提交前填入。
    pub session_id: String,
    /// 最近一次校验或启动失败给用户看的提示。
    pub validation_error: Option<String>,
    /// 「添加项目」点击标记，主 agent 取走后打开目录选择器。
    pub add_project_requested: bool,
    effects: Vec<NewSessionStartEffect>,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            navigation,
            _navigation_sub: subscription,
            model: NewSessionModel::default(),
            start: create_new_session_start_state(),
            session_id: String::new(),
            validation_error: None,
            add_project_requested: false,
            effects: Vec::new(),
        }
    }

    pub fn set_servers(&mut self, servers: Vec<PromptServer>, cx: &mut Context<Self>) {
        self.model.servers = servers;
        cx.notify();
    }

    pub fn set_projects(&mut self, projects: Vec<PromptProject>, cx: &mut Context<Self>) {
        self.model.projects = projects;
        cx.notify();
    }

    pub fn set_models(&mut self, models: Vec<ModelOption>, cx: &mut Context<Self>) {
        self.model.models = models;
        cx.notify();
    }

    pub fn set_agents(&mut self, agents: Vec<AgentOption>, cx: &mut Context<Self>) {
        self.model.agents = agents;
        cx.notify();
    }

    pub fn set_worktrees(
        &mut self,
        project_id: impl Into<String>,
        items: Vec<ProjectWorktree>,
        cx: &mut Context<Self>,
    ) {
        self.model.worktree_listing = Some(super::model::WorktreeListing {
            project_id: project_id.into(),
            items,
        });
        cx.notify();
    }

    /// 当前检出目录与其分支变化时更新。
    pub fn set_current_checkout(
        &mut self,
        directory: impl Into<String>,
        branch: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.model.directory = directory.into();
        self.model.current_branch = branch;
        cx.notify();
    }

    pub fn set_picker_query(&mut self, query: impl Into<String>, cx: &mut Context<Self>) {
        self.model.picker_query = query.into();
        cx.notify();
    }

    pub fn select_branch(&mut self, branch: Option<String>, cx: &mut Context<Self>) {
        self.model.select_branch(branch);
        cx.notify();
    }

    pub fn cycle_workspace(&mut self, cx: &mut Context<Self>) {
        self.model.cycle_workspace();
        cx.notify();
    }

    /// 校验并启动一次新建会话；返回启动阶段声明的副作用。
    pub fn begin_start(
        &mut self,
        session_id: impl Into<String>,
        cx: &mut Context<Self>,
    ) -> Result<(), StartValidationError> {
        let session_id = session_id.into();
        let request = match self.model.validate_start(&session_id) {
            Ok(request) => request,
            Err(error) => {
                self.validation_error = Some(error.message());
                cx.notify();
                return Err(error);
            }
        };

        let current = std::mem::replace(&mut self.start, NewSessionStartState::Disposed);
        let transition = transition_new_session_start(
            current,
            NewSessionStartEvent::Start {
                session_id: session_id.clone(),
                workspace: request.workspace,
                mcp: request.mcp,
                toggling: false,
            },
        );
        self.start = transition.state;
        self.effects.extend(transition.effects);
        self.session_id = session_id;
        self.validation_error = None;
        cx.notify();
        Ok(())
    }

    /// 提交按钮入口：使用路由带来的草稿会话 ID，缺省时生成占位 ID 交给驱动层回填。
    pub fn submit(&mut self, cx: &mut Context<Self>) {
        let session_id = if self.session_id.is_empty() {
            format!("ses_draft_{}", self.start_attempt() + 1)
        } else {
            self.session_id.clone()
        };
        let _ = self.begin_start(session_id, cx);
    }

    fn start_attempt(&self) -> u64 {
        match &self.start {
            NewSessionStartState::Idle { attempt }
            | NewSessionStartState::Worktree { attempt, .. }
            | NewSessionStartState::Mcp { attempt, .. }
            | NewSessionStartState::Session { attempt, .. }
            | NewSessionStartState::Started { attempt } => *attempt,
            NewSessionStartState::Disposed => 0,
        }
    }

    /// 驱动层回填启动事件；结果同样通过副作用队列返回。
    pub fn dispatch_start(
        &mut self,
        event: NewSessionStartEvent,
        cx: &mut Context<Self>,
    ) -> Vec<NewSessionStartEffect> {
        let current = std::mem::replace(&mut self.start, NewSessionStartState::Disposed);
        let transition = transition_new_session_start(current, event);
        self.start = transition.state;
        for effect in &transition.effects {
            if let NewSessionStartEffect::Toast { message, .. } = effect {
                self.validation_error = Some(message.clone());
            }
        }
        self.effects.extend(transition.effects.clone());
        cx.notify();
        transition.effects
    }

    /// 取走尚未被驱动层消费的副作用。
    pub fn take_effects(&mut self) -> Vec<NewSessionStartEffect> {
        std::mem::take(&mut self.effects)
    }

    pub fn take_add_project_requested(&mut self) -> bool {
        std::mem::take(&mut self.add_project_requested)
    }

    /// 关闭新建会话：中止进行中的尝试并回到首页。
    pub fn cancel(&mut self, cx: &mut Context<Self>) {
        self.dispatch_start(NewSessionStartEvent::Dispose, cx);
        if *self.navigation.read(cx).route() != Route::Home {
            self.navigation
                .update(cx, |navigation, cx| navigation.navigate(Route::Home, cx));
        }
        cx.notify();
    }

    pub(crate) fn toggle_project_picker(&mut self) {
        self.model.picker = match self.model.picker {
            Some(PickerPane::Projects) => None,
            _ => Some(PickerPane::Projects),
        };
        self.model.picker_query.clear();
    }

    pub(crate) fn toggle_workspace_picker(&mut self) {
        let near = matches!(self.model.picker, Some(PickerPane::Worktrees { .. }));
        self.model.picker = if near {
            None
        } else {
            Some(PickerPane::Worktrees {
                project_id: self.model.current_project().and_then(|item| item.id.clone()),
            })
        };
        self.model.picker_query.clear();
    }

    fn open_server_picker(&mut self) {
        self.model.picker = match self.model.picker {
            Some(PickerPane::Servers) => None,
            _ => Some(PickerPane::Servers),
        };
        self.model.picker_query.clear();
    }

    fn close_picker(&mut self) {
        self.model.picker = None;
        self.model.picker_query.clear();
    }

    pub(crate) fn choose_project(&mut self, project: PromptProject, cx: &mut Context<Self>) {
        self.model.select_project(&project);
        self.close_picker();
        cx.notify();
    }

    pub(crate) fn choose_workspace(&mut self, value: String, cx: &mut Context<Self>) {
        self.model.select_workspace(value);
        self.close_picker();
        cx.notify();
    }

    pub(crate) fn choose_server(&mut self, server_key: String, cx: &mut Context<Self>) {
        self.model.server_key = Some(server_key);
        self.model.project_id = None;
        self.close_picker();
        cx.notify();
    }

    pub(crate) fn request_add_project(&mut self, cx: &mut Context<Self>) {
        self.add_project_requested = true;
        self.close_picker();
        cx.notify();
    }

    pub(crate) fn toggle_model_picker(&mut self) {
        self.model.model_picker_open = !self.model.model_picker_open;
        self.model.agent_picker_open = false;
        if self.model.model_picker_open {
            self.model.picker_query.clear();
        }
    }

    pub(crate) fn toggle_agent_picker(&mut self) {
        self.model.agent_picker_open = !self.model.agent_picker_open;
        self.model.model_picker_open = false;
    }

    pub(crate) fn choose_model(&mut self, id: String, cx: &mut Context<Self>) {
        self.model.selected_model = Some(id);
        self.model.model_picker_open = false;
        cx.notify();
    }

    pub(crate) fn choose_agent(&mut self, id: String, cx: &mut Context<Self>) {
        self.model.selected_agent = Some(id);
        self.model.agent_picker_open = false;
        cx.notify();
    }
}

fn is_start_active(state: &NewSessionStartState) -> bool {
    matches!(
        state,
        NewSessionStartState::Worktree { .. }
            | NewSessionStartState::Mcp { .. }
            | NewSessionStartState::Session { .. }
    )
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let view = view_new_session_start(&self.start);
        let busy = is_start_active(&self.start);

        let mut context_row = div()
            .relative()
            .flex()
            .items_center()
            .gap(px(12.))
            .min_h(px(30.))
            .child(selectors::project_trigger(&theme, &self.model, cx));

        if self.model.servers.len() > 1 {
            let on_servers = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.open_server_picker();
                cx.notify();
            });
            context_row = context_row.child(
                div()
                    .id("new-session-server-trigger")
                    .h(px(30.))
                    .px(px(10.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .rounded(px(999.))
                    .text_size(px(13.))
                    .line_height(px(20.))
                    .text_color(theme.colors.text_secondary)
                    .cursor_pointer()
                    .hover(|style| style.bg(theme.colors.hover_bg))
                    .on_click(on_servers)
                    .child("服务器"),
            );
        }

        if let Some(trigger) = selectors::workspace_trigger(&theme, &self.model, cx) {
            context_row = context_row.child(trigger);
        }
        if let Some(branch) = self.model.branch() {
            context_row = context_row.child(
                div()
                    .text_size(px(13.))
                    .line_height(px(20.))
                    .text_color(theme.colors.text_muted)
                    .child(format!("分支 {branch}")),
            );
        }
        if self.model.picker.is_some() {
            let card = selectors::location_card(&theme, &self.model, cx);
            context_row = context_row.child(
                div()
                    .id("new-session-location-anchor")
                    .absolute()
                    .top(px(36.))
                    .left(px(0.))
                    .child(card),
            );
        }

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
                    .child("Vulkara"),
            )
            .child(
                div()
                    .text_size(px(14.))
                    .line_height(px(22.))
                    .text_color(theme.colors.text_muted)
                    .child(WELCOME_SUBTITLE),
            );

        let busy_body = div()
            .flex()
            .items_center()
            .gap(px(10.))
            .py(px(8.))
            .child(ui::widgets::spinner(&theme))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(
                        div()
                            .text_size(px(14.))
                            .line_height(px(20.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(theme.colors.text_base)
                            .child(start_status_label(view.status)),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .line_height(px(20.))
                            .text_color(theme.colors.text_muted)
                            .child(if view.preparing_mcp {
                                PREPARING_MCP
                            } else {
                                PREPARING_DESCRIPTION
                            }),
                    ),
            );

        let (prompt_text, prompt_color) = if self.model.prompt.is_empty() {
            (
                "描述你想构建的东西…".to_string(),
                theme.colors.text_muted,
            )
        } else {
            (self.model.prompt.clone(), theme.colors.text_base)
        };

        let input_area = div()
            .w_full()
            .min_h(px(48.))
            .flex()
            .flex_col()
            .justify_start()
            .text_size(px(14.))
            .line_height(px(21.))
            .text_color(prompt_color)
            .child(prompt_text);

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
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.active_bg))
            .on_click(cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.submit(cx);
            }))
            .child("发送");

        let tray = div()
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .child(selectors::model_selector(&theme, &self.model, cx))
                    .child(selectors::agent_selector(&theme, &self.model, cx)),
            )
            .child(send_button);

        let composer = div()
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
            .when(busy, |el| el.child(busy_body))
            .when(!busy, |el| el.child(input_area).child(tray))
            .when_some(self.validation_error.as_ref(), |el, message| {
                el.child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.colors.danger)
                        .child(message.clone()),
                )
            });

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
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
                            .child(header)
                            .child(
                                div()
                                    .w_full()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.))
                                    .mb(px(8.))
                                    .child(context_row),
                            ),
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
                            .child(composer),
                    ),
            )
            .child(div().flex_1().min_h(px(0.)))
    }
}
