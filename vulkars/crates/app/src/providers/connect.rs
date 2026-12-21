//! 供应商连接状态机、视图选择与连接对话框（对应 `packages/app/src/providers/connect/*`）。

use std::collections::BTreeMap;

use gpui::{
    ClickEvent, Context, Div, FocusHandle, FontWeight, KeyDownEvent, Render, Stateful, Window,
    div, prelude::*, px,
};

use ui::theme::Theme;

pub type FormAnswer = BTreeMap<String, FormValue>;

#[derive(Clone, Debug, PartialEq)]
pub enum FormValue {
    Text(String),
    Bool(bool),
    Number(f64),
    Multiple(Vec<String>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormFieldKind {
    String,
    Boolean,
    Number,
    Integer,
    Multiselect,
    External,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FormCondition {
    pub key: String,
    pub op: String,
    pub value: FormValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FormField {
    pub key: String,
    pub kind: FormFieldKind,
    pub title: Option<String>,
    pub description: Option<String>,
    pub hidden: bool,
    pub default: Option<FormValue>,
    pub when: Option<Vec<FormCondition>>,
    pub required: bool,
    pub custom: bool,
    pub placeholder: Option<String>,
    pub url: Option<String>,
}

impl FormField {
    pub fn text(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            kind: FormFieldKind::String,
            title: None,
            description: None,
            hidden: false,
            default: None,
            when: None,
            required: false,
            custom: false,
            placeholder: None,
            url: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MethodKind {
    Key,
    OAuth,
    Command,
    External,
    Env,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IntegrationMethod {
    pub id: Option<String>,
    pub kind: MethodKind,
    pub label: Option<String>,
    pub command: Vec<String>,
    pub form: Option<Vec<FormField>>,
}

impl IntegrationMethod {
    pub fn key(label: impl Into<String>) -> Self {
        Self {
            id: None,
            kind: MethodKind::Key,
            label: Some(label.into()),
            command: Vec::new(),
            form: None,
        }
    }

    pub fn oauth(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: Some(id.into()),
            kind: MethodKind::OAuth,
            label: Some(label.into()),
            command: Vec::new(),
            form: None,
        }
    }

    pub fn command(id: impl Into<String>, label: impl Into<String>, command: Vec<String>) -> Self {
        Self {
            id: Some(id.into()),
            kind: MethodKind::Command,
            label: Some(label.into()),
            command,
            form: None,
        }
    }

    pub fn external(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: Some(id.into()),
            kind: MethodKind::External,
            label: Some(label.into()),
            command: Vec::new(),
            form: None,
        }
    }

    pub fn env() -> Self {
        Self {
            id: Some("env".to_string()),
            kind: MethodKind::Env,
            label: None,
            command: Vec::new(),
            form: None,
        }
    }

    pub fn label_text(&self) -> &str {
        self.label.as_deref().unwrap_or("API 密钥")
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct IntegrationInfo {
    pub id: String,
    pub name: String,
    pub methods: Vec<IntegrationMethod>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProviderCatalog {
    pub integration: Option<IntegrationInfo>,
    pub methods: Vec<IntegrationMethod>,
}

/// 过滤 `env` 方法并将 API key 排到最后，与 TUI 的顺序一致。
pub fn connect_methods(integration: &IntegrationInfo) -> Vec<IntegrationMethod> {
    let mut methods = integration
        .methods
        .iter()
        .filter(|method| method.kind != MethodKind::Env)
        .cloned()
        .collect::<Vec<_>>();

    methods.sort_by_key(|method| method.kind == MethodKind::Key);
    methods
}

/// 隐藏字段的默认值，以及满足 `when` 条件的默认值，按字段顺序填入。
pub fn provider_form_defaults(fields: Option<&[FormField]>) -> FormAnswer {
    let mut answer = FormAnswer::new();

    for field in fields.unwrap_or(&[]) {
        if field.kind == FormFieldKind::External || !field.hidden {
            continue;
        }

        let Some(default) = field.default.as_ref() else {
            continue;
        };

        let active = field.when.as_ref().map_or(true, |conditions| {
            conditions.iter().all(|condition| {
                let Some(actual) = answer.get(&condition.key) else {
                    return false;
                };
                let equal = match (actual, &condition.value) {
                    (FormValue::Multiple(items), FormValue::Text(value)) => {
                        items.iter().any(|item| item == value)
                    }
                    (left, right) => left == right,
                };

                if condition.op == "eq" {
                    equal
                } else {
                    !equal
                }
            })
        });

        if active {
            answer.insert(field.key.clone(), default.clone());
        }
    }

    answer
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OAuthMode {
    Auto,
    Code,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthorizationTime {
    pub created: i64,
    pub expires: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderAuthorization {
    pub attempt_id: String,
    pub url: String,
    pub instructions: String,
    pub mode: OAuthMode,
    pub time: Option<AuthorizationTime>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandAttempt {
    pub attempt_id: String,
    pub time: Option<AuthorizationTime>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignInKind {
    Key,
    Browser,
    Code,
    Command,
    External,
}

/// 已选方法产生的登录状态，决定对话框的视图。
#[derive(Clone, Debug, PartialEq)]
pub enum ProviderSignIn {
    Key {
        method: IntegrationMethod,
    },
    Browser {
        method: IntegrationMethod,
        authorization: ProviderAuthorization,
        browser_failed: bool,
    },
    Code {
        method: IntegrationMethod,
        authorization: ProviderAuthorization,
    },
    Command {
        method: IntegrationMethod,
        command: CommandAttempt,
        output: String,
    },
    External {
        method: IntegrationMethod,
    },
}

impl ProviderSignIn {
    pub fn kind(&self) -> SignInKind {
        match self {
            Self::Key { .. } => SignInKind::Key,
            Self::Browser { .. } => SignInKind::Browser,
            Self::Code { .. } => SignInKind::Code,
            Self::Command { .. } => SignInKind::Command,
            Self::External { .. } => SignInKind::External,
        }
    }

    pub fn method(&self) -> &IntegrationMethod {
        match self {
            Self::Key { method }
            | Self::Browser { method, .. }
            | Self::Code { method, .. }
            | Self::Command { method, .. }
            | Self::External { method } => method,
        }
    }

    pub fn authorization(&self) -> Option<&ProviderAuthorization> {
        match self {
            Self::Browser { authorization, .. } | Self::Code { authorization, .. } => {
                Some(authorization)
            }
            _ => None,
        }
    }

    pub fn command(&self) -> Option<&CommandAttempt> {
        match self {
            Self::Command { command, .. } => Some(command),
            _ => None,
        }
    }

    pub fn browser_failed(&self) -> bool {
        matches!(self, Self::Browser { browser_failed: true, .. })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntryError {
    Required,
    Rejected { message: String },
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProviderRetry {
    Start,
    Poll { sign_in: ProviderSignIn },
    Refresh { sign_in: ProviderSignIn },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Selection {
    pub attempt: u32,
    pub catalog: ProviderCatalog,
    pub method_index: usize,
    pub answer: Option<FormAnswer>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderConnectStatus {
    Loading,
    Choosing,
    Form,
    Starting,
    Entering,
    Submitting,
    Waiting,
    Refreshing,
    Connected,
    Failed,
    Disposed,
}

impl ProviderConnectStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Loading => "loading",
            Self::Choosing => "choosing",
            Self::Form => "form",
            Self::Starting => "starting",
            Self::Entering => "entering",
            Self::Submitting => "submitting",
            Self::Waiting => "waiting",
            Self::Refreshing => "refreshing",
            Self::Connected => "connected",
            Self::Failed => "failed",
            Self::Disposed => "disposed",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProviderConnectState {
    Loading {
        attempt: u32,
    },
    Choosing {
        attempt: u32,
        catalog: ProviderCatalog,
    },
    Form {
        selection: Selection,
    },
    Starting {
        selection: Selection,
    },
    Entering {
        selection: Selection,
        sign_in: ProviderSignIn,
        error: Option<EntryError>,
    },
    Submitting {
        selection: Selection,
        sign_in: ProviderSignIn,
    },
    Waiting {
        selection: Selection,
        sign_in: ProviderSignIn,
    },
    Refreshing {
        selection: Selection,
        sign_in: ProviderSignIn,
    },
    Connected {
        selection: Selection,
        sign_in: ProviderSignIn,
    },
    Failed {
        selection: Selection,
        error: String,
        retry: ProviderRetry,
    },
    Disposed,
}

impl ProviderConnectState {
    pub fn status(&self) -> ProviderConnectStatus {
        match self {
            Self::Loading { .. } => ProviderConnectStatus::Loading,
            Self::Choosing { .. } => ProviderConnectStatus::Choosing,
            Self::Form { .. } => ProviderConnectStatus::Form,
            Self::Starting { .. } => ProviderConnectStatus::Starting,
            Self::Entering { .. } => ProviderConnectStatus::Entering,
            Self::Submitting { .. } => ProviderConnectStatus::Submitting,
            Self::Waiting { .. } => ProviderConnectStatus::Waiting,
            Self::Refreshing { .. } => ProviderConnectStatus::Refreshing,
            Self::Connected { .. } => ProviderConnectStatus::Connected,
            Self::Failed { .. } => ProviderConnectStatus::Failed,
            Self::Disposed => ProviderConnectStatus::Disposed,
        }
    }

    fn attempt(&self) -> u32 {
        match self {
            Self::Loading { attempt } | Self::Choosing { attempt, .. } => *attempt,
            Self::Form { selection }
            | Self::Starting { selection }
            | Self::Entering { selection, .. }
            | Self::Submitting { selection, .. }
            | Self::Waiting { selection, .. }
            | Self::Refreshing { selection, .. }
            | Self::Connected { selection, .. }
            | Self::Failed { selection, .. } => selection.attempt,
            Self::Disposed => 0,
        }
    }

    fn selection(&self) -> Option<&Selection> {
        match self {
            Self::Form { selection }
            | Self::Starting { selection }
            | Self::Entering { selection, .. }
            | Self::Submitting { selection, .. }
            | Self::Waiting { selection, .. }
            | Self::Refreshing { selection, .. }
            | Self::Connected { selection, .. }
            | Self::Failed { selection, .. } => Some(selection),
            Self::Loading { .. } | Self::Choosing { .. } | Self::Disposed => None,
        }
    }

    fn catalog(&self) -> Option<&ProviderCatalog> {
        match self {
            Self::Choosing { catalog, .. } => Some(catalog),
            _ => self.selection().map(|selection| &selection.catalog),
        }
    }

    fn sign_in(&self) -> Option<&ProviderSignIn> {
        match self {
            Self::Entering { sign_in, .. }
            | Self::Submitting { sign_in, .. }
            | Self::Waiting { sign_in, .. }
            | Self::Refreshing { sign_in, .. }
            | Self::Connected { sign_in, .. } => Some(sign_in),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProviderPollOutcome {
    Pending { output: Option<String> },
    Complete,
    Failed { error: String },
    Unreachable { error: String },
}

impl ProviderPollOutcome {
    fn error(&self) -> String {
        match self {
            Self::Failed { error } | Self::Unreachable { error } => error.clone(),
            _ => String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProviderConnectEvent {
    IntegrationLoaded {
        attempt: u32,
        catalog: ProviderCatalog,
        manual: bool,
    },
    MethodSelected {
        index: usize,
    },
    FormSubmitted {
        answer: FormAnswer,
    },
    EntrySubmitted {
        value: String,
    },
    OauthStarted {
        attempt: u32,
        authorization: ProviderAuthorization,
    },
    CommandStarted {
        attempt: u32,
        command: CommandAttempt,
    },
    ExternalSaved {
        attempt: u32,
    },
    StartFailed {
        attempt: u32,
        error: String,
    },
    BrowserOpen,
    BrowserOpened {
        attempt_id: String,
        opened: bool,
    },
    Polled {
        attempt: u32,
        outcome: ProviderPollOutcome,
    },
    SubmitSucceeded {
        attempt: u32,
    },
    SubmitFailed {
        attempt: u32,
        error: String,
    },
    RefreshSucceeded {
        attempt: u32,
    },
    RefreshFailed {
        attempt: u32,
        error: String,
    },
    Retry,
    Refresh,
    Back,
    Disposed,
}

fn event_attempt(event: &ProviderConnectEvent) -> Option<u32> {
    match event {
        ProviderConnectEvent::IntegrationLoaded { attempt, .. }
        | ProviderConnectEvent::OauthStarted { attempt, .. }
        | ProviderConnectEvent::CommandStarted { attempt, .. }
        | ProviderConnectEvent::ExternalSaved { attempt }
        | ProviderConnectEvent::StartFailed { attempt, .. }
        | ProviderConnectEvent::Polled { attempt, .. }
        | ProviderConnectEvent::SubmitSucceeded { attempt }
        | ProviderConnectEvent::SubmitFailed { attempt, .. }
        | ProviderConnectEvent::RefreshSucceeded { attempt }
        | ProviderConnectEvent::RefreshFailed { attempt, .. } => Some(*attempt),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelTarget {
    Oauth,
    Command,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProviderConnectEffect {
    Load {
        attempt: u32,
    },
    Start {
        attempt: u32,
        method: IntegrationMethod,
        answer: Option<FormAnswer>,
    },
    OpenBrowser {
        attempt_id: String,
        url: String,
    },
    Poll {
        attempt: u32,
        sign_in: ProviderSignIn,
        delay: bool,
    },
    PollStop,
    Cancel {
        target: CancelTarget,
        attempt_id: String,
    },
    Submit {
        attempt: u32,
        sign_in: ProviderSignIn,
        value: String,
        answer: Option<FormAnswer>,
    },
    Refresh {
        attempt: u32,
        method: IntegrationMethod,
    },
    Sync,
    Complete {
        method: IntegrationMethod,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProviderConnectTransition {
    pub state: ProviderConnectState,
    pub effects: Vec<ProviderConnectEffect>,
}

pub fn start_provider_connect() -> ProviderConnectTransition {
    ProviderConnectTransition {
        state: ProviderConnectState::Loading { attempt: 0 },
        effects: vec![ProviderConnectEffect::Load { attempt: 0 }],
    }
}

fn unchanged(
    state: ProviderConnectState,
    effects: Vec<ProviderConnectEffect>,
) -> ProviderConnectTransition {
    ProviderConnectTransition { state, effects }
}

fn selection_at(selection: &Selection, attempt: u32) -> Selection {
    Selection {
        attempt,
        catalog: selection.catalog.clone(),
        method_index: selection.method_index,
        answer: selection.answer.clone(),
    }
}

fn started_here(state: &ProviderConnectState, attempt: u32, kind: MethodKind) -> bool {
    matches!(
        state,
        ProviderConnectState::Starting { selection }
            if selection.attempt == attempt
                && selection
                    .catalog
                    .methods
                    .get(selection.method_index)
                    .is_some_and(|method| method.kind == kind)
    )
}

fn saved_elsewhere(state: &ProviderConnectState, event: &ProviderConnectEvent) -> bool {
    match event {
        ProviderConnectEvent::SubmitSucceeded { attempt } => {
            state.status() != ProviderConnectStatus::Submitting || state.attempt() != *attempt
        }
        ProviderConnectEvent::ExternalSaved { attempt } => {
            !started_here(state, *attempt, MethodKind::External)
        }
        ProviderConnectEvent::Polled {
            attempt,
            outcome: ProviderPollOutcome::Complete,
        } => state.status() != ProviderConnectStatus::Waiting || state.attempt() != *attempt,
        _ => false,
    }
}

fn cleanup(state: &ProviderConnectState) -> Vec<ProviderConnectEffect> {
    let sign_in = match state {
        ProviderConnectState::Failed {
            retry: ProviderRetry::Poll { sign_in },
            ..
        } => Some(sign_in),
        ProviderConnectState::Waiting { sign_in, .. }
        | ProviderConnectState::Entering { sign_in, .. }
        | ProviderConnectState::Submitting { sign_in, .. } => Some(sign_in),
        _ => None,
    };
    let mut effects = Vec::new();

    if matches!(state, ProviderConnectState::Waiting { .. }) {
        effects.push(ProviderConnectEffect::PollStop);
    }

    if let Some(sign_in) = sign_in {
        match sign_in {
            ProviderSignIn::Browser { authorization, .. }
            | ProviderSignIn::Code { authorization, .. } => {
                effects.push(ProviderConnectEffect::Cancel {
                    target: CancelTarget::Oauth,
                    attempt_id: authorization.attempt_id.clone(),
                });
            }
            ProviderSignIn::Command { command, .. } => {
                effects.push(ProviderConnectEffect::Cancel {
                    target: CancelTarget::Command,
                    attempt_id: command.attempt_id.clone(),
                });
            }
            _ => {}
        }
    }

    effects
}

fn select(
    catalog: ProviderCatalog,
    method_index: usize,
    attempt: u32,
    answer: Option<FormAnswer>,
) -> ProviderConnectTransition {
    let Some(method) = catalog.methods.get(method_index).cloned() else {
        return unchanged(
            ProviderConnectState::Choosing { attempt, catalog },
            Vec::new(),
        );
    };
    let form = if method.kind == MethodKind::Command {
        None
    } else {
        method.form.as_deref()
    };

    if answer.is_none()
        && form.is_some_and(|fields| {
            fields.iter().any(|field| {
                field.kind == FormFieldKind::External || !field.hidden
            })
        })
    {
        return unchanged(
            ProviderConnectState::Form {
                selection: Selection {
                    attempt,
                    catalog,
                    method_index,
                    answer: None,
                },
            },
            Vec::new(),
        );
    }

    let mut merged = provider_form_defaults(form);

    if let Some(answer) = answer {
        for (key, value) in answer {
            merged.insert(key, value);
        }
    }

    let answer = if merged.is_empty() {
        None
    } else {
        Some(merged)
    };
    let selection = Selection {
        attempt,
        catalog,
        method_index,
        answer,
    };

    if method.kind == MethodKind::Key {
        return unchanged(
            ProviderConnectState::Entering {
                selection,
                sign_in: ProviderSignIn::Key { method },
                error: None,
            },
            Vec::new(),
        );
    }

    let effect_answer = selection.answer.clone();

    ProviderConnectTransition {
        state: ProviderConnectState::Starting { selection },
        effects: vec![ProviderConnectEffect::Start {
            attempt,
            method,
            answer: effect_answer,
        }],
    }
}

fn poll(state: &ProviderConnectState, sign_in: ProviderSignIn) -> ProviderConnectTransition {
    let Some(selection) = state.selection() else {
        return unchanged(state.clone(), Vec::new());
    };
    let attempt = if state.status() == ProviderConnectStatus::Starting {
        selection.attempt
    } else {
        selection.attempt + 1
    };
    let next_selection = selection_at(selection, attempt);

    ProviderConnectTransition {
        state: ProviderConnectState::Waiting {
            selection: next_selection,
            sign_in: sign_in.clone(),
        },
        effects: vec![ProviderConnectEffect::Poll {
            attempt,
            sign_in,
            delay: false,
        }],
    }
}

fn refresh(state: &ProviderConnectState, sign_in: ProviderSignIn) -> ProviderConnectTransition {
    let Some(selection) = state.selection() else {
        return unchanged(state.clone(), Vec::new());
    };
    let attempt = selection.attempt + 1;
    let method = sign_in.method().clone();

    ProviderConnectTransition {
        state: ProviderConnectState::Refreshing {
            selection: selection_at(selection, attempt),
            sign_in,
        },
        effects: vec![ProviderConnectEffect::Refresh { attempt, method }],
    }
}

fn started(
    state: &ProviderConnectState,
    event: ProviderConnectEvent,
) -> ProviderConnectTransition {
    let Some(selection) = state.selection() else {
        return unchanged(state.clone(), Vec::new());
    };
    let Some(method) = selection
        .catalog
        .methods
        .get(selection.method_index)
        .cloned()
    else {
        return unchanged(state.clone(), Vec::new());
    };

    match event {
        ProviderConnectEvent::StartFailed { error, .. } => unchanged(
            ProviderConnectState::Failed {
                selection: selection_at(selection, selection.attempt),
                error,
                retry: ProviderRetry::Start,
            },
            Vec::new(),
        ),
        ProviderConnectEvent::ExternalSaved { .. } if method.kind == MethodKind::External => {
            refresh(
                state,
                ProviderSignIn::External {
                    method: method.clone(),
                },
            )
        }
        ProviderConnectEvent::CommandStarted { command, .. }
            if method.kind == MethodKind::Command =>
        {
            poll(
                state,
                ProviderSignIn::Command {
                    method,
                    command,
                    output: String::new(),
                },
            )
        }
        ProviderConnectEvent::OauthStarted { authorization, .. }
            if method.kind == MethodKind::OAuth =>
        {
            let open = ProviderConnectEffect::OpenBrowser {
                attempt_id: authorization.attempt_id.clone(),
                url: authorization.url.clone(),
            };

            if authorization.mode == OAuthMode::Code {
                return ProviderConnectTransition {
                    state: ProviderConnectState::Entering {
                        selection: selection_at(selection, selection.attempt),
                        sign_in: ProviderSignIn::Code {
                            method,
                            authorization,
                        },
                        error: None,
                    },
                    effects: vec![open],
                };
            }

            let next = poll(
                state,
                ProviderSignIn::Browser {
                    method,
                    authorization,
                    browser_failed: false,
                },
            );
            let mut effects = vec![open];
            effects.extend(next.effects);

            ProviderConnectTransition {
                state: next.state,
                effects,
            }
        }
        _ => unchanged(state.clone(), Vec::new()),
    }
}

fn polled(
    state: &ProviderConnectState,
    event: ProviderConnectEvent,
) -> ProviderConnectTransition {
    let ProviderConnectState::Waiting {
        selection,
        sign_in,
    } = state
    else {
        return unchanged(state.clone(), Vec::new());
    };

    let ProviderConnectEvent::Polled { outcome, .. } = event else {
        return unchanged(state.clone(), Vec::new());
    };

    match outcome {
        ProviderPollOutcome::Complete => refresh(state, sign_in.clone()),
        ProviderPollOutcome::Pending { output } => {
            let next_sign_in = match sign_in {
                ProviderSignIn::Command {
                    method, command, ..
                } => ProviderSignIn::Command {
                    method: method.clone(),
                    command: command.clone(),
                    output: output.unwrap_or_default(),
                },
                _ => sign_in.clone(),
            };
            let attempt = selection.attempt;

            ProviderConnectTransition {
                state: ProviderConnectState::Waiting {
                    selection: selection.clone(),
                    sign_in: next_sign_in.clone(),
                },
                effects: vec![ProviderConnectEffect::Poll {
                    attempt,
                    sign_in: next_sign_in,
                    delay: true,
                }],
            }
        }
        outcome @ (ProviderPollOutcome::Failed { .. }
        | ProviderPollOutcome::Unreachable { .. }) => {
            let retry = if matches!(outcome, ProviderPollOutcome::Unreachable { .. })
                && sign_in.kind() == SignInKind::Browser
            {
                ProviderRetry::Poll {
                    sign_in: sign_in.clone(),
                }
            } else {
                ProviderRetry::Start
            };

            unchanged(
                ProviderConnectState::Failed {
                    selection: selection_at(selection, selection.attempt),
                    error: outcome.error(),
                    retry,
                },
                Vec::new(),
            )
        }
    }
}

pub fn transition_provider_connect(
    state: &ProviderConnectState,
    event: ProviderConnectEvent,
) -> ProviderConnectTransition {
    // 对话框已经离开原步骤后才到达的服务端登录尝试需要立刻取消。
    if let ProviderConnectEvent::OauthStarted {
        attempt,
        authorization,
    } = &event
    {
        if !started_here(state, *attempt, MethodKind::OAuth) {
            return unchanged(
                state.clone(),
                vec![ProviderConnectEffect::Cancel {
                    target: CancelTarget::Oauth,
                    attempt_id: authorization.attempt_id.clone(),
                }],
            );
        }
    }

    if let ProviderConnectEvent::CommandStarted { attempt, command } = &event {
        if !started_here(state, *attempt, MethodKind::Command) {
            return unchanged(
                state.clone(),
                vec![ProviderConnectEffect::Cancel {
                    target: CancelTarget::Command,
                    attempt_id: command.attempt_id.clone(),
                }],
            );
        }
    }

    // Back 不会撤销服务端已经受理的请求：迟到的成功只刷新目录，不改变对话框。
    if saved_elsewhere(state, &event) {
        return unchanged(state.clone(), vec![ProviderConnectEffect::Sync]);
    }

    if matches!(state, ProviderConnectState::Disposed) {
        return unchanged(state.clone(), Vec::new());
    }

    if matches!(event, ProviderConnectEvent::Disposed) {
        return ProviderConnectTransition {
            state: ProviderConnectState::Disposed,
            effects: cleanup(state),
        };
    }

    if let Some(attempt) = event_attempt(&event) {
        if attempt != state.attempt() {
            return unchanged(state.clone(), Vec::new());
        }
    }

    if let ProviderConnectState::Loading { attempt } = state {
        return match event {
            ProviderConnectEvent::IntegrationLoaded {
                catalog, manual, ..
            } => {
                if !manual && catalog.methods.len() == 1 {
                    select(catalog, 0, attempt + 1, None)
                } else {
                    unchanged(
                        ProviderConnectState::Choosing {
                            attempt: *attempt,
                            catalog,
                        },
                        Vec::new(),
                    )
                }
            }
            _ => unchanged(state.clone(), Vec::new()),
        };
    }

    if let ProviderConnectEvent::MethodSelected { index } = event {
        let Some(catalog) = state.catalog() else {
            return unchanged(state.clone(), Vec::new());
        };

        if catalog.methods.get(index).is_none() {
            return unchanged(state.clone(), Vec::new());
        }

        let next = select(catalog.clone(), index, state.attempt() + 1, None);
        let mut effects = cleanup(state);
        effects.extend(next.effects);

        return ProviderConnectTransition {
            state: next.state,
            effects,
        };
    }

    if matches!(state, ProviderConnectState::Choosing { .. }) {
        return unchanged(state.clone(), Vec::new());
    }

    if matches!(event, ProviderConnectEvent::Back) {
        let Some(catalog) = state.catalog() else {
            return unchanged(state.clone(), Vec::new());
        };

        return ProviderConnectTransition {
            state: ProviderConnectState::Choosing {
                attempt: state.attempt() + 1,
                catalog: catalog.clone(),
            },
            effects: cleanup(state),
        };
    }

    if matches!(event, ProviderConnectEvent::BrowserOpen) {
        let sign_in = state.sign_in();

        if !matches!(
            sign_in,
            Some(ProviderSignIn::Browser { .. } | ProviderSignIn::Code { .. })
        ) {
            return unchanged(state.clone(), Vec::new());
        }

        let Some(authorization) = sign_in.and_then(ProviderSignIn::authorization) else {
            return unchanged(state.clone(), Vec::new());
        };

        return unchanged(
            state.clone(),
            vec![ProviderConnectEffect::OpenBrowser {
                attempt_id: authorization.attempt_id.clone(),
                url: authorization.url.clone(),
            }],
        );
    }

    if let ProviderConnectEvent::BrowserOpened {
        attempt_id,
        opened,
    } = &event
    {
        let updated = match state {
            ProviderConnectState::Waiting {
                selection,
                sign_in: ProviderSignIn::Browser { method, authorization, .. },
            }
            | ProviderConnectState::Refreshing {
                selection,
                sign_in: ProviderSignIn::Browser { method, authorization, .. },
            }
            | ProviderConnectState::Connected {
                selection,
                sign_in: ProviderSignIn::Browser { method, authorization, .. },
            } if authorization.attempt_id == *attempt_id => {
                let next_sign_in = ProviderSignIn::Browser {
                    method: method.clone(),
                    authorization: authorization.clone(),
                    browser_failed: !opened,
                };

                match state {
                    ProviderConnectState::Waiting { .. } => ProviderConnectState::Waiting {
                        selection: selection.clone(),
                        sign_in: next_sign_in,
                    },
                    ProviderConnectState::Refreshing { .. } => {
                        ProviderConnectState::Refreshing {
                            selection: selection.clone(),
                            sign_in: next_sign_in,
                        }
                    }
                    ProviderConnectState::Connected { .. } => ProviderConnectState::Connected {
                        selection: selection.clone(),
                        sign_in: next_sign_in,
                    },
                    _ => state.clone(),
                }
            }
            _ => state.clone(),
        };

        return unchanged(updated, Vec::new());
    }

    if let ProviderConnectState::Form { selection } = state {
        return match event {
            ProviderConnectEvent::FormSubmitted { answer } => select(
                selection.catalog.clone(),
                selection.method_index,
                selection.attempt + 1,
                Some(answer),
            ),
            _ => unchanged(state.clone(), Vec::new()),
        };
    }

    if matches!(state, ProviderConnectState::Starting { .. }) {
        return started(state, event);
    }

    if let ProviderConnectState::Entering { selection, sign_in, .. } = state {
        let ProviderConnectEvent::EntrySubmitted { value } = event else {
            return unchanged(state.clone(), Vec::new());
        };

        if value.trim().is_empty() {
            return unchanged(
                ProviderConnectState::Entering {
                    selection: selection.clone(),
                    sign_in: sign_in.clone(),
                    error: Some(EntryError::Required),
                },
                Vec::new(),
            );
        }

        let attempt = selection.attempt + 1;

        return ProviderConnectTransition {
            state: ProviderConnectState::Submitting {
                selection: selection_at(selection, attempt),
                sign_in: sign_in.clone(),
            },
            effects: vec![ProviderConnectEffect::Submit {
                attempt,
                sign_in: sign_in.clone(),
                value,
                answer: selection.answer.clone(),
            }],
        };
    }

    if let ProviderConnectState::Submitting { selection, sign_in } = state {
        return match event {
            ProviderConnectEvent::SubmitSucceeded { .. } => refresh(state, sign_in.clone()),
            ProviderConnectEvent::SubmitFailed { error, .. } => unchanged(
                ProviderConnectState::Entering {
                    selection: selection_at(selection, selection.attempt),
                    sign_in: sign_in.clone(),
                    error: Some(EntryError::Rejected { message: error }),
                },
                Vec::new(),
            ),
            _ => unchanged(state.clone(), Vec::new()),
        };
    }

    if matches!(state, ProviderConnectState::Waiting { .. }) {
        return polled(state, event);
    }

    if let ProviderConnectState::Refreshing { selection, sign_in } = state {
        return match event {
            ProviderConnectEvent::RefreshSucceeded { .. } => ProviderConnectTransition {
                state: ProviderConnectState::Connected {
                    selection: selection_at(selection, selection.attempt),
                    sign_in: sign_in.clone(),
                },
                effects: vec![ProviderConnectEffect::Complete {
                    method: sign_in.method().clone(),
                }],
            },
            ProviderConnectEvent::RefreshFailed { error, .. } => unchanged(
                ProviderConnectState::Failed {
                    selection: selection_at(selection, selection.attempt),
                    error,
                    retry: ProviderRetry::Refresh {
                        sign_in: sign_in.clone(),
                    },
                },
                Vec::new(),
            ),
            _ => unchanged(state.clone(), Vec::new()),
        };
    }

    if matches!(state, ProviderConnectState::Connected { .. }) {
        return match (&event, state.sign_in()) {
            (ProviderConnectEvent::Refresh, Some(sign_in)) => refresh(state, sign_in.clone()),
            _ => unchanged(state.clone(), Vec::new()),
        };
    }

    if let ProviderConnectState::Failed {
        selection, retry, ..
    } = state
    {
        if !matches!(event, ProviderConnectEvent::Retry) {
            return unchanged(state.clone(), Vec::new());
        }

        return match retry {
            ProviderRetry::Refresh { sign_in } => refresh(state, sign_in.clone()),
            ProviderRetry::Poll { sign_in } => poll(state, sign_in.clone()),
            ProviderRetry::Start => select(
                selection.catalog.clone(),
                selection.method_index,
                selection.attempt + 1,
                Some(selection.answer.clone().unwrap_or_default()),
            ),
        };
    }

    unchanged(state.clone(), Vec::new())
}

// ---------------------------------------------------------------------------
// 视图选择
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderConnectScreen {
    Busy,
    Methods,
    EnvironmentOnly,
    Form,
    Failed,
    Key,
    Code,
    Browser,
    Command,
}

impl ProviderConnectScreen {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Methods => "methods",
            Self::EnvironmentOnly => "environment-only",
            Self::Form => "form",
            Self::Failed => "failed",
            Self::Key => "key",
            Self::Code => "code",
            Self::Browser => "browser",
            Self::Command => "command",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProviderConnectView {
    pub status: ProviderConnectStatus,
    pub screen: ProviderConnectScreen,
    pub integration: Option<IntegrationInfo>,
    pub methods: Vec<IntegrationMethod>,
    pub method_index: Option<usize>,
    pub method: Option<IntegrationMethod>,
    pub authorization: Option<ProviderAuthorization>,
    pub browser_failed: bool,
    pub command_output: String,
    pub entry_error: Option<EntryError>,
    pub submitting: bool,
    pub error: Option<String>,
    pub authorizing: bool,
}

fn screen_of(state: &ProviderConnectState) -> ProviderConnectScreen {
    match state {
        ProviderConnectState::Choosing { catalog, .. } => {
            if catalog.methods.is_empty() {
                ProviderConnectScreen::EnvironmentOnly
            } else {
                ProviderConnectScreen::Methods
            }
        }
        ProviderConnectState::Form { .. } => ProviderConnectScreen::Form,
        ProviderConnectState::Failed { .. } => ProviderConnectScreen::Failed,
        _ => match state.sign_in() {
            Some(sign_in) => match sign_in.kind() {
                SignInKind::Key => ProviderConnectScreen::Key,
                SignInKind::Code => ProviderConnectScreen::Code,
                SignInKind::Browser => ProviderConnectScreen::Browser,
                SignInKind::Command => ProviderConnectScreen::Command,
                SignInKind::External => ProviderConnectScreen::Busy,
            },
            None => ProviderConnectScreen::Busy,
        },
    }
}

pub fn select_provider_connect_view(state: &ProviderConnectState) -> ProviderConnectView {
    let catalog = state.catalog();
    let sign_in = state.sign_in();
    let authorization = sign_in.and_then(ProviderSignIn::authorization).cloned();
    let method_index = state.selection().map(|selection| selection.method_index);
    let methods = catalog.map_or_else(Vec::new, |catalog| catalog.methods.clone());
    let method = method_index.and_then(|index| methods.get(index).cloned());
    let browser_failed = sign_in.is_some_and(ProviderSignIn::browser_failed);
    let command_output = match sign_in {
        Some(ProviderSignIn::Command { output, .. }) => output.clone(),
        _ => String::new(),
    };
    let entry_error = match state {
        ProviderConnectState::Entering { error, .. } => error.clone(),
        _ => None,
    };
    let status = state.status();

    ProviderConnectView {
        status,
        screen: screen_of(state),
        integration: catalog.and_then(|catalog| catalog.integration.clone()),
        methods,
        method_index,
        method,
        authorization: authorization.clone(),
        browser_failed,
        command_output,
        entry_error,
        submitting: matches!(
            status,
            ProviderConnectStatus::Submitting | ProviderConnectStatus::Refreshing
        ),
        error: match state {
            ProviderConnectState::Failed { error, .. } => Some(error.clone()),
            _ => None,
        },
        authorizing: authorization.is_some()
            && matches!(
                status,
                ProviderConnectStatus::Waiting
                    | ProviderConnectStatus::Entering
                    | ProviderConnectStatus::Submitting
                    | ProviderConnectStatus::Refreshing
            ),
    }
}

// ---------------------------------------------------------------------------
// GPUI 连接对话框
// ---------------------------------------------------------------------------

pub struct ConnectDialog {
    provider_id: String,
    provider_name: String,
    state: ProviderConnectState,
    entry_value: String,
    entry_focus: FocusHandle,
}

impl ConnectDialog {
    /// 以已加载的目录打开对话框；`manual` 让方法列表等待用户选择，避免自动进入登录步骤。
    pub fn new(
        cx: &mut Context<Self>,
        provider_id: impl Into<String>,
        catalog: ProviderCatalog,
    ) -> Self {
        let provider_id = provider_id.into();
        let provider_name = catalog
            .integration
            .as_ref()
            .map(|integration| integration.name.clone())
            .unwrap_or_else(|| provider_id.clone());
        let initial = start_provider_connect();
        let transition = transition_provider_connect(
            &initial.state,
            ProviderConnectEvent::IntegrationLoaded {
                attempt: 0,
                catalog,
                manual: true,
            },
        );

        Self {
            provider_id,
            provider_name,
            state: transition.state,
            entry_value: String::new(),
            entry_focus: cx.focus_handle(),
        }
    }

    pub fn demo(cx: &mut Context<Self>) -> Self {
        let integration = IntegrationInfo {
            id: "openai".to_string(),
            name: "OpenAI".to_string(),
            methods: vec![
                IntegrationMethod::oauth("oauth", "使用浏览器登录"),
                IntegrationMethod::key("API 密钥"),
            ],
        };
        let catalog = ProviderCatalog {
            integration: Some(integration.clone()),
            methods: connect_methods(&integration),
        };

        Self::new(cx, "openai", catalog)
    }

    pub fn provider_id(&self) -> &str {
        &self.provider_id
    }

    pub fn provider_name(&self) -> &str {
        &self.provider_name
    }

    pub fn state(&self) -> &ProviderConnectState {
        &self.state
    }

    pub fn view(&self) -> ProviderConnectView {
        select_provider_connect_view(&self.state)
    }

    pub fn dispatch(
        &mut self,
        event: ProviderConnectEvent,
        cx: &mut Context<Self>,
    ) -> Vec<ProviderConnectEffect> {
        let transition = transition_provider_connect(&self.state, event);
        self.state = transition.state;
        cx.notify();
        transition.effects
    }

    pub fn select(&mut self, index: usize, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::MethodSelected { index }, cx)
    }

    pub fn submit_entry(
        &mut self,
        value: String,
        cx: &mut Context<Self>,
    ) -> Vec<ProviderConnectEffect> {
        self.entry_value.clear();
        self.dispatch(ProviderConnectEvent::EntrySubmitted { value }, cx)
    }

    pub fn open_browser(&mut self, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::BrowserOpen, cx)
    }

    pub fn retry(&mut self, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::Retry, cx)
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::Refresh, cx)
    }

    pub fn back(&mut self, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::Back, cx)
    }

    pub fn dispose(&mut self, cx: &mut Context<Self>) -> Vec<ProviderConnectEffect> {
        self.dispatch(ProviderConnectEvent::Disposed, cx)
    }
}

impl Render for ConnectDialog {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let view = self.view();
        let title = format!("连接 {}", self.provider_name);
        let mut body = div().flex().flex_col().gap(px(12.));

        match view.screen {
            ProviderConnectScreen::Methods => {
                body = body.child(
                    div()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_secondary)
                        .child("选择登录方式"),
                );

                for (index, method) in view.methods.iter().enumerate() {
                    let label = method.label_text().to_string();
                    let on_click = cx.listener(move |this, _: &ClickEvent, _, cx| {
                        this.select(index, cx);
                    });

                    body = body.child(
                        div()
                            .id(SharedString::from(format!("provider-method-{index}")))
                            .h(px(36.))
                            .px(px(12.))
                            .flex()
                            .items_center()
                            .rounded(theme.layout.menu_item_radius)
                            .text_size(px(13.))
                            .text_color(theme.colors.text_base)
                            .cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_click)
                            .child(label),
                    );
                }
            }
            ProviderConnectScreen::EnvironmentOnly => {
                body = body.child(
                    div()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_secondary)
                        .child("该提供商仅支持通过环境变量配置。"),
                );
            }
            ProviderConnectScreen::Busy => {
                body = body.child(
                    div()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_secondary)
                        .child("正在连接…"),
                );
            }
            ProviderConnectScreen::Failed => {
                let error = view.error.clone().unwrap_or_default();
                let on_retry = cx.listener(|this, _: &ClickEvent, _, cx| {
                    this.retry(cx);
                });

                body = body
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_base)
                            .child(format!("连接失败：{error}")),
                    )
                    .child(action_button(
                        &theme,
                        "provider-retry",
                        "重试",
                        on_retry,
                    ));
            }
            ProviderConnectScreen::Form => {
                let method = view.method.clone();
                let fields = method
                    .and_then(|method| method.form)
                    .unwrap_or_default();
                let title = fields
                    .iter()
                    .find(|field| !field.hidden)
                    .and_then(|field| field.title.clone().or_else(|| Some(field.key.clone())))
                    .unwrap_or_else(|| "填写配置".to_string());
                let answer = provider_form_defaults(Some(&fields));
                let on_next = cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.dispatch(ProviderConnectEvent::FormSubmitted { answer: answer.clone() }, cx);
                });

                body = body
                    .child(
                        div()
                            .text_size(px(14.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(title),
                    )
                    .child(action_button(&theme, "provider-form-next", "继续", on_next));
            }
            ProviderConnectScreen::Key => {
                body = body
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_secondary)
                            .child(format!(
                                "输入 {} 的 API 密钥。",
                                self.provider_name
                            )),
                    )
                    .child(self.entry_input(&theme, "API 密钥", view.submitting, cx))
                    .when_some(entry_error_label(&view.entry_error, false), |el, message| {
                        el.child(
                            div()
                                .text_size(px(12.))
                                .text_color(theme.colors.text_secondary)
                                .child(message),
                        )
                    })
                    .child(self.submit_button(&theme, "继续", view.submitting, cx));
            }
            ProviderConnectScreen::Code => {
                let method_label = view
                    .method
                    .as_ref()
                    .map_or_else(|| "OAuth".to_string(), |method| method.label_text().to_string());
                let on_open = cx.listener(|this, _: &ClickEvent, _, cx| {
                    this.open_browser(cx);
                });

                body = body
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_secondary)
                            .child(format!(
                                "在浏览器完成 {} 登录后，粘贴授权码。",
                                self.provider_name
                            )),
                    )
                    .child(action_button(&theme, "provider-open-browser", "打开浏览器", on_open))
                    .child(self.entry_input(&theme, &method_label, view.submitting, cx))
                    .when_some(entry_error_label(&view.entry_error, true), |el, message| {
                        el.child(
                            div()
                                .text_size(px(12.))
                                .text_color(theme.colors.text_secondary)
                                .child(message),
                        )
                    })
                    .child(self.submit_button(&theme, "提交授权码", view.submitting, cx));
            }
            ProviderConnectScreen::Browser => {
                let on_open = cx.listener(|this, _: &ClickEvent, _, cx| {
                    this.open_browser(cx);
                });
                let status = if view.browser_failed {
                    "浏览器未能打开，请手动复制链接或重新打开。"
                } else {
                    "正在等待浏览器完成登录…"
                };
                let code = view.authorization.as_ref().and_then(authorization_code);

                body = body
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_secondary)
                            .child(format!("在浏览器中完成 {} 的登录。", self.provider_name)),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_base)
                            .child(status),
                    )
                    .when_some(code, |el, code| {
                        el.child(
                            div()
                                .p(px(8.))
                                .rounded(theme.layout.menu_item_radius)
                                .bg(theme.colors.active_bg)
                                .text_size(px(13.))
                                .child(code),
                        )
                    })
                    .child(action_button(&theme, "provider-open-browser", "打开浏览器", on_open));
            }
            ProviderConnectScreen::Command => {
                let output = view.command_output.trim().to_string();

                body = body
                    .when(!output.is_empty(), |el| {
                        el.child(
                            div()
                                .p(px(8.))
                                .rounded(theme.layout.menu_item_radius)
                                .bg(theme.colors.active_bg)
                                .text_size(px(12.))
                                .child(output),
                        )
                    })
                    .child(
                        div()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_secondary)
                            .child("等待命令行登录完成…"),
                    );
            }
        }

        let can_back = view.method_index.is_some()
            && view.status != ProviderConnectStatus::Connected
            && view.screen != ProviderConnectScreen::Methods;
        let on_back = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.back(cx);
        });

        let footer = div()
            .flex()
            .flex_row()
            .justify_between()
            .items_center()
            .pt(px(4.))
            .when(can_back, |el| {
                el.child(ghost_button(&theme, "provider-back", "返回", on_back))
            })
            .when(!can_back, |el| el.child(div()));

        div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(
                div()
                    .w(px(480.))
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .p(px(20.))
                    .rounded(theme.layout.menu_radius)
                    .bg(theme.colors.menu_bg)
                    .border(px(1.))
                    .border_color(theme.colors.menu_border)
                    .shadow(theme.menu_shadow())
                    .child(
                        div()
                            .text_size(px(15.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(title),
                    )
                    .child(body)
                    .child(footer),
            )
    }
}

impl ConnectDialog {
    fn entry_input(
        &self,
        theme: &Theme,
        placeholder: &str,
        read_only: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let on_key = cx.listener(|this, event: &KeyDownEvent, _, cx| {
            if this.view().submitting {
                return;
            }

            let key = event.keystroke.key.to_lowercase();

            if key == "backspace" {
                if this.entry_value.pop().is_some() {
                    cx.notify();
                }
                return;
            }

            if key == "enter" {
                let value = this.entry_value.clone();
                this.submit_entry(value, cx);
                return;
            }

            if let Some(ch) = event.keystroke.key_char.as_deref() {
                if !ch.is_empty() && !ch.chars().any(|c| c.is_control()) {
                    this.entry_value.push_str(ch);
                    cx.notify();
                }
            }
        });
        let on_focus = cx.listener(|this, _: &ClickEvent, window, cx| {
            window.focus(&this.entry_focus, cx);
        });
        let empty = self.entry_value.is_empty();
        let text = if empty {
            placeholder.to_string()
        } else {
            self.entry_value.clone()
        };

        div()
            .id("provider-entry")
            .h(px(32.))
            .px(px(10.))
            .flex()
            .items_center()
            .rounded(theme.layout.menu_item_radius)
            .border(px(1.))
            .border_color(theme.colors.hairline)
            .bg(theme.colors.raised_bg)
            .text_size(px(13.))
            .text_color(if empty {
                theme.colors.text_muted
            } else {
                theme.colors.text_base
            })
            .when(!read_only, |el| {
                el.track_focus(&self.entry_focus)
                    .on_key_down(on_key)
                    .on_click(on_focus)
            })
            .child(text)
    }

    fn submit_button(
        &self,
        theme: &Theme,
        label: &'static str,
        submitting: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let on_click = cx.listener(|this, _: &ClickEvent, _, cx| {
            let value = this.entry_value.clone();
            this.submit_entry(value, cx);
        });
        let button = action_button(theme, "provider-submit", label, on_click);

        if submitting {
            button.opacity(0.4)
        } else {
            button
        }
    }
}

fn entry_error_label(error: &Option<EntryError>, code: bool) -> Option<String> {
    match error {
        Some(EntryError::Rejected { message }) => Some(message.clone()),
        Some(EntryError::Required) => Some(if code {
            "请输入授权码。".to_string()
        } else {
            "请输入 API 密钥。".to_string()
        }),
        None => None,
    }
}

fn authorization_code(authorization: &ProviderAuthorization) -> Option<String> {
    if let Some(index) = authorization.url.find("user_code=") {
        let value = &authorization.url[index + "user_code=".len()..];
        let value = value.split('&').next().unwrap_or(value);

        if !value.is_empty() {
            return Some(value.to_string());
        }
    }

    let instructions = authorization.instructions.trim();

    if instructions.is_empty() {
        return None;
    }

    if let Some((_, tail)) = instructions.rsplit_once(':') {
        let tail = tail.trim();

        if !tail.is_empty() {
            return Some(tail.to_string());
        }
    }

    Some(instructions.to_string())
}

fn action_button(
    theme: &Theme,
    id: &'static str,
    label: &'static str,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(30.))
        .px(px(12.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(theme.layout.menu_item_radius)
        .bg(theme.colors.accent)
        .text_color(theme.colors.main_bg)
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .cursor_pointer()
        .hover(|style| style.opacity(0.9))
        .on_click(on_click)
        .child(label)
}

fn ghost_button(
    theme: &Theme,
    id: &'static str,
    label: &'static str,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(28.))
        .px(px(10.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(theme.layout.menu_item_radius)
        .text_color(theme.colors.text_secondary)
        .text_size(px(12.))
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        .on_click(on_click)
        .child(label)
}

use gpui::SharedString;

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> IntegrationMethod {
        IntegrationMethod::key("API 密钥")
    }

    fn oauth() -> IntegrationMethod {
        IntegrationMethod::oauth("oauth", "Sign in")
    }

    fn command() -> IntegrationMethod {
        IntegrationMethod::command("cli", "CLI", vec!["login".to_string()])
    }

    fn authorization(mode: OAuthMode, attempt_id: &str) -> ProviderAuthorization {
        ProviderAuthorization {
            attempt_id: attempt_id.to_string(),
            url: format!("https://auth.example.test/{attempt_id}"),
            instructions: String::new(),
            mode,
            time: Some(AuthorizationTime {
                created: 0,
                expires: 1,
            }),
        }
    }

    fn loaded(methods: Vec<IntegrationMethod>, manual: bool) -> ProviderConnectEvent {
        ProviderConnectEvent::IntegrationLoaded {
            attempt: 0,
            catalog: ProviderCatalog {
                integration: None,
                methods,
            },
            manual,
        }
    }

    fn replay(
        events: Vec<ProviderConnectEvent>,
        from: ProviderConnectState,
    ) -> ProviderConnectTransition {
        events
            .into_iter()
            .fold(
                ProviderConnectTransition {
                    state: from,
                    effects: Vec::new(),
                },
                |result, event| transition_provider_connect(&result.state, event),
            )
    }

    fn submitting_key() -> (ProviderConnectState, u32) {
        let result = replay(
            vec![
                loaded(vec![key()], false),
                ProviderConnectEvent::EntrySubmitted {
                    value: "sk-1".to_string(),
                },
            ],
            start_provider_connect().state,
        );
        let attempt = result
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Submit { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 submit 效果");

        (result.state, attempt)
    }

    fn entering_code() -> ProviderConnectState {
        let started = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = started
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 start 效果");

        replay(
            vec![ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Code, "att_1"),
            }],
            started.state,
        )
        .state
    }

    fn submitting_code() -> (ProviderConnectState, u32) {
        let result = replay(
            vec![ProviderConnectEvent::EntrySubmitted {
                value: "123456".to_string(),
            }],
            entering_code(),
        );
        let attempt = result
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Submit { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 submit 效果");

        (result.state, attempt)
    }

    #[test]
    fn connect_methods_filters_env_and_sorts_key_last() {
        let integration = IntegrationInfo {
            id: "openai".to_string(),
            name: "OpenAI".to_string(),
            methods: vec![
                IntegrationMethod::key("API 密钥"),
                IntegrationMethod::env(),
                oauth(),
                command(),
            ],
        };
        let methods = connect_methods(&integration);

        assert_eq!(
            methods.iter().map(|m| m.kind).collect::<Vec<_>>(),
            vec![MethodKind::OAuth, MethodKind::Command, MethodKind::Key]
        );
    }

    #[test]
    fn form_defaults_respect_hidden_external_and_when_conditions() {
        let mut hidden_default = FormField::text("region");
        hidden_default.hidden = true;
        hidden_default.default = Some(FormValue::Text("us".to_string()));

        let mut visible_default = FormField::text("visible");
        visible_default.default = Some(FormValue::Text("no".to_string()));

        let mut external = FormField::text("ext");
        external.kind = FormFieldKind::External;
        external.hidden = true;
        external.default = Some(FormValue::Text("x".to_string()));

        let mut conditional = FormField::text("detail");
        conditional.hidden = true;
        conditional.default = Some(FormValue::Text("on".to_string()));
        conditional.when = Some(vec![FormCondition {
            key: "region".to_string(),
            op: "eq".to_string(),
            value: FormValue::Text("us".to_string()),
        }]);

        let mut not_equal = FormField::text("other");
        not_equal.hidden = true;
        not_equal.default = Some(FormValue::Text("yes".to_string()));
        not_equal.when = Some(vec![FormCondition {
            key: "region".to_string(),
            op: "ne".to_string(),
            value: FormValue::Text("us".to_string()),
        }]);

        let answer = provider_form_defaults(Some(&[hidden_default, visible_default, external, conditional, not_equal]));

        assert_eq!(answer.len(), 2);
        assert_eq!(answer.get("region"), Some(&FormValue::Text("us".to_string())));
        assert_eq!(answer.get("detail"), Some(&FormValue::Text("on".to_string())));
    }

    #[test]
    fn late_key_submit_result_only_reloads_catalog_for_back_and_dispose() {
        for (leave, status) in [
            (ProviderConnectEvent::Back, ProviderConnectStatus::Choosing),
            (ProviderConnectEvent::Disposed, ProviderConnectStatus::Disposed),
        ] {
            let (sent, attempt) = submitting_key();
            assert_eq!(select_provider_connect_view(&sent).screen, ProviderConnectScreen::Key);
            assert!(select_provider_connect_view(&sent).submitting);

            let left = transition_provider_connect(&sent, leave);
            assert_eq!(left.state.status(), status);

            let succeeded = transition_provider_connect(
                &left.state,
                ProviderConnectEvent::SubmitSucceeded { attempt },
            );
            assert_eq!(succeeded.state, left.state);
            assert_eq!(succeeded.effects, vec![ProviderConnectEffect::Sync]);

            let failed = transition_provider_connect(
                &left.state,
                ProviderConnectEvent::SubmitFailed {
                    attempt,
                    error: "x".to_string(),
                },
            );
            assert_eq!(failed.state, left.state);
            assert!(failed.effects.is_empty());
        }
    }

    #[test]
    fn abandoned_request_does_not_settle_next_request_for_same_method() {
        let (first_state, first_attempt) = submitting_key();
        let second = replay(
            vec![
                ProviderConnectEvent::Back,
                ProviderConnectEvent::MethodSelected { index: 0 },
                ProviderConnectEvent::EntrySubmitted {
                    value: "sk-2".to_string(),
                },
            ],
            first_state,
        );
        assert_eq!(second.state.status(), ProviderConnectStatus::Submitting);

        let late_success = transition_provider_connect(
            &second.state,
            ProviderConnectEvent::SubmitSucceeded {
                attempt: first_attempt,
            },
        );
        assert_eq!(late_success.state, second.state);
        assert_eq!(late_success.effects, vec![ProviderConnectEffect::Sync]);

        let late_failure = transition_provider_connect(
            &second.state,
            ProviderConnectEvent::SubmitFailed {
                attempt: first_attempt,
                error: "late".to_string(),
            },
        );
        assert_eq!(late_failure.state, second.state);
        assert!(late_failure.effects.is_empty());
    }

    #[test]
    fn rejected_key_shows_error_and_accepts_next_submit() {
        let (sent, attempt) = submitting_key();
        let ignored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::EntrySubmitted {
                value: "sk-2".to_string(),
            },
        );
        assert_eq!(ignored.state, sent);
        assert!(ignored.effects.is_empty());

        let rejected = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitFailed {
                attempt,
                error: "Invalid API key".to_string(),
            },
        );
        assert!(rejected.effects.is_empty());
        let view = select_provider_connect_view(&rejected.state);
        assert_eq!(view.screen, ProviderConnectScreen::Key);
        assert!(!view.submitting);
        assert_eq!(
            view.entry_error,
            Some(EntryError::Rejected {
                message: "Invalid API key".to_string()
            })
        );

        let retried = transition_provider_connect(
            &rejected.state,
            ProviderConnectEvent::EntrySubmitted {
                value: "sk-2".to_string(),
            },
        );
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Submit { value, .. }] if value == "sk-2"
        ));
    }

    #[test]
    fn successful_key_refreshes_catalog_before_reporting_connection() {
        let (sent, attempt) = submitting_key();
        let stored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        let refresh_attempt = stored
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Refresh { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 refresh 效果");
        assert_eq!(stored.state.status(), ProviderConnectStatus::Refreshing);

        let done = transition_provider_connect(
            &stored.state,
            ProviderConnectEvent::RefreshSucceeded {
                attempt: refresh_attempt,
            },
        );
        assert_eq!(done.state.status(), ProviderConnectStatus::Connected);
        assert_eq!(
            done.effects,
            vec![ProviderConnectEffect::Complete { method: key() }]
        );
    }

    #[test]
    fn back_during_code_request_cancels_oauth_and_ignores_late_result() {
        let (sent, attempt) = submitting_code();
        let back = transition_provider_connect(&sent, ProviderConnectEvent::Back);
        assert_eq!(back.state.status(), ProviderConnectStatus::Choosing);
        assert_eq!(
            back.effects,
            vec![ProviderConnectEffect::Cancel {
                target: CancelTarget::Oauth,
                attempt_id: "att_1".to_string(),
            }]
        );

        let late = transition_provider_connect(
            &back.state,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        assert_eq!(late.state, back.state);
        assert_eq!(late.effects, vec![ProviderConnectEffect::Sync]);
    }

    #[test]
    fn external_and_browser_completion_after_back_only_reloads_catalog() {
        let external = IntegrationMethod::external("ext", "Login");

        for index in [0usize, 1] {
            let starting = replay(
                vec![
                    loaded(vec![external.clone(), oauth()], false),
                    ProviderConnectEvent::MethodSelected { index },
                ],
                start_provider_connect().state,
            );
            let attempt = starting
                .effects
                .iter()
                .find_map(|effect| match effect {
                    ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                    _ => None,
                })
                .expect("应有 start 效果");

            let started_events = if index == 1 {
                vec![ProviderConnectEvent::OauthStarted {
                    attempt,
                    authorization: authorization(OAuthMode::Auto, "att_1"),
                }]
            } else {
                Vec::new()
            };
            let back = replay(
                started_events
                    .into_iter()
                    .chain(std::iter::once(ProviderConnectEvent::Back))
                    .collect(),
                starting.state,
            );

            let late = if index == 0 {
                ProviderConnectEvent::ExternalSaved { attempt }
            } else {
                ProviderConnectEvent::Polled {
                    attempt,
                    outcome: ProviderPollOutcome::Complete,
                }
            };
            let result = transition_provider_connect(&back.state, late);
            assert_eq!(result.state, back.state);
            assert_eq!(result.effects, vec![ProviderConnectEffect::Sync]);
        }
    }

    #[test]
    fn rejected_code_keeps_attempt_open() {
        let (sent, attempt) = submitting_code();
        let rejected = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitFailed {
                attempt,
                error: "Invalid code".to_string(),
            },
        );
        assert!(rejected.effects.is_empty());
        let view = select_provider_connect_view(&rejected.state);
        assert_eq!(view.screen, ProviderConnectScreen::Code);
        assert!(view.authorizing);
        assert_eq!(
            view.entry_error,
            Some(EntryError::Rejected {
                message: "Invalid code".to_string()
            })
        );
    }

    #[test]
    fn empty_entry_asks_for_value_without_request() {
        let key_state = replay(vec![loaded(vec![key()], false)], start_provider_connect().state).state;
        let code_state = entering_code();

        for state in [key_state, code_state] {
            let result = transition_provider_connect(
                &state,
                ProviderConnectEvent::EntrySubmitted {
                    value: "   ".to_string(),
                },
            );
            assert!(result.effects.is_empty());
            assert_eq!(
                select_provider_connect_view(&result.state).entry_error,
                Some(EntryError::Required)
            );
        }
    }

    #[test]
    fn late_oauth_and_command_attempts_after_back_are_cancelled() {
        for (name, _method, late, cancel) in [
            (
                "OAuth",
                oauth(),
                ProviderConnectEvent::OauthStarted {
                    attempt: 1,
                    authorization: authorization(OAuthMode::Auto, "att_late"),
                },
                ProviderConnectEffect::Cancel {
                    target: CancelTarget::Oauth,
                    attempt_id: "att_late".to_string(),
                },
            ),
            (
                "command",
                command(),
                ProviderConnectEvent::CommandStarted {
                    attempt: 1,
                    command: CommandAttempt {
                        attempt_id: "cmd_late".to_string(),
                        time: None,
                    },
                },
                ProviderConnectEffect::Cancel {
                    target: CancelTarget::Command,
                    attempt_id: "cmd_late".to_string(),
                },
            ),
        ] {
            let index = if name == "OAuth" { 0 } else { 1 };
            let starting = replay(
                vec![
                    loaded(vec![oauth(), command()], false),
                    ProviderConnectEvent::MethodSelected { index },
                ],
                start_provider_connect().state,
            );
            let attempt = starting
                .effects
                .iter()
                .find_map(|effect| match effect {
                    ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                    _ => None,
                })
                .expect("应有 start 效果");
            let back = transition_provider_connect(&starting.state, ProviderConnectEvent::Back);
            let event = match late {
                ProviderConnectEvent::OauthStarted {
                    authorization,
                    ..
                } => ProviderConnectEvent::OauthStarted {
                    attempt,
                    authorization,
                },
                ProviderConnectEvent::CommandStarted { command, .. } => {
                    ProviderConnectEvent::CommandStarted { attempt, command }
                }
                _ => unreachable!(),
            };
            let result = transition_provider_connect(&back.state, event);
            assert_eq!(result.state, back.state);
            assert_eq!(result.effects, vec![cancel]);
        }
    }

    #[test]
    fn lone_manual_and_multiple_methods_land_on_expected_status() {
        let rows = [
            (vec![key()], false, ProviderConnectStatus::Entering),
            (vec![key()], true, ProviderConnectStatus::Choosing),
            (vec![oauth(), key()], false, ProviderConnectStatus::Choosing),
        ];

        for (methods, manual, status) in rows {
            let result = replay(vec![loaded(methods, manual)], start_provider_connect().state);
            assert_eq!(result.state.status(), status);
            let back = transition_provider_connect(&result.state, ProviderConnectEvent::Back);
            assert_eq!(back.state.status(), ProviderConnectStatus::Choosing);
        }
    }

    #[test]
    fn unreachable_oauth_resumes_same_attempt_and_back_cancels_it() {
        let starting = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 start 效果");

        let waiting = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Auto, "att_1"),
            },
        );
        assert_eq!(
            waiting
                .effects
                .iter()
                .map(|effect| match effect {
                    ProviderConnectEffect::OpenBrowser { .. } => "open.browser",
                    ProviderConnectEffect::Poll { .. } => "poll",
                    _ => "other",
                })
                .collect::<Vec<_>>(),
            vec!["open.browser", "poll"]
        );

        let failed = transition_provider_connect(
            &waiting.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Unreachable {
                    error: "offline".to_string(),
                },
            },
        );
        let view = select_provider_connect_view(&failed.state);
        assert_eq!(view.screen, ProviderConnectScreen::Failed);
        assert_eq!(view.error.as_deref(), Some("offline"));

        let resumed = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert_eq!(resumed.state.status(), ProviderConnectStatus::Waiting);
        assert!(matches!(
            resumed.effects.as_slice(),
            [ProviderConnectEffect::Poll { delay: false, sign_in: ProviderSignIn::Browser { authorization, .. }, .. }]
                if authorization.attempt_id == "att_1"
        ));

        let back = transition_provider_connect(&failed.state, ProviderConnectEvent::Back);
        assert_eq!(
            back.effects,
            vec![ProviderConnectEffect::Cancel {
                target: CancelTarget::Oauth,
                attempt_id: "att_1".to_string(),
            }]
        );
    }

    #[test]
    fn failed_refresh_retries_refresh_not_sign_in() {
        let (sent, attempt) = submitting_key();
        let stored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        let refresh_attempt = stored
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Refresh { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 refresh 效果");
        let failed = transition_provider_connect(
            &stored.state,
            ProviderConnectEvent::RefreshFailed {
                attempt: refresh_attempt,
                error: "Could not load".to_string(),
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);

        let retried = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Refresh { method, .. }] if method == &key()
        ));
    }

    #[test]
    fn start_failed_and_pending_output_and_browser_opened() {
        let starting = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .unwrap();

        let failed = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::StartFailed {
                attempt,
                error: "boom".to_string(),
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);
        let retried = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Start { .. }]
        ));

        let waiting = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Auto, "att_1"),
            },
        );
        let opened = transition_provider_connect(
            &waiting.state,
            ProviderConnectEvent::BrowserOpened {
                attempt_id: "att_1".to_string(),
                opened: false,
            },
        );
        assert!(select_provider_connect_view(&opened.state).browser_failed);
        let pending = transition_provider_connect(
            &opened.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Pending { output: None },
            },
        );
        assert_eq!(pending.state.status(), ProviderConnectStatus::Waiting);
        assert!(matches!(
            pending.effects.as_slice(),
            [ProviderConnectEffect::Poll { delay: true, .. }]
        ));

        let complete = transition_provider_connect(
            &opened.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Complete,
            },
        );
        assert_eq!(complete.state.status(), ProviderConnectStatus::Refreshing);
    }

    #[test]
    fn command_pending_updates_output() {
        let starting = replay(
            vec![
                loaded(vec![command()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .unwrap();
        let started = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::CommandStarted {
                attempt,
                command: CommandAttempt {
                    attempt_id: "cmd_1".to_string(),
                    time: None,
                },
            },
        );
        assert_eq!(started.state.status(), ProviderConnectStatus::Waiting);

        let pending = transition_provider_connect(
            &started.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Pending {
                    output: Some("打开链接…".to_string()),
                },
            },
        );
        assert_eq!(
            select_provider_connect_view(&pending.state).command_output,
            "打开链接…"
        );

        let failed = transition_provider_connect(
            &started.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Failed {
                    error: "expired".to_string(),
                },
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);
        let retry = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retry.effects.as_slice(),
            [ProviderConnectEffect::Start { .. }]
        ));
    }

    #[test]
    fn select_goes_to_form_when_fields_need_answers() {
        let mut method = key();
        method.form = Some(vec![FormField::text("baseUrl")]);
        let state = replay(vec![loaded(vec![method], false)], start_provider_connect().state).state;
        assert_eq!(state.status(), ProviderConnectStatus::Form);

        let mut answer = FormAnswer::new();
        answer.insert("baseUrl".to_string(), FormValue::Text("https://x".to_string()));
        let submitted = transition_provider_connect(
            &state,
            ProviderConnectEvent::FormSubmitted { answer },
        );
        assert_eq!(submitted.state.status(), ProviderConnectStatus::Entering);
    }

    #[test]
    fn connect_dialog_denies_advancing_after_connection_and_supports_flow() {
        let state = start_provider_connect().state;
        assert_eq!(state.status(), ProviderConnectStatus::Loading);
        let loaded_state = transition_provider_connect(&state, loaded(vec![oauth(), key()], false));
        let view = select_provider_connect_view(&loaded_state.state);
        assert_eq!(view.screen, ProviderConnectScreen::Methods);
        assert_eq!(view.methods.len(), 2);
        assert_eq!(view.method_index, None);
        assert_eq!(view.method, None);
        assert!(!view.submitting);
        assert!(!view.authorizing);
    }
}
