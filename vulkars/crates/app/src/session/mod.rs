//! 会话屏幕：Vulkara 客户端的会话对话页。
//!
//! 本模块是 `packages/app/src/session/**` 的 Rust/GPUI 对应实现，对外只暴露
//! [`Screen`] 与各子模块的公开模型，接线方（`root.rs`）只需构造 [`Screen`] 并
//! 把内核事件通过 [`Screen::push_event`] 送入即可。
//!
//! 子模块职责：
//! - [`model`]：会话状态、时间线模型与 [`protocol::event::Event`] 的应用；
//! - [`timeline`]：气泡、工具卡片、工作步骤、流式光标与滚动跟随 UI；
//! - [`header`]：会话头（标题、状态、用量、常用操作）；
//! - [`requests`]：权限、问题、网页搜索与 MCP 征询的停靠和自动审批状态机；
//! - [`commands`]：命令列表、斜杠别名与可用性规则；
//! - [`answer`]：旧版演示渲染，保留给尚未切换的 `root.rs` 使用。
//!
//! 界面文案与注释使用中文；颜色与尺寸全部来自 [`ui::theme::Theme`]，
//! 基础控件复用 [`ui::widgets`]。

pub mod answer;
pub mod commands;
pub mod header;
pub mod model;
pub mod requests;
pub mod timeline;

use std::collections::HashSet;
use std::rc::Rc;

use gpui::{
    App, ClickEvent, Context, Entity, Render, ScrollHandle, Window, div, prelude::*, px,
};
use protocol::event::Event;
use protocol::id::PermissionId;
use protocol::permission::PermissionReply;
use protocol::session::SessionSnapshot;
use ui::theme::Theme;
use ui::widgets;

use crate::navigation::{Navigation, Route};

use self::commands::{CommandAction, CommandContext, CommandId};
use self::header::HeaderHandlers;
use self::model::SessionModel;
use self::requests::{
    AutoApproveEvent, AutoApproveEffect, DockHandlers, FormReply, PermissionDecision,
    RequestDock,
};
use self::timeline::{FollowEvent, FollowState, TimelineHandlers};

/// 需要交给 runtime、导航或剪贴板层处理的输出。
///
/// 本模块只维护会话状态与界面；所有网络请求（权限答复、表单答复）和
/// 壳层动作都通过 [`Screen::drain_outgoing`] 交给接线方消费。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outgoing {
    /// 权限答复，对应 `permission.reply`。
    Permission(PermissionDecision),
    /// 自动审批的非回复效果：安排或取消重试定时器；回复本身会转为 [`Outgoing::Permission`]。
    AutoApprove {
        request_id: PermissionId,
        effect: AutoApproveEffect,
    },
    /// 问题、网页搜索或 MCP 征询答复，对应 `form.reply` / `websearch.providers`。
    Form(FormReply),
    /// 需要 runtime 执行的会话命令（导出、分叉、回退、重试等）。
    Command(CommandId),
    /// 需要壳层执行的文本复制。
    CopyText(String),
}

/// 会话屏幕实体，挂载在 `root.rs` 的路由分支中。
pub struct Screen {
    navigation: Entity<Navigation>,
    model: SessionModel,
    dock: RequestDock,
    follow: FollowState,
    scroll: ScrollHandle,
    expanded_tools: HashSet<String>,
    pinned: bool,
    auto_approve: bool,
    outgoing: Vec<Outgoing>,
    auto_run: u64,
    last_scroll_top: f32,
    last_max_scroll: f32,
}

impl Screen {
    /// 创建会话屏幕；初始为空会话，后续由 `push_event` 或 `load_snapshot` 填充。
    pub fn new(cx: &mut gpui::Context<Self>, navigation: gpui::Entity<crate::navigation::Navigation>) -> Self {
        let _ = cx;
        Self {
            navigation,
            model: SessionModel::new(),
            dock: RequestDock::new(),
            follow: timeline::create_follow_state(),
            scroll: ScrollHandle::new(),
            expanded_tools: HashSet::new(),
            pinned: false,
            auto_approve: false,
            outgoing: Vec::new(),
            auto_run: 0,
            last_scroll_top: 0.,
            last_max_scroll: 0.,
        }
    }

    /// 当前会话所属的导航实体。
    pub fn navigation(&self) -> &Entity<Navigation> {
        &self.navigation
    }

    /// 只读会话模型。
    pub fn model(&self) -> &SessionModel {
        &self.model
    }

    /// 只读请求停靠模型。
    pub fn dock(&self) -> &RequestDock {
        &self.dock
    }

    /// 可写请求停靠模型；用于外部接入 `form.*`、自动审批事件。
    pub fn dock_mut(&mut self) -> &mut RequestDock {
        &mut self.dock
    }

    /// 应用一条内核事件；同时同步请求停靠、自动审批与滚动跟随。
    pub fn push_event(&mut self, event: &Event) {
        self.model.apply(event);
        match event {
            Event::PermissionRequested { request } => {
                if self
                    .model
                    .pending_permissions()
                    .iter()
                    .any(|item| item.id == request.id)
                {
                    self.dock.on_permission_requested(request.clone());
                    if self.auto_approve {
                        self.auto_run += 1;
                        let run_id = format!("auto-{}", self.auto_run);
                        let effects = self.dock.approve_pending(&run_id);
                        self.push_auto_effects(effects);
                    }
                }
            }
            Event::PermissionResolved { request_id, .. } => {
                for effect in self.dock.on_permission_resolved(request_id) {
                    self.outgoing.push(Outgoing::AutoApprove {
                        request_id: request_id.clone(),
                        effect,
                    });
                }
            }
            _ => {}
        }
        if timeline::is_following(&self.follow) {
            self.scroll.scroll_to_bottom();
        }
    }

    /// 载入会话快照（历史消息与元信息）；会重置本地时间线视图。
    pub fn load_snapshot(&mut self, snapshot: &SessionSnapshot) {
        self.model = SessionModel::from_snapshot(snapshot);
        let auto_approve = self.auto_approve;
        self.dock = RequestDock::new();
        self.dock.set_auto_approve(auto_approve);
        self.expanded_tools.clear();
        self.outgoing.clear();
        self.follow = timeline::create_follow_state();
        self.last_scroll_top = 0.;
        self.last_max_scroll = 0.;
        self.scroll.scroll_to_bottom();
    }

    /// 取走所有待外部处理的输出。
    pub fn drain_outgoing(&mut self) -> Vec<Outgoing> {
        std::mem::take(&mut self.outgoing)
    }

    /// 切换置顶状态。
    pub fn set_pinned(&mut self, pinned: bool) {
        self.pinned = pinned;
    }

    /// 切换自动审批并立即处理当前待审批的权限请求。
    pub fn set_auto_approve(&mut self, enabled: bool) {
        self.auto_approve = enabled;
        let effects = self.dock.set_auto_approve(enabled);
        self.push_auto_effects(effects);
        if enabled {
            self.auto_run += 1;
            let run_id = format!("auto-{}", self.auto_run);
            let effects = self.dock.approve_pending(&run_id);
            self.push_auto_effects(effects);
        }
    }

    /// 由当前模型与界面状态派生命令可用性上下文。
    pub fn command_context(&self) -> CommandContext {
        CommandContext {
            session_id: self.model.session_id().cloned(),
            // 协议 `SessionInfo` 尚未携带 project_id，接入后在此补上。
            project_id: None,
            visible_user_messages: self.model.visible_user_messages().count(),
            revert_message_id: self
                .model
                .revert_message_id
                .as_ref()
                .map(|id| id.as_str().to_owned()),
            blocking_background: self.model.is_busy(),
            auto_approve: self.auto_approve,
            pinned: self.pinned,
        }
    }

    /// 把自动审批事件交给停靠模型，并返回需要外层驱动执行的效果。
    ///
    /// 接线方在 `permission.reply` 成功后送回 [`AutoApproveEvent::ReplySucceeded`]，
    /// 失败送回 [`AutoApproveEvent::ReplyFailed`]，定时器到点送回
    /// [`AutoApproveEvent::RetryDue`]。
    pub fn apply_auto_event(
        &mut self,
        request_id: &PermissionId,
        event: &AutoApproveEvent,
    ) -> Vec<Outgoing> {
        self.dock
            .apply_auto_event(request_id, event)
            .into_iter()
            .map(|effect| self.auto_outgoing(request_id, effect))
            .collect()
    }

    fn push_auto_effects(&mut self, effects: Vec<(PermissionId, AutoApproveEffect)>) {
        for (request_id, effect) in effects {
            let outgoing = self.auto_outgoing(&request_id, effect);
            self.outgoing.push(outgoing);
        }
    }

    fn auto_outgoing(&self, request_id: &PermissionId, effect: AutoApproveEffect) -> Outgoing {
        match effect {
            AutoApproveEffect::Reply { session_id, .. } => {
                Outgoing::Permission(PermissionDecision {
                    session_id,
                    request_id: request_id.clone(),
                    reply: PermissionReply::Once,
                })
            }
            other => Outgoing::AutoApprove {
                request_id: request_id.clone(),
                effect: other,
            },
        }
    }

    fn handle_command(&mut self, id: CommandId, cx: &mut Context<Self>) {
        let context = self.command_context();
        let Some(action) = commands::select(id, &context) else {
            return;
        };
        match action {
            CommandAction::NewSession => {
                self.navigation.update(cx, |navigation, cx| {
                    navigation.navigate(Route::NewSession { draft_id: None }, cx);
                });
            }
            CommandAction::ClearScreen => {
                self.model.clear_screen();
                self.expanded_tools.clear();
                self.follow = timeline::create_follow_state();
                self.scroll.scroll_to_bottom();
            }
            CommandAction::ToggleAutoApprove => {
                let enabled = !self.auto_approve;
                self.set_auto_approve(enabled);
            }
            CommandAction::TogglePin => {
                self.pinned = !self.pinned;
            }
            CommandAction::CopySessionId => {
                if let Some(session_id) = self.model.session_id() {
                    self.outgoing
                        .push(Outgoing::CopyText(session_id.as_str().to_owned()));
                }
            }
            CommandAction::CopyProjectId => {
                self.outgoing.push(Outgoing::Command(id));
            }
            _ => {
                self.outgoing.push(Outgoing::Command(id));
            }
        }
    }

    fn sync_scroll_follow(&mut self) {
        let top = (-f32::from(self.scroll.offset().y)).max(0.);
        let max = f32::from(self.scroll.max_offset().y).max(0.);
        let moved_up = top < self.last_scroll_top - timeline::END_EPSILON;
        let shrank = max < self.last_max_scroll - timeline::END_EPSILON;
        if moved_up && !shrank {
            self.follow = timeline::transition_follow(
                &self.follow,
                &FollowEvent::ScrollIntent {
                    upward: true,
                    overflow: max > timeline::MIN_OVERFLOW,
                },
            );
        }
        if (top - self.last_scroll_top).abs() > f32::EPSILON
            || (max - self.last_max_scroll).abs() > f32::EPSILON
        {
            self.follow = timeline::transition_follow(
                &self.follow,
                &FollowEvent::Scroll {
                    scroll_top: top,
                    previous_top: self.last_scroll_top,
                    max_scroll: max,
                    previous_max_scroll: self.last_max_scroll,
                },
            );
            self.last_scroll_top = top;
            self.last_max_scroll = max;
        }
        if timeline::is_following(&self.follow) {
            self.scroll.scroll_to_bottom();
        }
    }

    fn timeline_handlers(cx: &mut Context<Self>) -> TimelineHandlers {
        let entity = cx.entity();
        TimelineHandlers {
            toggle_tool: Rc::new(
                move |tool_id: String, _event: &ClickEvent, _window: &mut Window, cx: &mut App| {
                    entity.update(cx, |this, cx| {
                        if !this.expanded_tools.remove(tool_id.as_str()) {
                            this.expanded_tools.insert(tool_id);
                        }
                        cx.notify();
                    });
                },
            ),
        }
    }

    fn dock_handlers(cx: &mut Context<Self>) -> DockHandlers {
        let entity = cx.entity();

        let permission_entity = entity.clone();
        let permission = Rc::new(
            move |request_id: PermissionId,
                  reply: PermissionReply,
                  _event: &ClickEvent,
                  _window: &mut Window,
                  cx: &mut App| {
                permission_entity.update(cx, |this, cx| {
                    if let Some(decision) = this.dock.decide_permission(&request_id, reply) {
                        this.outgoing.push(Outgoing::Permission(decision));
                    }
                    cx.notify();
                });
            },
        );

        let option_entity = entity.clone();
        let question_option = Rc::new(
            move |field_index: usize,
                  value: String,
                  _event: &ClickEvent,
                  _window: &mut Window,
                  cx: &mut App| {
                option_entity.update(cx, |this, cx| {
                    if this.dock.select_question_option(field_index, &value) {
                        cx.notify();
                    }
                });
            },
        );

        let tab_entity = entity.clone();
        let question_tab = Rc::new(
            move |delta: i32, _event: &ClickEvent, _window: &mut Window, cx: &mut App| {
                tab_entity.update(cx, |this, cx| {
                    this.dock.shift_question_tab(delta);
                    cx.notify();
                });
            },
        );

        let submit_entity = entity.clone();
        let question_submit = Rc::new(
            move |_event: &ClickEvent, _window: &mut Window, cx: &mut App| {
                submit_entity.update(cx, |this, cx| {
                    if let Some(reply) = this.dock.submit_question() {
                        this.outgoing.push(Outgoing::Form(reply));
                        cx.notify();
                    }
                });
            },
        );

        let select_entity = entity.clone();
        let websearch_select = Rc::new(
            move |value: String, _event: &ClickEvent, _window: &mut Window, cx: &mut App| {
                select_entity.update(cx, |this, cx| {
                    this.dock.select_websearch(value);
                    cx.notify();
                });
            },
        );

        let websearch_entity = entity;
        let websearch_submit = Rc::new(
            move |disable: bool, _event: &ClickEvent, _window: &mut Window, cx: &mut App| {
                websearch_entity.update(cx, |this, cx| {
                    if let Some(reply) = this.dock.submit_websearch(disable) {
                        this.outgoing.push(Outgoing::Form(reply));
                        cx.notify();
                    }
                });
            },
        );

        DockHandlers {
            permission,
            question_option,
            question_tab,
            question_submit,
            websearch_select,
            websearch_submit,
        }
    }

    fn header_handlers(cx: &mut Context<Self>) -> HeaderHandlers {
        let entity = cx.entity();
        HeaderHandlers {
            command: Rc::new(
                move |id: CommandId,
                      _event: &ClickEvent,
                      _window: &mut Window,
                      cx: &mut App| {
                    entity.update(cx, |this, cx| {
                        this.handle_command(id, cx);
                        cx.notify();
                    });
                },
            ),
        }
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        self.sync_scroll_follow();

        let context = self.command_context();
        let header_handlers = Self::header_handlers(cx);
        let dock_handlers = Self::dock_handlers(cx);
        let timeline_handlers = Self::timeline_handlers(cx);

        let timeline_content = timeline::render(
            &theme,
            &self.model,
            &self.expanded_tools,
            &timeline_handlers,
        );

        let scroller = div()
            .id("session-timeline-scroll")
            .flex_1()
            .min_h(px(0.))
            .w_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .child(
                div()
                    .flex()
                    .justify_center()
                    .px(px(24.))
                    .py(px(16.))
                    .w_full()
                    .child(
                        div()
                            .w_full()
                            .max_w(theme.layout.conversation_max_width)
                            .child(timeline_content),
                    ),
            );

        let following = timeline::is_following(&self.follow);
        let jump_button = widgets::button(
            &theme,
            "回到底部",
            widgets::ButtonVariant::Secondary,
            false,
        )
        .id("session-jump-bottom")
        .on_click(cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.follow =
                timeline::transition_follow(&this.follow, &FollowEvent::Follow);
            this.scroll.scroll_to_bottom();
            cx.notify();
        }));

        div()
            .flex()
            .flex_col()
            .w_full()
            .h_full()
            .bg(theme.colors.main_bg)
            .child(header::render(
                &theme,
                &self.model,
                &context,
                &header_handlers,
            ))
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h(px(0.))
                    .w_full()
                    .flex()
                    .flex_col()
                    .child(scroller)
                    .when(!following, |el| {
                        el.child(
                            div()
                                .absolute()
                                .left(px(0.))
                                .right(px(0.))
                                .bottom(px(12.))
                                .flex()
                                .justify_center()
                                .child(jump_button),
                        )
                    }),
            )
            .when_some(
                requests::render(&theme, &self.dock, &dock_handlers),
                |el, dock| el.child(dock),
            )
    }
}
