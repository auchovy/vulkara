//! 会话请求停靠与审批模型（对应 `packages/app/src/session/requests/**`）。
//!
//! 协议层暂时没有 `FormInfo`、`form.*` 事件与 `websearch.providers` 接口，
//! 问题、MCP 征询与网页搜索表单先由本模块的 [`FormInfo`] 承载；runtime 与
//! client 接入后由调用方把真实表单转成这里的模型，再按 [`FormReply`] 回写。

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use gpui::{
    AnyElement, App, ClickEvent, Div, FontWeight, Stateful, Window, div, prelude::*, px, relative,
};
use protocol::id::{PermissionId, SessionId};
use protocol::permission::{PermissionReply, PermissionRequest};
use ui::theme::Theme;

pub const AUTO_APPROVE_RETRY_LIMIT: u32 = 2;
pub const AUTO_APPROVE_RETRY_DELAY_MS: u64 = 1_000;

/// 单个权限请求的自动审批生命周期（对应 `auto-approve-machine.ts`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AutoApproveState {
    Pending,
    Replying {
        session_id: SessionId,
        project_id: Option<String>,
        run_id: String,
        attempt: u32,
    },
    WaitingRetry {
        session_id: SessionId,
        project_id: Option<String>,
        run_id: String,
        attempt: u32,
    },
    Replied,
    GaveUp {
        project_id: Option<String>,
    },
}

/// 驱动自动审批状态机的事件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AutoApproveEvent {
    Approve {
        session_id: SessionId,
        project_id: Option<String>,
        run_id: String,
    },
    ReplySucceeded {
        run_id: String,
        attempt: u32,
    },
    ReplyFailed {
        run_id: String,
        attempt: u32,
    },
    RetryDue {
        run_id: String,
        attempt: u32,
    },
    Cancel,
    Resolved,
}

/// 状态机交给外层驱动执行的动作。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AutoApproveEffect {
    Reply {
        session_id: SessionId,
        run_id: String,
        attempt: u32,
    },
    ScheduleRetry {
        run_id: String,
        attempt: u32,
        delay_ms: u64,
    },
    CancelRetry,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AutoApproveTransition {
    pub state: AutoApproveState,
    pub effects: Vec<AutoApproveEffect>,
}

pub fn initial_auto_approve_state() -> AutoApproveState {
    AutoApproveState::Pending
}

/// 纯状态迁移；不匹配当前阶段或轮次的事件原样返回。
pub fn transition_auto_approve(
    state: &AutoApproveState,
    event: &AutoApproveEvent,
) -> AutoApproveTransition {
    match event {
        AutoApproveEvent::Resolved => match state {
            AutoApproveState::Pending | AutoApproveState::Replied => unchanged(state),
            AutoApproveState::WaitingRetry { .. } => changed(
                AutoApproveState::Replied,
                vec![AutoApproveEffect::CancelRetry],
            ),
            AutoApproveState::Replying { .. } | AutoApproveState::GaveUp { .. } => {
                changed(AutoApproveState::Replied, Vec::new())
            }
        },
        AutoApproveEvent::Cancel => match state {
            AutoApproveState::Pending | AutoApproveState::Replied => unchanged(state),
            AutoApproveState::WaitingRetry { .. } => changed(
                AutoApproveState::Pending,
                vec![AutoApproveEffect::CancelRetry],
            ),
            AutoApproveState::Replying { .. } | AutoApproveState::GaveUp { .. } => {
                changed(AutoApproveState::Pending, Vec::new())
            }
        },
        AutoApproveEvent::Approve {
            session_id,
            project_id,
            run_id,
        } => {
            if !matches!(state, AutoApproveState::Pending) {
                return unchanged(state);
            }
            let next = AutoApproveState::Replying {
                session_id: session_id.clone(),
                project_id: project_id.clone(),
                run_id: run_id.clone(),
                attempt: 0,
            };
            changed(
                next,
                vec![AutoApproveEffect::Reply {
                    session_id: session_id.clone(),
                    run_id: run_id.clone(),
                    attempt: 0,
                }],
            )
        }
        AutoApproveEvent::ReplySucceeded { run_id, attempt } => match state {
            AutoApproveState::Replying {
                run_id: current_run,
                attempt: current_attempt,
                ..
            } if current_run == run_id && current_attempt == attempt => {
                changed(AutoApproveState::Replied, Vec::new())
            }
            _ => unchanged(state),
        },
        AutoApproveEvent::ReplyFailed { run_id, attempt } => match state {
            AutoApproveState::Replying {
                session_id,
                project_id,
                run_id: current_run,
                attempt: current_attempt,
            } if current_run == run_id && current_attempt == attempt => {
                if *current_attempt >= AUTO_APPROVE_RETRY_LIMIT {
                    return changed(
                        AutoApproveState::GaveUp {
                            project_id: project_id.clone(),
                        },
                        Vec::new(),
                    );
                }
                let next_attempt = current_attempt + 1;
                let next = AutoApproveState::WaitingRetry {
                    session_id: session_id.clone(),
                    project_id: project_id.clone(),
                    run_id: current_run.clone(),
                    attempt: next_attempt,
                };
                changed(
                    next,
                    vec![AutoApproveEffect::ScheduleRetry {
                        run_id: current_run.clone(),
                        attempt: next_attempt,
                        delay_ms: AUTO_APPROVE_RETRY_DELAY_MS * u64::from(next_attempt),
                    }],
                )
            }
            _ => unchanged(state),
        },
        AutoApproveEvent::RetryDue { run_id, attempt } => match state {
            AutoApproveState::WaitingRetry {
                session_id,
                project_id,
                run_id: current_run,
                attempt: current_attempt,
            } if current_run == run_id && current_attempt == attempt => {
                let next = AutoApproveState::Replying {
                    session_id: session_id.clone(),
                    project_id: project_id.clone(),
                    run_id: current_run.clone(),
                    attempt: *current_attempt,
                };
                changed(
                    next,
                    vec![AutoApproveEffect::Reply {
                        session_id: session_id.clone(),
                        run_id: current_run.clone(),
                        attempt: *current_attempt,
                    }],
                )
            }
            _ => unchanged(state),
        },
    }
}

/// 权限停靠是否还需要用户处理（对应 TS `needsUser`）。
pub fn needs_user(state: &AutoApproveState, auto_approve: bool) -> bool {
    match state {
        AutoApproveState::Replied => false,
        AutoApproveState::GaveUp { .. } => true,
        AutoApproveState::Pending
        | AutoApproveState::Replying { .. }
        | AutoApproveState::WaitingRetry { .. } => !auto_approve,
    }
}

fn changed(state: AutoApproveState, effects: Vec<AutoApproveEffect>) -> AutoApproveTransition {
    AutoApproveTransition { state, effects }
}

fn unchanged(state: &AutoApproveState) -> AutoApproveTransition {
    AutoApproveTransition {
        state: state.clone(),
        effects: Vec::new(),
    }
}

/// 表单类别；由协议补齐后可直接替换为协议枚举。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormKind {
    Question,
    WebSearchProvider,
    McpElicitation,
    Other,
}

impl FormKind {
    pub fn from_metadata(kind: Option<&str>) -> Self {
        match kind {
            Some("question") => Self::Question,
            Some("websearch.provider") => Self::WebSearchProvider,
            Some("mcp-elicitation") => Self::McpElicitation,
            _ => Self::Other,
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Question => "需要回答",
            Self::WebSearchProvider => "网页搜索",
            Self::McpElicitation => "需要确认",
            Self::Other => "请求",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormOption {
    pub value: String,
    pub label: String,
}

impl FormOption {
    pub fn new(value: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            value: value.into(),
            label: label.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FormField {
    String {
        key: String,
        label: String,
        options: Vec<FormOption>,
        required: bool,
    },
    Multiselect {
        key: String,
        label: String,
        options: Vec<FormOption>,
        required: bool,
    },
}

impl FormField {
    pub fn key(&self) -> &str {
        match self {
            Self::String { key, .. } | Self::Multiselect { key, .. } => key,
        }
    }

    pub fn label(&self) -> &str {
        match self {
            Self::String { label, .. } | Self::Multiselect { label, .. } => label,
        }
    }

    pub fn options(&self) -> &[FormOption] {
        match self {
            Self::String { options, .. } | Self::Multiselect { options, .. } => options,
        }
    }

    pub fn required(&self) -> bool {
        match self {
            Self::String { required, .. } | Self::Multiselect { required, .. } => *required,
        }
    }

    pub fn is_multi(&self) -> bool {
        matches!(self, Self::Multiselect { .. })
    }
}

/// 会话级表单（问题、网页搜索提供方、MCP 征询）的本地模型。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormInfo {
    pub id: String,
    pub session_id: SessionId,
    pub kind: FormKind,
    pub title: String,
    pub description: Option<String>,
    pub fields: Vec<FormField>,
}

impl FormInfo {
    pub fn new(id: impl Into<String>, session_id: SessionId, kind: FormKind) -> Self {
        Self {
            id: id.into(),
            session_id,
            kind,
            title: kind.title().to_owned(),
            description: None,
            fields: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuestionFieldState {
    pub answers: Vec<String>,
    pub custom: String,
    pub custom_on: bool,
}

/// 问题表单的当前选择状态（对应 TS `question-state.ts` 的缓存结构）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuestionState {
    pub tab: usize,
    pub fields: Vec<QuestionFieldState>,
    pub form_id: Option<String>,
}

impl QuestionState {
    pub fn empty() -> Self {
        Self {
            tab: 0,
            fields: Vec::new(),
            form_id: None,
        }
    }

    pub fn for_form(form: &FormInfo) -> Self {
        Self {
            tab: 0,
            fields: form
                .fields
                .iter()
                .map(|_| QuestionFieldState {
                    answers: Vec::new(),
                    custom: String::new(),
                    custom_on: false,
                })
                .collect(),
            form_id: Some(form.id.clone()),
        }
    }

    pub fn sync(&mut self, form: &FormInfo) {
        if self.form_id.as_deref() != Some(form.id.as_str())
            || self.fields.len() != form.fields.len()
        {
            *self = Self::for_form(form);
        }
    }

    pub fn select(&mut self, form: &FormInfo, field_index: usize, value: &str) -> bool {
        let Some(field) = form.fields.get(field_index) else {
            return false;
        };
        if !field.options().iter().any(|option| option.value == value) {
            return false;
        }
        let Some(state) = self.fields.get_mut(field_index) else {
            return false;
        };
        if field.is_multi() {
            if let Some(index) = state.answers.iter().position(|item| item == value) {
                state.answers.remove(index);
            } else {
                state.answers.push(value.to_owned());
            }
        } else {
            state.answers = vec![value.to_owned()];
            state.custom_on = false;
        }
        true
    }

    pub fn set_custom(&mut self, field_index: usize, text: impl Into<String>) {
        if let Some(state) = self.fields.get_mut(field_index) {
            state.custom = text.into();
            state.custom_on = true;
        }
    }

    pub fn toggle_custom(&mut self, field_index: usize, on: bool) {
        if let Some(state) = self.fields.get_mut(field_index) {
            state.custom_on = on;
        }
    }

    pub fn shift_tab(&mut self, form: &FormInfo, delta: i32) {
        let count = form.fields.len();
        if count == 0 {
            self.tab = 0;
            return;
        }
        let next = self.tab as i64 + i64::from(delta);
        self.tab = next.clamp(0, count as i64 - 1) as usize;
    }

    pub fn current_field<'a>(&self, form: &'a FormInfo) -> Option<&'a FormField> {
        form.fields.get(self.tab)
    }

    pub fn current(&self) -> Option<&QuestionFieldState> {
        self.fields.get(self.tab)
    }

    /// 收集答案；必填项为空时返回 `None`。
    pub fn collect(&self, form: &FormInfo) -> Option<BTreeMap<String, Vec<String>>> {
        if self.fields.len() < form.fields.len() {
            return None;
        }
        let mut answers = BTreeMap::new();
        for (index, field) in form.fields.iter().enumerate() {
            let state = self.fields.get(index)?;
            let mut values = state.answers.clone();
            if state.custom_on {
                let custom = state.custom.trim();
                if !custom.is_empty() {
                    values.push(custom.to_owned());
                }
            }
            if field.required() && values.is_empty() {
                return None;
            }
            if !values.is_empty() {
                answers.insert(field.key().to_owned(), values);
            }
        }
        Some(answers)
    }

    pub fn complete(&self, form: &FormInfo) -> bool {
        self.collect(form).is_some()
    }
}

/// 网页搜索停靠的回复类型。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WebSearchReply {
    Allow,
    Disable,
    ChooseProvider(String),
    RequestProviderForm(String),
}

/// 网页搜索表单的本地状态（对应 `requests/websearch.ts`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebSearchState {
    pub selected: String,
    pub sending: bool,
    pub error: bool,
    pub connected: bool,
}

impl WebSearchState {
    pub fn new() -> Self {
        Self {
            selected: "random".to_owned(),
            sending: false,
            error: false,
            connected: true,
        }
    }

    pub fn reset(&mut self) {
        self.selected = "random".to_owned();
        self.sending = false;
        self.error = false;
    }

    pub fn reset_selection(&mut self) {
        self.selected = "random".to_owned();
        self.error = false;
    }

    pub fn select(&mut self, value: impl Into<String>) {
        self.selected = value.into();
        self.error = false;
    }

    /// 表单是否携带 `provider` 字符串选项字段。
    pub fn provider_field(form: &FormInfo) -> Option<&FormField> {
        form.fields.iter().find(|field| {
            matches!(
                field,
                FormField::String { key, options, .. } if key == "provider" && !options.is_empty()
            )
        })
    }

    pub fn specific(form: &FormInfo) -> bool {
        Self::provider_field(form).is_some()
    }

    pub fn resolved_selection(&self, form: &FormInfo) -> Option<String> {
        let field = Self::provider_field(form)?;
        if field.options().iter().any(|option| option.value == self.selected) {
            return Some(self.selected.clone());
        }
        field.options().first().map(|option| option.value.clone())
    }

    pub fn reply(&self, form: &FormInfo, disable: bool) -> Option<WebSearchReply> {
        if Self::specific(form) {
            if disable {
                return None;
            }
            return self
                .resolved_selection(form)
                .map(WebSearchReply::ChooseProvider);
        }
        if disable {
            return Some(WebSearchReply::Disable);
        }
        if self.selected == "random" || self.selected.is_empty() {
            return Some(WebSearchReply::Allow);
        }
        Some(WebSearchReply::RequestProviderForm(self.selected.clone()))
    }

    pub fn submit(&mut self, form: &FormInfo, disable: bool) -> Option<WebSearchReply> {
        if self.sending || !self.connected {
            return None;
        }
        let reply = self.reply(form, disable)?;
        self.sending = true;
        self.error = false;
        Some(reply)
    }

    pub fn finish(&mut self, ok: bool) {
        self.sending = false;
        self.error = !ok;
    }
}

impl Default for WebSearchState {
    fn default() -> Self {
        Self::new()
    }
}

/// 回写给服务端的表单答复。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FormAnswer {
    Choice(String),
    Provider(String),
    Question(BTreeMap<String, Vec<String>>),
    Elicitation(BTreeMap<String, String>),
}

/// 供 runtime/client 提交的表单回执。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormReply {
    pub session_id: SessionId,
    pub form_id: String,
    pub answer: FormAnswer,
}

/// 供 runtime/client 提交的权限答复。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PermissionDecision {
    pub session_id: SessionId,
    pub request_id: PermissionId,
    pub reply: PermissionReply,
}

/// 会话请求停靠模型：汇总权限、问题、网页搜索与 MCP 征询。
#[derive(Clone, Debug)]
pub struct RequestDock {
    permissions: Vec<PermissionRequest>,
    forms: Vec<FormInfo>,
    auto_approve_enabled: bool,
    auto_states: HashMap<PermissionId, AutoApproveState>,
    responding: Option<PermissionId>,
    pub question: QuestionState,
    pub websearch: WebSearchState,
    websearch_form_id: Option<String>,
}

impl RequestDock {
    pub fn new() -> Self {
        Self {
            permissions: Vec::new(),
            forms: Vec::new(),
            auto_approve_enabled: false,
            auto_states: HashMap::new(),
            responding: None,
            question: QuestionState::empty(),
            websearch: WebSearchState::new(),
            websearch_form_id: None,
        }
    }

    pub fn permissions(&self) -> &[PermissionRequest] {
        &self.permissions
    }

    pub fn forms(&self) -> &[FormInfo] {
        &self.forms
    }

    pub fn auto_approve_enabled(&self) -> bool {
        self.auto_approve_enabled
    }

    /// 切换自动审批；关闭时取消在途周期并返回需要清理的效果（取消定时器等）。
    pub fn set_auto_approve(&mut self, enabled: bool) -> Vec<(PermissionId, AutoApproveEffect)> {
        self.auto_approve_enabled = enabled;
        if enabled {
            return Vec::new();
        }
        let request_ids = self
            .permissions
            .iter()
            .map(|request| request.id.clone())
            .collect::<Vec<_>>();
        let mut effects = Vec::new();
        for request_id in request_ids {
            let Some(state) = self.auto_states.get(&request_id) else {
                continue;
            };
            if matches!(
                state,
                AutoApproveState::Pending | AutoApproveState::Replied
            ) {
                continue;
            }
            let transition = transition_auto_approve(state, &AutoApproveEvent::Cancel);
            if transition.state == AutoApproveState::Pending {
                self.auto_states.remove(&request_id);
            } else {
                self.auto_states.insert(request_id.clone(), transition.state);
            }
            for effect in transition.effects {
                effects.push((request_id.clone(), effect));
            }
        }
        effects
    }

    pub fn responding(&self) -> Option<&PermissionId> {
        self.responding.as_ref()
    }

    pub fn on_permission_requested(&mut self, request: PermissionRequest) {
        if !self.permissions.iter().any(|item| item.id == request.id) {
            self.permissions.push(request.clone());
        }
        self.auto_states
            .entry(request.id)
            .or_insert_with(initial_auto_approve_state);
    }

    /// 移除已解决的权限请求，并返回自动审批需要清理的效果（如取消重试定时器）。
    pub fn on_permission_resolved(&mut self, request_id: &PermissionId) -> Vec<AutoApproveEffect> {
        self.permissions.retain(|item| &item.id != request_id);
        if self.responding.as_ref() == Some(request_id) {
            self.responding = None;
        }
        match self.auto_states.remove(request_id) {
            Some(state) => transition_auto_approve(&state, &AutoApproveEvent::Resolved).effects,
            None => Vec::new(),
        }
    }

    /// 应用自动审批事件并返回驱动需要执行的动作。
    pub fn apply_auto_event(
        &mut self,
        request_id: &PermissionId,
        event: &AutoApproveEvent,
    ) -> Vec<AutoApproveEffect> {
        let Some(state) = self.auto_states.get(request_id) else {
            return Vec::new();
        };
        let transition = transition_auto_approve(state, event);
        self.auto_states
            .insert(request_id.clone(), transition.state);
        transition.effects
    }

    /// 为所有仍处于 `pending` 的权限请求发起一轮自动审批。
    pub fn approve_pending(&mut self, run_id: &str) -> Vec<(PermissionId, AutoApproveEffect)> {
        let requests = self.permissions.clone();
        let mut effects = Vec::new();
        for request in requests {
            let state = self
                .auto_states
                .get(&request.id)
                .cloned()
                .unwrap_or_else(initial_auto_approve_state);
            let event = AutoApproveEvent::Approve {
                session_id: request.session_id.clone(),
                project_id: None,
                run_id: run_id.to_owned(),
            };
            let transition = transition_auto_approve(&state, &event);
            self.auto_states
                .insert(request.id.clone(), transition.state);
            for effect in transition.effects {
                effects.push((request.id.clone(), effect));
            }
        }
        effects
    }

    pub fn permission_needs_user(&self, request: &PermissionRequest) -> bool {
        match self.auto_states.get(&request.id) {
            Some(state) => needs_user(state, self.auto_approve_enabled),
            None => needs_user(&AutoApproveState::Pending, self.auto_approve_enabled),
        }
    }

    pub fn active_permission(&self) -> Option<&PermissionRequest> {
        self.permissions
            .iter()
            .find(|request| self.permission_needs_user(request))
    }

    /// 记录用户对当前权限请求的决定；正在提交或无需用户处理时返回 `None`。
    pub fn decide_permission(
        &mut self,
        request_id: &PermissionId,
        reply: PermissionReply,
    ) -> Option<PermissionDecision> {
        let request = self
            .permissions
            .iter()
            .find(|item| &item.id == request_id)?
            .clone();
        if self.responding.as_ref() == Some(request_id) || !self.permission_needs_user(&request) {
            return None;
        }
        self.responding = Some(request_id.clone());
        Some(PermissionDecision {
            session_id: request.session_id,
            request_id: request.id,
            reply,
        })
    }

    /// 请求提交失败时清除“提交中”状态，允许用户重试。
    pub fn finish_permission(&mut self, request_id: &PermissionId) {
        if self.responding.as_ref() == Some(request_id) {
            self.responding = None;
        }
    }

    pub fn on_form_created(&mut self, form: FormInfo) {
        if let Some(existing) = self.forms.iter_mut().find(|item| item.id == form.id) {
            *existing = form;
        } else {
            self.forms.push(form);
        }
        self.sync();
    }

    pub fn on_form_cancelled(&mut self, form_id: &str) {
        self.forms.retain(|item| item.id != form_id);
        self.sync();
    }

    pub fn on_form_replied(&mut self, form_id: &str) {
        self.forms.retain(|item| item.id != form_id);
        self.sync();
    }

    /// 同步表单派生的选择状态；表单 id 或类别变化时重置对应草稿。
    pub fn sync(&mut self) {
        if let Some(form) = self
            .forms
            .iter()
            .rev()
            .find(|item| item.kind == FormKind::Question)
        {
            self.question.sync(form);
        }
        let next_websearch = self
            .forms
            .iter()
            .rev()
            .find(|item| item.kind == FormKind::WebSearchProvider)
            .cloned();
        let next_id = next_websearch.as_ref().map(|form| form.id.clone());
        if self.websearch_form_id != next_id {
            self.websearch_form_id = next_id;
            let specific = next_websearch
                .as_ref()
                .is_some_and(WebSearchState::specific);
            if !specific {
                self.websearch.reset_selection();
            }
        }
    }

    /// 最新的问题表单优先展示；同类别的新表单会顶替旧表单进入停靠。
    pub fn active_question(&self) -> Option<&FormInfo> {
        self.forms
            .iter()
            .rev()
            .find(|item| item.kind == FormKind::Question)
    }

    pub fn active_websearch(&self) -> Option<&FormInfo> {
        self.forms
            .iter()
            .rev()
            .find(|item| item.kind == FormKind::WebSearchProvider)
    }

    pub fn active_elicitation(&self) -> Option<&FormInfo> {
        self.forms
            .iter()
            .rev()
            .find(|item| item.kind == FormKind::McpElicitation)
    }

    pub fn blocked(&self) -> bool {
        self.active_permission().is_some()
            || self.active_question().is_some()
            || self.active_websearch().is_some()
            || self.active_elicitation().is_some()
    }

    pub fn select_question_option(&mut self, field_index: usize, value: &str) -> bool {
        let Some(form) = self.active_question().cloned() else {
            return false;
        };
        self.question.select(&form, field_index, value)
    }

    pub fn shift_question_tab(&mut self, delta: i32) {
        let Some(form) = self.active_question().cloned() else {
            return;
        };
        self.question.shift_tab(&form, delta);
    }

    pub fn submit_question(&mut self) -> Option<FormReply> {
        let form = self.active_question()?.clone();
        let answers = self.question.collect(&form)?;
        Some(FormReply {
            session_id: form.session_id,
            form_id: form.id,
            answer: FormAnswer::Question(answers),
        })
    }

    pub fn select_websearch(&mut self, value: impl Into<String>) {
        self.websearch.select(value);
    }

    pub fn submit_websearch(&mut self, disable: bool) -> Option<FormReply> {
        let form = self.active_websearch()?.clone();
        let reply = self.websearch.submit(&form, disable)?;
        let answer = match reply {
            WebSearchReply::Allow => FormAnswer::Choice("allow".to_owned()),
            WebSearchReply::Disable => FormAnswer::Choice("disable".to_owned()),
            WebSearchReply::ChooseProvider(provider) => FormAnswer::Provider(provider),
            WebSearchReply::RequestProviderForm(_provider) => {
                FormAnswer::Choice("choose".to_owned())
            }
        };
        Some(FormReply {
            session_id: form.session_id,
            form_id: form.id,
            answer,
        })
    }

    pub fn finish_websearch(&mut self, ok: bool) {
        self.websearch.finish(ok);
    }
}

impl Default for RequestDock {
    fn default() -> Self {
        Self::new()
    }
}

/// 停靠控件的事件回调；由 [`Screen`](crate::session::Screen) 组装。
pub struct DockHandlers {
    pub permission: Rc<dyn Fn(PermissionId, PermissionReply, &ClickEvent, &mut Window, &mut App)>,
    pub question_option: Rc<dyn Fn(usize, String, &ClickEvent, &mut Window, &mut App)>,
    pub question_tab: Rc<dyn Fn(i32, &ClickEvent, &mut Window, &mut App)>,
    pub question_submit: Rc<dyn Fn(&ClickEvent, &mut Window, &mut App)>,
    pub websearch_select: Rc<dyn Fn(String, &ClickEvent, &mut Window, &mut App)>,
    pub websearch_submit: Rc<dyn Fn(bool, &ClickEvent, &mut Window, &mut App)>,
}

/// 渲染当前最优先的停靠请求；没有待处理请求时返回 `None`。
pub fn render(
    theme: &Theme,
    dock: &RequestDock,
    handlers: &DockHandlers,
) -> Option<AnyElement> {
    let card = if let Some(request) = dock.active_permission() {
        permission_dock(theme, dock, request, handlers)
    } else if let Some(form) = dock.active_question() {
        question_dock(theme, form, &dock.question, handlers)
    } else if let Some(form) = dock.active_websearch() {
        websearch_dock(theme, form, &dock.websearch, handlers)
    } else if let Some(form) = dock.active_elicitation() {
        elicitation_dock(theme, form)
    } else {
        return None;
    };
    Some(
        div()
            .flex_shrink_0()
            .flex()
            .justify_center()
            .px(px(24.))
            .pb(px(8.))
            .child(card)
            .into_any_element(),
    )
}

fn dock_frame(theme: &Theme) -> Div {
    div()
        .w_full()
        .max_w(theme.layout.conversation_max_width)
        .flex()
        .flex_col()
        .gap(px(10.))
        .p(px(12.))
        .rounded(theme.layout.menu_radius)
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
}

fn dock_header(theme: &Theme, title: &str, subtitle: Option<&str>) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(title.to_owned()),
        )
        .when_some(subtitle.map(str::to_owned), |el, text| {
            el.child(
                div()
                    .text_size(px(12.))
                    .line_height(relative(1.5))
                    .text_color(theme.colors.text_secondary)
                    .child(text),
            )
        })
}

fn action_button(
    theme: &Theme,
    id: &str,
    label: impl Into<String>,
    primary: bool,
    enabled: bool,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let label: String = label.into();
    div()
        .id(id.to_owned())
        .flex()
        .items_center()
        .justify_center()
        .h(theme.layout.menu_item_height)
        .px(theme.layout.menu_item_padding)
        .rounded(theme.layout.menu_item_radius)
        .border_1()
        .border_color(theme.colors.hairline)
        .when(primary, |el| el.bg(theme.colors.active_bg))
        .when(!primary, |el| el.bg(theme.colors.main_bg))
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(if primary {
            theme.colors.text_base
        } else {
            theme.colors.text_secondary
        })
        .when(enabled, move |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.hover_bg))
                .on_click(on_click)
        })
        .when(!enabled, |el| el.opacity(0.45))
        .child(label)
}

fn permission_dock(
    theme: &Theme,
    dock: &RequestDock,
    request: &PermissionRequest,
    handlers: &DockHandlers,
) -> AnyElement {
    let responding = dock.responding().is_some_and(|id| id == &request.id);
    let session_id = request.session_id.clone();
    let request_id = request.id.clone();
    let decide = {
        let permission = handlers.permission.clone();
        move |reply: PermissionReply, event: &ClickEvent, window: &mut Window, cx: &mut App| {
            permission(request_id.clone(), reply, event, window, cx);
        }
    };
    let decide_once = {
        let decide = decide.clone();
        move |event: &ClickEvent, window: &mut Window, cx: &mut App| {
            decide(PermissionReply::Once, event, window, cx);
        }
    };
    let decide_always = {
        let decide = decide.clone();
        move |event: &ClickEvent, window: &mut Window, cx: &mut App| {
            decide(PermissionReply::Always, event, window, cx);
        }
    };
    let decide_reject = {
        let decide = decide;
        move |event: &ClickEvent, window: &mut Window, cx: &mut App| {
            decide(PermissionReply::Reject, event, window, cx);
        }
    };

    let mut frame = dock_frame(theme);
    frame = frame.child(dock_header(
        theme,
        "需要权限",
        Some(&format!("会话 {session_id}")),
    ));
    frame = frame.child(
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                div()
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(theme.layout.menu_item_radius)
                    .bg(theme.colors.active_bg)
                    .text_size(px(12.))
                    .text_color(theme.colors.text_base)
                    .child(request.action.clone()),
            )
            .children(request.resources.iter().map(|resource| {
                div()
                    .text_size(px(12.))
                    .line_height(relative(1.5))
                    .text_color(theme.colors.text_secondary)
                    .child(resource.clone())
                    .into_any_element()
            })),
    );
    if responding {
        frame = frame.child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child("正在提交…"),
        );
    }
    frame = frame.child(
        div()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(action_button(
                theme,
                "permission-once",
                if responding { "提交中…" } else { "仅此一次" },
                true,
                !responding,
                decide_once,
            ))
            .child(action_button(
                theme,
                "permission-always",
                "始终允许",
                false,
                !responding,
                decide_always,
            ))
            .child(action_button(
                theme,
                "permission-reject",
                "拒绝",
                false,
                !responding,
                decide_reject,
            )),
    );
    frame.into_any_element()
}

fn question_dock(
    theme: &Theme,
    form: &FormInfo,
    state: &QuestionState,
    handlers: &DockHandlers,
) -> AnyElement {
    let total = form.fields.len();
    let tab = state.tab.min(total.saturating_sub(1));
    let field = form.fields.get(tab);
    let field_state = state.fields.get(tab);
    let selected = field_state
        .map(|item| item.answers.clone())
        .unwrap_or_default();
    let custom = field_state
        .map(|item| item.custom.clone())
        .filter(|text| !text.trim().is_empty());
    let complete = state.complete(form);

    let mut frame = dock_frame(theme);
    let subtitle = if total > 1 {
        format!("第 {} / {total} 题", tab + 1)
    } else {
        form.session_id.to_string()
    };
    frame = frame.child(dock_header(theme, &form.title, Some(&subtitle)));
    if let Some(field) = field {
        frame = frame.child(
            div()
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(format!(
                    "{}{}",
                    field.label(),
                    if field.required() { " *" } else { "" }
                )),
        );
        let options = field
            .options()
            .iter()
            .enumerate()
            .map(|(option_index, option)| {
                let active = selected.iter().any(|value| value == &option.value);
                let handler = handlers.question_option.clone();
                let field_index = tab;
                let value = option.value.clone();
                let id = format!("question-{}-{tab}-{option_index}", form.id);
                action_button(theme, &id, option.label.clone(), active, true, move |event, window, cx| {
                    handler(field_index, value.clone(), event, window, cx);
                })
                .into_any_element()
            })
            .collect::<Vec<_>>();
        frame = frame.child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(px(8.))
                .children(options),
        );
    }
    if let Some(custom) = custom {
        frame = frame.child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_secondary)
                .child(format!("自定义：{custom}")),
        );
    }
    let submit = handlers.question_submit.clone();
    let tab_prev = handlers.question_tab.clone();
    let tab_next = handlers.question_tab.clone();
    let mut buttons = div().flex().items_center().gap(px(8.));
    if total > 1 {
        buttons = buttons
            .child(action_button(
                theme,
                &format!("question-prev-{}", form.id),
                "上一题",
                false,
                tab > 0,
                move |event, window, cx| tab_prev(-1, event, window, cx),
            ))
            .child(action_button(
                theme,
                &format!("question-next-{}", form.id),
                "下一题",
                false,
                tab + 1 < total,
                move |event, window, cx| tab_next(1, event, window, cx),
            ));
    }
    buttons = buttons.child(action_button(
        theme,
        &format!("question-submit-{}", form.id),
        "提交回答",
        true,
        complete,
        move |event, window, cx| submit(event, window, cx),
    ));
    frame.child(buttons).into_any_element()
}

fn websearch_dock(
    theme: &Theme,
    form: &FormInfo,
    state: &WebSearchState,
    handlers: &DockHandlers,
) -> AnyElement {
    let specific = WebSearchState::specific(form);
    let resolved = state.resolved_selection(form);
    let mut frame = dock_frame(theme);
    frame = frame.child(dock_header(
        theme,
        "网页搜索",
        Some(&form.description.clone().unwrap_or_else(|| {
            if specific {
                "选择本次网页搜索使用的提供方。".to_owned()
            } else {
                "允许本次会话使用网页搜索吗？".to_owned()
            }
        })),
    ));

    if specific {
        if let Some(field) = WebSearchState::provider_field(form) {
            let options = field
                .options()
                .iter()
                .enumerate()
                .map(|(index, option)| {
                    let active = resolved.as_deref() == Some(option.value.as_str());
                    let handler = handlers.websearch_select.clone();
                    let value = option.value.clone();
                    action_button(
                        theme,
                        &format!("websearch-option-{}", index),
                        option.label.clone(),
                        active,
                        !state.sending,
                        move |event, window, cx| {
                            handler(value.clone(), event, window, cx);
                        },
                    )
                    .into_any_element()
                })
                .collect::<Vec<_>>();
            frame = frame.child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(px(8.))
                    .children(options),
            );
        }
    }

    if let Some(error) = state.error.then_some("提交失败，请重试。") {
        frame = frame.child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_base)
                .child(error),
        );
    }

    let submit = handlers.websearch_submit.clone();
    let submit_disabled = handlers.websearch_submit.clone();
    let allow_enabled = !state.sending && state.connected && (!specific || resolved.is_some());
    let mut buttons = div().flex().items_center().gap(px(8.)).child(action_button(
        theme,
        "websearch-submit",
        if state.sending {
            "提交中…"
        } else if specific {
            "确认提供方"
        } else {
            "允许"
        },
        true,
        allow_enabled,
        move |event, window, cx| submit(false, event, window, cx),
    ));
    if !specific {
        buttons = buttons.child(action_button(
            theme,
            "websearch-disable",
            "禁用",
            false,
            !state.sending && state.connected,
            move |event, window, cx| submit_disabled(true, event, window, cx),
        ));
    }
    frame.child(buttons).into_any_element()
}

fn elicitation_dock(theme: &Theme, form: &FormInfo) -> AnyElement {
    let mut frame = dock_frame(theme);
    frame = frame.child(dock_header(
        theme,
        &form.title,
        Some(form.description.as_deref().unwrap_or("MCP 工具请求确认。")),
    ));
    for field in &form.fields {
        frame = frame.child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_secondary)
                .child(format!(
                    "{}{}",
                    field.label(),
                    if field.required() { " *" } else { "" }
                )),
        );
    }
    frame = frame.child(
        div()
            .text_size(px(12.))
            .text_color(theme.colors.text_muted)
            .child("MCP 征询表单交互待 runtime 接入。"),
    );
    frame.into_any_element()
}

impl std::fmt::Debug for DockHandlers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DockHandlers").finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn permission(id: &str, action: &str) -> PermissionRequest {
        PermissionRequest {
            id: PermissionId::new(id),
            session_id: SessionId::new("s1"),
            action: action.to_owned(),
            resources: vec!["src/main.rs".to_owned()],
            metadata: None,
        }
    }

    #[test]
    fn auto_approve_retries_then_gives_up_and_rejects_stale_results() {
        let pending = initial_auto_approve_state();
        let run = || {
            AutoApproveEvent::Approve {
                session_id: SessionId::new("s1"),
                project_id: None,
                run_id: "run-1".to_owned(),
            }
        };
        let first = transition_auto_approve(&pending, &run());
        assert!(matches!(first.state, AutoApproveState::Replying { attempt: 0, .. }));
        assert_eq!(
            first.effects,
            vec![AutoApproveEffect::Reply {
                session_id: SessionId::new("s1"),
                run_id: "run-1".to_owned(),
                attempt: 0,
            }]
        );

        // 其他轮次或过期的答复不影响当前状态。
        let stale = transition_auto_approve(
            &first.state,
            &AutoApproveEvent::ReplySucceeded {
                run_id: "old-run".to_owned(),
                attempt: 0,
            },
        );
        assert_eq!(stale.state, first.state);
        assert!(stale.effects.is_empty());

        // 再次 approve 不会重启已拥有的请求。
        let duplicate = transition_auto_approve(&first.state, &run());
        assert_eq!(duplicate.state, first.state);
        assert!(duplicate.effects.is_empty());

        let failed = transition_auto_approve(
            &first.state,
            &AutoApproveEvent::ReplyFailed {
                run_id: "run-1".to_owned(),
                attempt: 0,
            },
        );
        assert!(matches!(failed.state, AutoApproveState::WaitingRetry { attempt: 1, .. }));
        assert_eq!(
            failed.effects,
            vec![AutoApproveEffect::ScheduleRetry {
                run_id: "run-1".to_owned(),
                attempt: 1,
                delay_ms: AUTO_APPROVE_RETRY_DELAY_MS,
            }]
        );

        // 等待重试时旧 attempt 的 retry.due 不会触发回复。
        let wrong_due = transition_auto_approve(
            &failed.state,
            &AutoApproveEvent::RetryDue {
                run_id: "run-1".to_owned(),
                attempt: 0,
            },
        );
        assert_eq!(wrong_due.state, failed.state);
        assert!(wrong_due.effects.is_empty());

        let due = transition_auto_approve(
            &failed.state,
            &AutoApproveEvent::RetryDue {
                run_id: "run-1".to_owned(),
                attempt: 1,
            },
        );
        assert!(matches!(due.state, AutoApproveState::Replying { attempt: 1, .. }));
        assert_eq!(
            due.effects,
            vec![AutoApproveEffect::Reply {
                session_id: SessionId::new("s1"),
                run_id: "run-1".to_owned(),
                attempt: 1,
            }]
        );

        let failed_again = transition_auto_approve(
            &due.state,
            &AutoApproveEvent::ReplyFailed {
                run_id: "run-1".to_owned(),
                attempt: 1,
            },
        );
        assert!(matches!(failed_again.state, AutoApproveState::WaitingRetry { attempt: 2, .. }));
        assert_eq!(
            failed_again.effects,
            vec![AutoApproveEffect::ScheduleRetry {
                run_id: "run-1".to_owned(),
                attempt: 2,
                delay_ms: AUTO_APPROVE_RETRY_DELAY_MS * 2,
            }]
        );

        let due_again = transition_auto_approve(
            &failed_again.state,
            &AutoApproveEvent::RetryDue {
                run_id: "run-1".to_owned(),
                attempt: 2,
            },
        );
        let gave_up = transition_auto_approve(
            &due_again.state,
            &AutoApproveEvent::ReplyFailed {
                run_id: "run-1".to_owned(),
                attempt: 2,
            },
        );
        assert_eq!(gave_up.state, AutoApproveState::GaveUp { project_id: None });
        assert!(gave_up.effects.is_empty());
        assert!(needs_user(&gave_up.state, true));

        let resolved = transition_auto_approve(&failed.state, &AutoApproveEvent::Resolved);
        assert_eq!(resolved.state, AutoApproveState::Replied);
        assert_eq!(resolved.effects, vec![AutoApproveEffect::CancelRetry]);

        let canceled = transition_auto_approve(&failed.state, &AutoApproveEvent::Cancel);
        assert_eq!(canceled.state, AutoApproveState::Pending);
        assert_eq!(canceled.effects, vec![AutoApproveEffect::CancelRetry]);

        // 尚未尝试的请求收到 resolved/cancel 时保持原状态。
        assert_eq!(
            transition_auto_approve(&pending, &AutoApproveEvent::Resolved).state,
            pending
        );
        assert_eq!(
            transition_auto_approve(&pending, &AutoApproveEvent::Cancel).state,
            pending
        );
    }

    #[test]
    fn needs_user_hides_only_cycles_auto_approve_can_still_answer() {
        let pending = AutoApproveState::Pending;
        assert!(needs_user(&pending, false));
        assert!(!needs_user(&pending, true));

        let replying = AutoApproveState::Replying {
            session_id: SessionId::new("s1"),
            project_id: None,
            run_id: "r1".to_owned(),
            attempt: 0,
        };
        assert!(!needs_user(&replying, true));
        assert!(needs_user(&replying, false));

        let replied = AutoApproveState::Replied;
        assert!(!needs_user(&replied, false));
        assert!(!needs_user(&replied, true));

        let gave_up = AutoApproveState::GaveUp { project_id: None };
        assert!(needs_user(&gave_up, false));
        assert!(needs_user(&gave_up, true));
    }

    #[test]
    fn request_dock_tracks_auto_approve_and_resolves_permissions() {
        let mut dock = RequestDock::new();
        dock.on_permission_requested(permission("p1", "shell"));
        assert!(dock.blocked());
        assert!(dock.active_permission().is_some());

        dock.set_auto_approve(true);
        assert!(dock.active_permission().is_none());
        let effects = dock.approve_pending("run-a");
        assert_eq!(effects.len(), 1);
        assert_eq!(effects[0].0, PermissionId::new("p1"));
        assert!(matches!(effects[0].1, AutoApproveEffect::Reply { attempt: 0, .. }));
        assert!(dock.active_permission().is_none());

        // 关闭自动审批会取消在途周期，把请求重新交给用户处理。
        dock.set_auto_approve(false);
        assert!(dock.active_permission().is_some());
        assert!(dock.decide_permission(&PermissionId::new("p1"), PermissionReply::Once).is_some());

        dock.on_permission_resolved(&PermissionId::new("p1"));
        assert!(!dock.blocked());

        // 等待重试期间关闭自动审批会请求取消定时器。
        let mut retrying = RequestDock::new();
        retrying.on_permission_requested(permission("p3", "shell"));
        retrying.set_auto_approve(true);
        retrying.approve_pending("run-b");
        let failed = retrying.apply_auto_event(
            &PermissionId::new("p3"),
            &AutoApproveEvent::ReplyFailed {
                run_id: "run-b".to_owned(),
                attempt: 0,
            },
        );
        assert!(matches!(
            failed.as_slice(),
            [AutoApproveEffect::ScheduleRetry { attempt: 1, .. }]
        ));
        let canceled = retrying.set_auto_approve(false);
        assert_eq!(canceled.len(), 1);
        assert_eq!(canceled[0].0, PermissionId::new("p3"));
        assert_eq!(canceled[0].1, AutoApproveEffect::CancelRetry);
        assert!(retrying.active_permission().is_some());

        let mut manual = RequestDock::new();
        manual.on_permission_requested(permission("p2", "write"));
        let decision = manual
            .decide_permission(&PermissionId::new("p2"), PermissionReply::Always)
            .expect("首次决定应当生效");
        assert_eq!(decision.session_id, SessionId::new("s1"));
        assert_eq!(decision.reply, PermissionReply::Always);
        assert_eq!(manual.responding(), Some(&PermissionId::new("p2")));
        assert!(manual.decide_permission(&PermissionId::new("p2"), PermissionReply::Reject).is_none());
        manual.finish_permission(&PermissionId::new("p2"));
        assert!(manual.responding().is_none());
        assert!(manual.decide_permission(&PermissionId::new("p2"), PermissionReply::Reject).is_some());
    }

    fn question_form() -> FormInfo {
        let mut form = FormInfo::new("f1", SessionId::new("s1"), FormKind::Question);
        form.title = "选择要执行的方案".to_owned();
        form.fields = vec![
            FormField::String {
                key: "plan".to_owned(),
                label: "方案".to_owned(),
                options: vec![
                    FormOption::new("fast", "快速"),
                    FormOption::new("safe", "稳妥"),
                ],
                required: true,
            },
            FormField::Multiselect {
                key: "steps".to_owned(),
                label: "步骤".to_owned(),
                options: vec![
                    FormOption::new("test", "测试"),
                    FormOption::new("lint", "检查"),
                ],
                required: false,
            },
        ];
        form
    }

    #[test]
    fn question_state_selects_custom_and_collects_required_fields() {
        let form = question_form();
        let mut state = QuestionState::for_form(&form);
        assert!(!state.complete(&form));
        // 不在选项里的值不能选中。
        assert!(!state.select(&form, 0, "missing"));
        assert!(!state.complete(&form));
        assert!(state.select(&form, 0, "fast"));
        assert!(state.complete(&form));
        assert!(state.select(&form, 1, "test"));
        assert!(state.select(&form, 1, "lint"));
        // 多选项再次点击会取消。
        assert!(state.select(&form, 1, "test"));

        let answers = state.collect(&form).unwrap();
        assert_eq!(answers.get("plan").unwrap(), &vec!["fast".to_owned()]);
        assert_eq!(answers.get("steps").unwrap(), &vec!["lint".to_owned()]);

        // 单选项被自定义回答替换。
        state.set_custom(0, "先写测试");
        let answers = state.collect(&form).unwrap();
        assert_eq!(
            answers.get("plan").unwrap(),
            &vec!["fast".to_owned(), "先写测试".to_owned()]
        );

        state.shift_tab(&form, 1);
        assert_eq!(state.tab, 1);
        state.shift_tab(&form, 5);
        assert_eq!(state.tab, 1);
        state.shift_tab(&form, -5);
        assert_eq!(state.tab, 0);
    }

    fn websearch_choice_form() -> FormInfo {
        FormInfo::new("w1", SessionId::new("s1"), FormKind::WebSearchProvider)
    }

    fn websearch_provider_form() -> FormInfo {
        let mut form = FormInfo::new("w2", SessionId::new("s1"), FormKind::WebSearchProvider);
        form.fields.push(FormField::String {
            key: "provider".to_owned(),
            label: "提供方".to_owned(),
            options: vec![
                FormOption::new("tavily", "Tavily"),
                FormOption::new("brave", "Brave"),
            ],
            required: true,
        });
        form
    }

    #[test]
    fn web_search_reply_plan_matches_selection_flow() {
        let choice_form = websearch_choice_form();
        let provider_form = websearch_provider_form();

        let mut state = WebSearchState::new();
        assert_eq!(state.reply(&choice_form, true), Some(WebSearchReply::Disable));
        assert_eq!(state.reply(&choice_form, false), Some(WebSearchReply::Allow));

        // 指定提供方时先发 choose，等待新的 provider 表单。
        state.select("tavily");
        assert_eq!(
            state.reply(&choice_form, false),
            Some(WebSearchReply::RequestProviderForm("tavily".to_owned()))
        );
        assert_eq!(state.reply(&choice_form, true), Some(WebSearchReply::Disable));

        // provider 表单没有选项时不能选择，且禁用无效。
        state.select("brave");
        assert_eq!(state.reply(&provider_form, false), Some(WebSearchReply::ChooseProvider("brave".to_owned())));
        assert_eq!(state.reply(&provider_form, true), None);

        // 选项失效时回退到第一个可选项。
        state.select("unknown");
        assert_eq!(state.reply(&provider_form, false), Some(WebSearchReply::ChooseProvider("tavily".to_owned())));

        // 未连接或正在提交时拒绝重复提交。
        assert!(state.connected);
        let reply = state.submit(&provider_form, false).unwrap();
        assert_eq!(reply, WebSearchReply::ChooseProvider("tavily".to_owned()));
        assert!(state.sending);
        assert!(state.submit(&provider_form, false).is_none());
        state.finish(false);
        assert!(!state.sending);
        assert!(state.error);

        // 新的非 provider 表单会重置随机选择与错误状态。
        let mut dock = RequestDock::new();
        dock.on_form_created(choice_form.clone());
        dock.select_websearch("tavily");
        assert_eq!(dock.websearch.selected, "tavily");
        dock.on_form_created(websearch_choice_form_with_id("w3"));
        assert_eq!(dock.websearch.selected, "random");
        assert!(dock.submit_websearch(false).is_some());
        assert!(dock.websearch.sending);
        dock.finish_websearch(true);
        assert!(!dock.websearch.sending);
        assert!(!dock.websearch.error);
    }

    fn websearch_choice_form_with_id(id: &str) -> FormInfo {
        FormInfo::new(id, SessionId::new("s1"), FormKind::WebSearchProvider)
    }

    #[test]
    fn request_dock_submits_question_and_websearch_forms() {
        let mut dock = RequestDock::new();
        let form = question_form();
        dock.on_form_created(form.clone());
        assert!(dock.blocked());
        assert!(dock.submit_question().is_none());
        assert!(dock.select_question_option(0, "safe"));
        let reply = dock.submit_question().unwrap();
        assert_eq!(reply.form_id, "f1");
        assert_eq!(
            reply.answer,
            FormAnswer::Question(BTreeMap::from([(
                "plan".to_owned(),
                vec!["safe".to_owned()]
            )]))
        );

        dock.on_form_cancelled("f1");
        assert!(!dock.blocked());
        dock.question.sync(&form);
        assert_eq!(dock.question.form_id.as_deref(), Some("f1"));
    }
}
