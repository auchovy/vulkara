//! 服务器连接状态机、配对链接解析、mixed content 判定与连接对话框
//! （对应 `packages/app/src/servers/connect/*`）。

use gpui::{
    ClickEvent, Context, Div, FocusHandle, FontWeight, KeyDownEvent, Render, SharedString, Window,
    div, prelude::*, px,
};

use ui::theme::Theme;

use super::registry::{ServerHttp, ServerHttpBase, parse_url, server_address};

pub const SERVER_CONNECT_TIMEOUT_MS: u64 = 75_000;

// ---------------------------------------------------------------------------
// 配对链接与地址
// ---------------------------------------------------------------------------

fn code_valid(code: &str) -> bool {
    !code.is_empty()
        && code
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairingLink {
    pub urls: Vec<String>,
    pub code: String,
}

#[derive(Debug, PartialEq)]
enum JsonValue {
    Null,
    Bool(bool),
    Number,
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn parse(mut self) -> Option<JsonValue> {
        self.skip_ws();
        let value = self.parse_value()?;
        self.skip_ws();
        (self.pos == self.bytes.len()).then_some(value)
    }

    fn skip_ws(&mut self) {
        while matches!(
            self.bytes.get(self.pos),
            Some(b' ' | b'\t' | b'\n' | b'\r')
        ) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Option<JsonValue> {
        self.skip_ws();

        match self.peek()? {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => self.parse_string().map(JsonValue::String),
            b't' => {
                self.expect_literal("true")?;
                Some(JsonValue::Bool(true))
            }
            b'f' => {
                self.expect_literal("false")?;
                Some(JsonValue::Bool(false))
            }
            b'n' => {
                self.expect_literal("null")?;
                Some(JsonValue::Null)
            }
            b'-' | b'0'..=b'9' => {
                self.parse_number()?;
                Some(JsonValue::Number)
            }
            _ => None,
        }
    }

    fn expect_literal(&mut self, literal: &str) -> Option<()> {
        if self.bytes[self.pos..].starts_with(literal.as_bytes()) {
            self.pos += literal.len();
            Some(())
        } else {
            None
        }
    }

    fn parse_object(&mut self) -> Option<JsonValue> {
        self.pos += 1;
        let mut entries = Vec::new();
        self.skip_ws();

        if self.peek() == Some(b'}') {
            self.pos += 1;

            return Some(JsonValue::Object(entries));
        }

        loop {
            self.skip_ws();

            if self.peek() != Some(b'"') {
                return None;
            }

            let key = self.parse_string()?;
            self.skip_ws();

            if self.peek() != Some(b':') {
                return None;
            }

            self.pos += 1;
            let value = self.parse_value()?;
            entries.push((key, value));
            self.skip_ws();

            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => {
                    self.pos += 1;
                    return Some(JsonValue::Object(entries));
                }
                _ => return None,
            }
        }
    }

    fn parse_array(&mut self) -> Option<JsonValue> {
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();

        if self.peek() == Some(b']') {
            self.pos += 1;

            return Some(JsonValue::Array(items));
        }

        loop {
            items.push(self.parse_value()?);
            self.skip_ws();

            match self.peek()? {
                b',' => self.pos += 1,
                b']' => {
                    self.pos += 1;
                    return Some(JsonValue::Array(items));
                }
                _ => return None,
            }
        }
    }

    fn parse_string(&mut self) -> Option<String> {
        if self.peek() != Some(b'"') {
            return None;
        }

        self.pos += 1;
        let mut out = String::new();

        while self.pos < self.bytes.len() {
            let byte = self.bytes[self.pos];
            self.pos += 1;

            match byte {
                b'"' => return Some(out),
                b'\\' => {
                    let escape = *self.bytes.get(self.pos)?;
                    self.pos += 1;

                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let code = self.parse_hex4()?;

                            if (0xD800..=0xDBFF).contains(&code)
                                && self.bytes.get(self.pos) == Some(&b'\\')
                                && self.bytes.get(self.pos + 1) == Some(&b'u')
                            {
                                let saved = self.pos;
                                self.pos += 2;
                                let low = self.parse_hex4()?;

                                if (0xDC00..=0xDFFF).contains(&low) {
                                    let combined = 0x10000
                                        + ((u32::from(code) - 0xD800) << 10)
                                        + (u32::from(low) - 0xDC00);
                                    out.push(char::from_u32(combined)?);
                                } else {
                                    self.pos = saved;
                                    out.push('\u{FFFD}');
                                }
                            } else {
                                out.push(
                                    char::from_u32(u32::from(code)).unwrap_or('\u{FFFD}'),
                                );
                            }
                        }
                        _ => return None,
                    }
                }
                0x00..=0x1F => return None,
                _ => {
                    let start = self.pos - 1;
                    let width = utf8_width(byte)?;

                    if start + width > self.bytes.len() {
                        return None;
                    }

                    let text = std::str::from_utf8(&self.bytes[start..start + width]).ok()?;
                    out.push_str(text);
                    self.pos = start + width;
                }
            }
        }

        None
    }

    fn parse_hex4(&mut self) -> Option<u16> {
        let end = self.pos + 4;

        if end > self.bytes.len() {
            return None;
        }

        let text = std::str::from_utf8(&self.bytes[self.pos..end]).ok()?;
        let value = u16::from_str_radix(text, 16).ok()?;
        self.pos = end;
        Some(value)
    }

    fn parse_number(&mut self) -> Option<()> {
        let start = self.pos;

        if self.peek() == Some(b'-') {
            self.pos += 1;
        }

        match self.peek()? {
            b'0' => self.pos += 1,
            b'1'..=b'9' => {
                while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }

        if self.peek() == Some(b'.') {
            self.pos += 1;

            if !self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                return None;
            }

            while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                self.pos += 1;
            }
        }

        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;

            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }

            if !self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                return None;
            }

            while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                self.pos += 1;
            }
        }

        (self.pos > start).then_some(())
    }
}

fn utf8_width(lead: u8) -> Option<usize> {
    match lead {
        0x00..=0x7F => Some(1),
        0xC0..=0xDF => Some(2),
        0xE0..=0xEF => Some(3),
        0xF0..=0xF7 => Some(4),
        _ => None,
    }
}

fn decode_pairing_payload(payload: &str) -> Option<(String, Vec<String>)> {
    let JsonValue::Object(entries) = JsonParser::new(payload).parse()? else {
        return None;
    };
    let mut code = None;
    let mut urls = None;

    for (key, value) in entries {
        match key.as_str() {
            "code" => match value {
                JsonValue::String(text) => code = Some(text),
                _ => return None,
            },
            "urls" => match value {
                JsonValue::Array(items) => {
                    let mut list = Vec::new();

                    for item in items {
                        let JsonValue::String(text) = item else {
                            return None;
                        };

                        list.push(text);
                    }

                    urls = Some(list);
                }
                _ => return None,
            },
            _ => {}
        }
    }

    Some((code?, urls?))
}

/// 解析 `vulkara pair` 链接或二维码中的 `{"code","urls"}` 负载。
pub fn pairing_link(value: &str) -> Option<PairingLink> {
    let trimmed = value.trim();

    if trimmed.starts_with('{') {
        let (code, urls) = decode_pairing_payload(trimmed)?;

        if !code_valid(&code) {
            return None;
        }

        let mut seen = std::collections::HashSet::new();
        let mut addresses = Vec::new();

        for url in urls {
            if !seen.insert(url.clone()) {
                continue;
            }

            addresses.push(server_address(&url)?);
        }

        if addresses.is_empty() {
            return None;
        }

        return Some(PairingLink {
            urls: addresses,
            code,
        });
    }

    let url = parse_url(trimmed)?;

    if url.scheme != "http" && url.scheme != "https" {
        return None;
    }

    let code = url.path.strip_prefix("/auth/connect/")?;

    if code.is_empty() || code.contains('/') || !code_valid(code) {
        return None;
    }

    let address = server_address(&url.origin())?;

    Some(PairingLink {
        urls: vec![address],
        code: code.to_string(),
    })
}

/// 在配对链接输入框里直接输入的服务器地址：仅允许无路径的主机。
pub fn bare_server_address(value: &str) -> Option<String> {
    let address = server_address(value)?;
    let url = parse_url(&address)?;

    if url.path != "/" {
        return None;
    }

    let hostname = url.hostname();

    if hostname != "localhost"
        && !hostname.contains('.')
        && !hostname.starts_with('[')
        && url.port.is_none()
    {
        return None;
    }

    Some(address)
}

/// 旧版一次性凭据链接：`/connect#<credentials>` 或 `/connect?data=<credentials>`。
pub fn legacy_pairing_link(value: &str) -> bool {
    let Some(url) = parse_url(value.trim()) else {
        return false;
    };

    if url.scheme != "http" && url.scheme != "https" {
        return false;
    }

    url.path == "/connect"
        && (url.fragment.as_ref().is_some_and(|hash| hash.len() > 1)
            || url.query_is("data"))
}

fn is_ipv4_loopback(host: &str) -> bool {
    let parts = host.split('.').collect::<Vec<_>>();

    parts.len() == 4
        && parts[0] == "127"
        && parts[1..]
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|ch| ch.is_ascii_digit()))
}

/// HTTPS 页面连接非 loopback 的明文 HTTP 服务器会被浏览器拦截。
pub fn is_mixed_content(page: &str, address: &str) -> bool {
    let Some(page) = parse_url(page.trim()) else {
        return false;
    };

    if page.scheme != "https" {
        return false;
    }

    let Some(normalized) = server_address(address) else {
        return false;
    };
    let Some(url) = parse_url(&normalized) else {
        return false;
    };

    if url.scheme != "http" {
        return false;
    }

    let host = url.hostname().trim_end_matches('.');

    !(host == "localhost"
        || host.ends_with(".localhost")
        || host == "[::1]"
        || is_ipv4_loopback(host))
}

// ---------------------------------------------------------------------------
// 状态机
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectMethod {
    Link,
    Password,
}

/// 编辑表单起始时保存的服务器快照。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerOriginal {
    pub url: String,
    pub display_name: Option<String>,
    pub password: Option<String>,
    pub unauthorized: bool,
}

/// 表单保存目标：连接页、新服务器或编辑中的服务器。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerConnectTarget {
    Connect { url: Option<String> },
    Add,
    Edit { original: ServerOriginal },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerConnectDraft {
    pub method: ConnectMethod,
    pub link: String,
    pub url: String,
    pub name: String,
    pub password: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerConnectField {
    Link,
    Url,
    Name,
    Password,
}

impl ServerConnectField {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Link => "link",
            Self::Url => "url",
            Self::Name => "name",
            Self::Password => "password",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerConnectError {
    LinkInvalid,
    LinkLegacy,
    AddressInvalid,
    /// 已由配对兑换流程本地化的错误。
    Redeem { message: String },
    Unauthorized,
    ConnectionFailed { url: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerSaveAction {
    Connect { http: ServerHttpBase },
    Add { connection: ServerHttp },
    Replace {
        original_url: String,
        connection: ServerHttp,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerConnectForm {
    pub attempt: u32,
    pub target: ServerConnectTarget,
    pub draft: ServerConnectDraft,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerConnectStatus {
    Editing,
    Scanning,
    Submitting,
    Closed,
}

/// 关闭后保留草稿以便退出动画显示输入值，但不再响应任何事件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerConnectState {
    Editing {
        form: ServerConnectForm,
        error: Option<ServerConnectError>,
    },
    Scanning {
        form: ServerConnectForm,
    },
    Submitting {
        form: ServerConnectForm,
        fallback_url: String,
    },
    Closed {
        form: ServerConnectForm,
    },
}

impl ServerConnectState {
    pub fn form(&self) -> &ServerConnectForm {
        match self {
            Self::Editing { form, .. }
            | Self::Scanning { form }
            | Self::Submitting { form, .. }
            | Self::Closed { form } => form,
        }
    }

    pub fn attempt(&self) -> u32 {
        self.form().attempt
    }

    pub fn draft(&self) -> &ServerConnectDraft {
        &self.form().draft
    }

    pub fn target(&self) -> &ServerConnectTarget {
        &self.form().target
    }

    pub fn status(&self) -> ServerConnectStatus {
        match self {
            Self::Editing { .. } => ServerConnectStatus::Editing,
            Self::Scanning { .. } => ServerConnectStatus::Scanning,
            Self::Submitting { .. } => ServerConnectStatus::Submitting,
            Self::Closed { .. } => ServerConnectStatus::Closed,
        }
    }

    pub fn error(&self) -> Option<&ServerConnectError> {
        match self {
            Self::Editing { error, .. } => error.as_ref(),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerConnectEvent {
    MethodChanged {
        method: ConnectMethod,
    },
    FieldChanged {
        field: ServerConnectField,
        value: String,
    },
    ScanStarted,
    ScanCancelled,
    ScanCompleted {
        link: String,
    },
    Submitted,
    SubmitSucceeded {
        attempt: u32,
        http: ServerHttpBase,
    },
    SubmitFailed {
        attempt: u32,
        error: ServerConnectError,
    },
    SubmitTimedOut {
        attempt: u32,
    },
    /// 注册表中的原始服务器现状；被移除后为 `None`。
    OriginalSynced {
        original: Option<ServerOriginal>,
    },
    Disposed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerConnectEffect {
    ConnectLink {
        attempt: u32,
        link: String,
        /// 配对令牌在所有地址上通用，重新登录时优先保留这个地址。
        preferred_url: Option<String>,
        fallback_url: String,
    },
    ConnectHttp {
        attempt: u32,
        http: ServerHttpBase,
    },
    TimerStart {
        attempt: u32,
        timeout_ms: u64,
    },
    TimerStop,
    Save {
        action: ServerSaveAction,
    },
    Close {
        saved: Option<ServerHttp>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerConnectTransition {
    pub state: ServerConnectState,
    pub effects: Vec<ServerConnectEffect>,
}

fn initial_draft(target: &ServerConnectTarget) -> ServerConnectDraft {
    match target {
        ServerConnectTarget::Edit { original } => ServerConnectDraft {
            method: if original.unauthorized {
                ConnectMethod::Link
            } else {
                ConnectMethod::Password
            },
            link: String::new(),
            url: original.url.clone(),
            name: original.display_name.clone().unwrap_or_default(),
            password: original.password.clone().unwrap_or_default(),
        },
        ServerConnectTarget::Connect { url } => ServerConnectDraft {
            method: ConnectMethod::Link,
            link: String::new(),
            url: url.clone().unwrap_or_default(),
            name: String::new(),
            password: String::new(),
        },
        ServerConnectTarget::Add => ServerConnectDraft {
            method: ConnectMethod::Link,
            link: String::new(),
            url: String::new(),
            name: String::new(),
            password: String::new(),
        },
    }
}

pub fn create_server_connect_state(target: ServerConnectTarget) -> ServerConnectState {
    ServerConnectState::Editing {
        form: ServerConnectForm {
            attempt: 0,
            draft: initial_draft(&target),
            target,
        },
        error: None,
    }
}

fn editing(form: &ServerConnectForm, draft: ServerConnectDraft) -> ServerConnectState {
    ServerConnectState::Editing {
        form: ServerConnectForm {
            attempt: form.attempt,
            target: form.target.clone(),
            draft,
        },
        error: None,
    }
}

fn editing_with_error(
    form: &ServerConnectForm,
    draft: ServerConnectDraft,
    error: ServerConnectError,
) -> ServerConnectState {
    ServerConnectState::Editing {
        form: ServerConnectForm {
            attempt: form.attempt,
            target: form.target.clone(),
            draft,
        },
        error: Some(error),
    }
}

fn map_target(state: ServerConnectState, target: ServerConnectTarget) -> ServerConnectState {
    let form = ServerConnectForm {
        attempt: state.attempt(),
        target,
        draft: state.draft().clone(),
    };

    match state {
        ServerConnectState::Editing { error, .. } => {
            ServerConnectState::Editing { form, error }
        }
        ServerConnectState::Scanning { .. } => ServerConnectState::Scanning { form },
        ServerConnectState::Submitting { fallback_url, .. } => {
            ServerConnectState::Submitting {
                form,
                fallback_url,
            }
        }
        ServerConnectState::Closed { .. } => ServerConnectState::Closed { form },
    }
}

pub fn transition_server_connect(
    state: &ServerConnectState,
    event: ServerConnectEvent,
) -> ServerConnectTransition {
    let same = || ServerConnectTransition {
        state: state.clone(),
        effects: Vec::new(),
    };

    if matches!(state, ServerConnectState::Closed { .. }) {
        return same();
    }

    if matches!(event, ServerConnectEvent::Disposed) {
        let effects = if matches!(state, ServerConnectState::Submitting { .. }) {
            vec![ServerConnectEffect::TimerStop]
        } else {
            Vec::new()
        };
        let form = state.form().clone();

        return ServerConnectTransition {
            state: ServerConnectState::Closed { form },
            effects,
        };
    }

    if let ServerConnectEvent::OriginalSynced { original } = event {
        return synced(state, original);
    }

    if let ServerConnectState::Scanning { form } = state {
        return match event {
            ServerConnectEvent::ScanCancelled => ServerConnectTransition {
                state: editing(form, form.draft.clone()),
                effects: Vec::new(),
            },
            ServerConnectEvent::ScanCompleted { link } => {
                let draft = ServerConnectDraft {
                    method: ConnectMethod::Link,
                    link,
                    ..form.draft.clone()
                };

                submit(form, draft)
            }
            _ => same(),
        };
    }

    if let ServerConnectState::Submitting {
        form,
        fallback_url,
    } = state
    {
        let attempt = match &event {
            ServerConnectEvent::SubmitSucceeded { attempt, .. }
            | ServerConnectEvent::SubmitFailed { attempt, .. }
            | ServerConnectEvent::SubmitTimedOut { attempt } => *attempt,
            _ => return same(),
        };

        if attempt != form.attempt {
            return same();
        }

        return match event {
            ServerConnectEvent::SubmitSucceeded { http, .. } => saved(form, http),
            ServerConnectEvent::SubmitFailed { error, .. } => ServerConnectTransition {
                state: editing_with_error(form, form.draft.clone(), error),
                effects: vec![ServerConnectEffect::TimerStop],
            },
            ServerConnectEvent::SubmitTimedOut { .. } => ServerConnectTransition {
                state: editing_with_error(
                    form,
                    form.draft.clone(),
                    ServerConnectError::ConnectionFailed {
                        url: fallback_url.clone(),
                    },
                ),
                effects: vec![ServerConnectEffect::TimerStop],
            },
            _ => same(),
        };
    }

    let error = state.error().cloned();

    match event {
        ServerConnectEvent::MethodChanged { method } => {
            let form = state.form();

            if form.draft.method == method && error.is_none() {
                return same();
            }

            let draft = ServerConnectDraft {
                method,
                ..form.draft.clone()
            };

            ServerConnectTransition {
                state: editing(form, draft),
                effects: Vec::new(),
            }
        }
        ServerConnectEvent::FieldChanged { field, value } => {
            let form = state.form();
            let current = match field {
                ServerConnectField::Link => &form.draft.link,
                ServerConnectField::Url => &form.draft.url,
                ServerConnectField::Name => &form.draft.name,
                ServerConnectField::Password => &form.draft.password,
            };

            if *current == value && error.is_none() {
                return same();
            }

            let mut draft = form.draft.clone();

            match field {
                ServerConnectField::Link => draft.link = value,
                ServerConnectField::Url => draft.url = value,
                ServerConnectField::Name => draft.name = value,
                ServerConnectField::Password => draft.password = value,
            }

            ServerConnectTransition {
                state: editing(form, draft),
                effects: Vec::new(),
            }
        }
        ServerConnectEvent::ScanStarted => {
            let form = state.form().clone();

            ServerConnectTransition {
                state: ServerConnectState::Scanning { form },
                effects: Vec::new(),
            }
        }
        ServerConnectEvent::Submitted => {
            let form = state.form().clone();

            submit(&form, form.draft.clone())
        }
        _ => same(),
    }
}

fn submit(form: &ServerConnectForm, draft: ServerConnectDraft) -> ServerConnectTransition {
    let value = match draft.method {
        ConnectMethod::Link => draft.link.clone(),
        ConnectMethod::Password => draft.url.clone(),
    };
    let attempt = form.attempt + 1;
    let timer = ServerConnectEffect::TimerStart {
        attempt,
        timeout_ms: SERVER_CONNECT_TIMEOUT_MS,
    };
    let original = match &form.target {
        ServerConnectTarget::Edit { original } => Some(original),
        _ => None,
    };

    if let Some(link) = pairing_link(&value) {
        let preferred_url = original
            .map(|original| original.url.clone())
            .or_else(|| match &form.target {
                ServerConnectTarget::Connect { url } => url.clone(),
                _ => None,
            });
        let fallback_url = preferred_url
            .clone()
            .or_else(|| link.urls.first().cloned())
            .unwrap_or_else(|| value.clone());
        let next_form = ServerConnectForm {
            attempt,
            target: form.target.clone(),
            draft: draft.clone(),
        };

        return ServerConnectTransition {
            state: ServerConnectState::Submitting {
                form: next_form,
                fallback_url: fallback_url.clone(),
            },
            effects: vec![
                ServerConnectEffect::ConnectLink {
                    attempt,
                    link: value,
                    preferred_url,
                    fallback_url,
                },
                timer,
            ],
        };
    }

    if legacy_pairing_link(&value) {
        return ServerConnectTransition {
            state: editing_with_error(form, draft, ServerConnectError::LinkLegacy),
            effects: Vec::new(),
        };
    }

    if draft.method == ConnectMethod::Link {
        let Some(address) = bare_server_address(&value) else {
            return ServerConnectTransition {
                state: editing_with_error(form, draft, ServerConnectError::LinkInvalid),
                effects: Vec::new(),
            };
        };

        let next_draft = ServerConnectDraft {
            method: ConnectMethod::Password,
            link: String::new(),
            url: address,
            ..draft
        };

        return ServerConnectTransition {
            state: editing(form, next_draft),
            effects: Vec::new(),
        };
    }

    let Some(url) = server_address(&value) else {
        return ServerConnectTransition {
            state: editing_with_error(form, draft, ServerConnectError::AddressInvalid),
            effects: Vec::new(),
        };
    };
    let password = (!draft.password.is_empty()).then(|| draft.password.clone());
    let trimmed_name = draft.name.trim();
    let display_name = (!trimmed_name.is_empty()).then(|| trimmed_name.to_string());

    if let Some(original) = original {
        if !original.unauthorized
            && url == original.url
            && display_name == original.display_name
            && password == original.password
        {
            return ServerConnectTransition {
                state: ServerConnectState::Closed {
                    form: form.clone(),
                },
                effects: vec![ServerConnectEffect::Close { saved: None }],
            };
        }
    }

    let http = ServerHttpBase { url: url.clone(), password };
    let next_form = ServerConnectForm {
        attempt,
        target: form.target.clone(),
        draft,
    };

    ServerConnectTransition {
        state: ServerConnectState::Submitting {
            form: next_form,
            fallback_url: url,
        },
        effects: vec![
            ServerConnectEffect::ConnectHttp { attempt, http },
            timer,
        ],
    }
}

fn saved(form: &ServerConnectForm, http: ServerHttpBase) -> ServerConnectTransition {
    if matches!(form.target, ServerConnectTarget::Connect { .. }) {
        return ServerConnectTransition {
            state: editing(form, form.draft.clone()),
            effects: vec![
                ServerConnectEffect::TimerStop,
                ServerConnectEffect::Save {
                    action: ServerSaveAction::Connect { http },
                },
            ],
        };
    }

    let trimmed_name = form.draft.name.trim();
    let connection = ServerHttp {
        display_name: (!trimmed_name.is_empty()).then(|| trimmed_name.to_string()),
        label: None,
        http,
    };
    let original = match &form.target {
        ServerConnectTarget::Edit { original } => Some(original),
        _ => None,
    };
    let action = match original {
        Some(original) if original.url != connection.http.url => {
            ServerSaveAction::Replace {
                original_url: original.url.clone(),
                connection: connection.clone(),
            }
        }
        _ => ServerSaveAction::Add {
            connection: connection.clone(),
        },
    };

    ServerConnectTransition {
        state: ServerConnectState::Closed {
            form: form.clone(),
        },
        effects: vec![
            ServerConnectEffect::TimerStop,
            ServerConnectEffect::Save { action },
            ServerConnectEffect::Close {
                saved: Some(connection),
            },
        ],
    }
}

fn synced(
    state: &ServerConnectState,
    original: Option<ServerOriginal>,
) -> ServerConnectTransition {
    let ServerConnectTarget::Edit { original: current } = state.target() else {
        return ServerConnectTransition {
            state: state.clone(),
            effects: Vec::new(),
        };
    };

    let Some(original) = original else {
        let form = state.form().clone();
        let mut effects = Vec::new();

        if matches!(state, ServerConnectState::Submitting { .. }) {
            effects.push(ServerConnectEffect::TimerStop);
        }

        effects.push(ServerConnectEffect::Close { saved: None });

        return ServerConnectTransition {
            state: ServerConnectState::Closed { form },
            effects,
        };
    };

    if current.url == original.url
        && current.display_name == original.display_name
        && current.password == original.password
        && current.unauthorized == original.unauthorized
    {
        return ServerConnectTransition {
            state: state.clone(),
            effects: Vec::new(),
        };
    }

    ServerConnectTransition {
        state: map_target(
            state.clone(),
            ServerConnectTarget::Edit { original },
        ),
        effects: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// 视图选择与错误文案
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerConnectSurface {
    Screen,
    Dialog,
}

#[derive(Clone, Copy, Debug)]
pub struct ServerConnectErrorContext<'a> {
    pub surface: ServerConnectSurface,
    /// 仅 Web 应用设置，HTTPS 页面不能访问明文 HTTP 地址。
    pub page_href: Option<&'a str>,
}

/// 错误对应的 i18n key；`Redeem` 自带已本地化文本，返回 `None`。
pub fn server_connect_error_key(
    error: &ServerConnectError,
    context: &ServerConnectErrorContext<'_>,
    method: ConnectMethod,
) -> Option<&'static str> {
    match error {
        ServerConnectError::Redeem { .. } => None,
        ServerConnectError::LinkInvalid => Some("server.connect.link.invalid"),
        ServerConnectError::LinkLegacy => Some("server.connect.link.legacy"),
        ServerConnectError::AddressInvalid => Some("server.connect.address.invalid"),
        ServerConnectError::Unauthorized => Some(if method == ConnectMethod::Password {
            "server.connect.unauthorized"
        } else {
            "server.connect.unauthorizedLink"
        }),
        ServerConnectError::ConnectionFailed { url } => {
            if context
                .page_href
                .is_some_and(|page| is_mixed_content(page, url))
            {
                Some("server.connect.mixedContent")
            } else if context.surface == ServerConnectSurface::Screen {
                Some("server.connect.failed")
            } else {
                Some("dialog.server.add.error")
            }
        }
    }
}

fn localized_error(key: &str) -> &'static str {
    match key {
        "server.connect.link.invalid" => "这不是有效的配对链接。",
        "server.connect.link.legacy" => {
            "这个链接来自较旧版本的 Vulkara，请在服务器上运行 vulkara pair 获取新链接。"
        }
        "server.connect.address.invalid" => "请输入有效的 HTTP 或 HTTPS 服务器地址。",
        "server.connect.unauthorized" => "服务器拒绝了这些凭据，请检查后重试。",
        "server.connect.unauthorizedLink" => {
            "配对链接已失效或已被使用，请在服务器上再次运行 vulkara pair 获取新链接。"
        }
        "server.connect.mixedContent" => {
            "无法从 HTTPS 页面连接到 HTTP 服务器地址，请使用 HTTPS 服务器地址。"
        }
        "server.connect.failed" => "无法连接到服务器。请检查地址后重试。",
        "dialog.server.add.error" => "无法连接。请检查服务器地址后重试。",
        _ => "无法连接到服务器。",
    }
}

pub fn format_server_connect_error(
    error: &ServerConnectError,
    context: &ServerConnectErrorContext<'_>,
    method: ConnectMethod,
) -> String {
    if let ServerConnectError::Redeem { message } = error {
        return message.clone();
    }

    server_connect_error_key(error, context, method)
        .map(localized_error)
        .unwrap_or("无法连接到服务器。")
        .to_string()
}

/// 错误归属字段：被拒绝的密码标记密码字段，不可达的服务器标记地址字段。
pub fn server_connect_error_field(
    error: Option<&ServerConnectError>,
    method: ConnectMethod,
) -> Option<ServerConnectField> {
    let error = error?;

    match error {
        ServerConnectError::LinkInvalid | ServerConnectError::LinkLegacy => Some(
            if method == ConnectMethod::Password {
                ServerConnectField::Url
            } else {
                ServerConnectField::Link
            },
        ),
        ServerConnectError::AddressInvalid => Some(ServerConnectField::Url),
        ServerConnectError::Unauthorized => Some(if method == ConnectMethod::Password {
            ServerConnectField::Password
        } else {
            ServerConnectField::Link
        }),
        _ => Some(if method == ConnectMethod::Password {
            ServerConnectField::Url
        } else {
            ServerConnectField::Link
        }),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerConnectView {
    pub scanning: bool,
    pub busy: bool,
    pub disabled: bool,
    pub can_submit: bool,
    pub signed_out: bool,
    pub draft: ServerConnectDraft,
    pub error: Option<String>,
    pub error_field: Option<ServerConnectField>,
}

pub fn select_server_connect_view(
    state: &ServerConnectState,
    context: &ServerConnectErrorContext<'_>,
) -> ServerConnectView {
    let draft = state.draft().clone();
    let primary = match draft.method {
        ConnectMethod::Link => draft.link.clone(),
        ConnectMethod::Password => draft.url.clone(),
    };
    let error = state.error();
    let status = state.status();

    ServerConnectView {
        scanning: status == ServerConnectStatus::Scanning,
        busy: status == ServerConnectStatus::Submitting,
        disabled: status != ServerConnectStatus::Editing,
        can_submit: status == ServerConnectStatus::Editing && !primary.trim().is_empty(),
        signed_out: matches!(
            state.target(),
            ServerConnectTarget::Edit { original } if original.unauthorized
        ),
        error: error.map(|error| {
            format_server_connect_error(error, context, draft.method)
        }),
        error_field: server_connect_error_field(error, draft.method),
        draft,
    }
}

// ---------------------------------------------------------------------------
// GPUI 连接对话框
// ---------------------------------------------------------------------------

pub struct ServerConnectDialog {
    state: ServerConnectState,
    page_href: Option<String>,
    link_focus: FocusHandle,
    url_focus: FocusHandle,
    name_focus: FocusHandle,
    password_focus: FocusHandle,
}

impl ServerConnectDialog {
    pub fn new(cx: &mut Context<Self>, target: ServerConnectTarget) -> Self {
        Self {
            state: create_server_connect_state(target),
            page_href: None,
            link_focus: cx.focus_handle(),
            url_focus: cx.focus_handle(),
            name_focus: cx.focus_handle(),
            password_focus: cx.focus_handle(),
        }
    }

    pub fn demo(cx: &mut Context<Self>) -> Self {
        Self::new(cx, ServerConnectTarget::Add)
    }

    pub fn with_page_href(mut self, page_href: Option<String>) -> Self {
        self.page_href = page_href;
        self
    }

    pub fn state(&self) -> &ServerConnectState {
        &self.state
    }

    pub fn view(&self) -> ServerConnectView {
        select_server_connect_view(
            &self.state,
            &ServerConnectErrorContext {
                surface: ServerConnectSurface::Dialog,
                page_href: self.page_href.as_deref(),
            },
        )
    }

    pub fn dispatch(
        &mut self,
        event: ServerConnectEvent,
        cx: &mut Context<Self>,
    ) -> Vec<ServerConnectEffect> {
        let transition = transition_server_connect(&self.state, event);
        self.state = transition.state;
        cx.notify();
        transition.effects
    }

    fn focus_for(&self, field: ServerConnectField) -> &FocusHandle {
        match field {
            ServerConnectField::Link => &self.link_focus,
            ServerConnectField::Url => &self.url_focus,
            ServerConnectField::Name => &self.name_focus,
            ServerConnectField::Password => &self.password_focus,
        }
    }

    fn field_value(&self, field: ServerConnectField) -> String {
        let draft = self.state.draft();

        match field {
            ServerConnectField::Link => draft.link.clone(),
            ServerConnectField::Url => draft.url.clone(),
            ServerConnectField::Name => draft.name.clone(),
            ServerConnectField::Password => draft.password.clone(),
        }
    }

    fn on_field_key(
        &mut self,
        field: ServerConnectField,
        event: &KeyDownEvent,
        cx: &mut Context<Self>,
    ) {
        let view = self.view();

        if view.disabled {
            return;
        }

        let key = event.keystroke.key.to_lowercase();

        if key == "enter" || key == "return" {
            if view.can_submit {
                self.dispatch(ServerConnectEvent::Submitted, cx);
            }
            return;
        }

        if key == "backspace" {
            let mut value = self.field_value(field);

            if value.pop().is_some() {
                self.dispatch(ServerConnectEvent::FieldChanged { field, value }, cx);
            }
            return;
        }

        if key == "escape" {
            return;
        }

        if let Some(ch) = event.keystroke.key_char.as_deref() {
            if !ch.is_empty() && !ch.chars().any(|ch| ch.is_control()) {
                let mut value = self.field_value(field);
                value.push_str(ch);
                self.dispatch(ServerConnectEvent::FieldChanged { field, value }, cx);
            }
        }
    }

    fn input_view(
        &self,
        theme: &Theme,
        field: ServerConnectField,
        label: &str,
        placeholder: &str,
        disabled: bool,
        error_field: Option<ServerConnectField>,
        cx: &mut Context<Self>,
    ) -> Div {
        let value = self.field_value(field);
        let empty = value.is_empty();
        let shown = if empty {
            placeholder.to_string()
        } else {
            value
        };
        let invalid = error_field == Some(field);
        let focus = self.focus_for(field).clone();
        let id = format!("server-dialog-{}", field.id());
        let on_key = cx.listener(move |this, event: &KeyDownEvent, _, cx| {
            this.on_field_key(field, event, cx);
        });
        let on_click = cx.listener(move |this, _: &ClickEvent, window, cx| {
            let focus = this.focus_for(field).clone();
            window.focus(&focus, cx);
        });

        let input = div()
            .id(SharedString::from(id))
            .h(px(34.))
            .px(px(10.))
            .flex()
            .items_center()
            .rounded(theme.layout.menu_item_radius)
            .border(px(1.))
            .border_color(if invalid {
                theme.colors.accent
            } else {
                theme.colors.hairline
            })
            .bg(theme.colors.raised_bg)
            .text_size(px(13.))
            .text_color(if empty {
                theme.colors.text_muted
            } else {
                theme.colors.text_base
            })
            .when(!disabled, |el| {
                el.track_focus(&focus)
                    .on_key_down(on_key)
                    .on_click(on_click)
            })
            .child(shown);

        div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_secondary)
                    .child(label.to_string()),
            )
            .child(input)
    }
}

impl Render for ServerConnectDialog {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let view = self.view();

        if self.state.status() == ServerConnectStatus::Closed {
            return div().size_full().bg(theme.colors.main_bg);
        }

        let title = match self.state.target() {
            ServerConnectTarget::Add => "添加服务器",
            ServerConnectTarget::Edit { .. } => "编辑服务器",
            ServerConnectTarget::Connect { .. } => "连接服务器",
        };
        let submit_label = if view.busy {
            "正在检查…"
        } else {
            match self.state.target() {
                ServerConnectTarget::Add => "添加服务器",
                ServerConnectTarget::Edit { .. } => "保存",
                ServerConnectTarget::Connect { .. } => "连接",
            }
        };
        let error = view
            .error_field
            .and_then(|field| view.error.clone().map(|message| (field, message)));
        let is_password = view.draft.method == ConnectMethod::Password;

        let link_input = (!is_password).then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Link,
                "配对链接",
                "http://192.168.1.2:4096/auth/connect/…",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let url_input = is_password.then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Url,
                "服务器 URL",
                "http://localhost:4096",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let name_input = self.input_view(
            &theme,
            ServerConnectField::Name,
            "服务器名称（可选）",
            "Localhost",
            view.disabled,
            view.error_field,
            cx,
        );
        let password_input = is_password.then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Password,
                "密码（可选）",
                "密码",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let link_error = error
            .clone()
            .filter(|(field, _)| *field == ServerConnectField::Link);
        let url_error = error
            .clone()
            .filter(|(field, _)| *field == ServerConnectField::Url);
        let password_error = error
            .clone()
            .filter(|(field, _)| *field == ServerConnectField::Password);
        let next_method = if is_password {
            ConnectMethod::Link
        } else {
            ConnectMethod::Password
        };
        let on_method = cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.dispatch(ServerConnectEvent::MethodChanged { method: next_method }, cx);
        });
        let on_cancel = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.dispatch(ServerConnectEvent::Disposed, cx);
        });
        let on_submit = cx.listener(|this, _: &ClickEvent, _, cx| {
            let view = this.view();

            if !view.disabled && view.can_submit {
                this.dispatch(ServerConnectEvent::Submitted, cx);
            }
        });
        let method_prompt = if is_password {
            "有配对链接？"
        } else {
            "没有配对链接？"
        };
        let method_action = if is_password {
            "使用配对链接"
        } else {
            "使用密码"
        };

        div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(
                div()
                    .w(px(440.))
                    .flex()
                    .flex_col()
                    .gap(px(14.))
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
                    .when(view.signed_out, |el| {
                        el.child(
                            div()
                                .text_size(px(12.))
                                .text_color(theme.colors.text_secondary)
                                .child("此服务器需要重新登录。"),
                        )
                    })
                    .when_some(link_input, |el, input| {
                        el.child(input).when_some(link_error, |el, (_, message)| {
                            el.child(error_text(&theme, message))
                        })
                    })
                    .when_some(url_input, |el, input| {
                        el.child(input).when_some(url_error, |el, (_, message)| {
                            el.child(error_text(&theme, message))
                        })
                    })
                    .child(name_input)
                    .when_some(password_input, |el, input| {
                        el.child(input)
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child("留空可查看密码；密码可在服务器上运行 vulkara service get password 获取。"),
                            )
                            .when_some(password_error, |el, (_, message)| {
                                el.child(error_text(&theme, message))
                            })
                    })
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .justify_end()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .child(
                                div()
                                    .text_color(theme.colors.text_muted)
                                    .child(method_prompt),
                            )
                            .child(
                                div()
                                    .id("server-dialog-method")
                                    .px(px(8.))
                                    .py(px(4.))
                                    .rounded(theme.layout.menu_item_radius)
                                    .text_color(if view.disabled {
                                        theme.colors.text_muted
                                    } else {
                                        theme.colors.accent
                                    })
                                    .when(!view.disabled, |el| {
                                        el.cursor_pointer()
                                            .hover(|style| style.bg(theme.colors.hover_bg))
                                            .on_click(on_method)
                                    })
                                    .child(method_action),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_between()
                            .items_center()
                            .gap(px(8.))
                            .pt(px(4.))
                            .child(
                                div()
                                    .id("server-dialog-cancel")
                                    .h(px(30.))
                                    .px(px(12.))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .rounded(theme.layout.menu_item_radius)
                                    .text_size(px(12.))
                                    .text_color(theme.colors.text_secondary)
                                    .cursor_pointer()
                                    .hover(|style| style.bg(theme.colors.hover_bg))
                                    .on_click(on_cancel)
                                    .child("取消"),
                            )
                            .child(
                                div()
                                    .id("server-dialog-submit")
                                    .h(px(30.))
                                    .px(px(14.))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .rounded(theme.layout.menu_item_radius)
                                    .bg(theme.colors.accent)
                                    .text_color(theme.colors.main_bg)
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .when(view.disabled || !view.can_submit, |el| {
                                        el.opacity(0.4)
                                    })
                                    .when(!view.disabled && view.can_submit, |el| {
                                        el.cursor_pointer()
                                            .hover(|style| style.opacity(0.9))
                                            .on_click(on_submit)
                                    })
                                    .child(submit_label),
                            ),
                    ),
            )
    }
}

fn error_text(theme: &Theme, message: String) -> Div {
    div()
        .text_size(px(12.))
        .text_color(theme.colors.accent)
        .child(message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::servers::registry::ServerConnection;

    fn original() -> ServerOriginal {
        ServerOriginal {
            url: "http://old:4096".to_string(),
            display_name: None,
            password: None,
            unauthorized: false,
        }
    }

    fn edit() -> ServerConnectTarget {
        ServerConnectTarget::Edit {
            original: original(),
        }
    }

    fn field(field: ServerConnectField, value: &str) -> ServerConnectEvent {
        ServerConnectEvent::FieldChanged {
            field,
            value: value.to_string(),
        }
    }

    fn password() -> ServerConnectEvent {
        ServerConnectEvent::MethodChanged {
            method: ConnectMethod::Password,
        }
    }

    fn submitted() -> ServerConnectEvent {
        ServerConnectEvent::Submitted
    }

    fn succeeded(attempt: u32, url: &str, secret: Option<&str>) -> ServerConnectEvent {
        ServerConnectEvent::SubmitSucceeded {
            attempt,
            http: ServerHttpBase {
                url: url.to_string(),
                password: secret.map(str::to_string),
            },
        }
    }

    fn context() -> ServerConnectErrorContext<'static> {
        ServerConnectErrorContext {
            surface: ServerConnectSurface::Dialog,
            page_href: None,
        }
    }

    fn replay(
        target: ServerConnectTarget,
        events: Vec<ServerConnectEvent>,
    ) -> (ServerConnectState, Vec<ServerConnectEffect>) {
        let mut state = create_server_connect_state(target);
        let mut effects = Vec::new();

        for event in events {
            let transition = transition_server_connect(&state, event);
            state = transition.state;
            effects.extend(transition.effects);
        }

        (state, effects)
    }

    fn error_key(state: &ServerConnectState) -> Option<&'static str> {
        state
            .error()
            .and_then(|error| server_connect_error_key(error, &context(), state.draft().method))
    }

    // -----------------------------------------------------------------------
    // 配对链接与地址解析
    // -----------------------------------------------------------------------

    #[test]
    fn reads_pairing_link_and_qr_payloads() {
        assert_eq!(
            pairing_link(" http://192.168.1.2:49374/auth/connect/abc_DEF-123 "),
            Some(PairingLink {
                urls: vec!["http://192.168.1.2:49374".to_string()],
                code: "abc_DEF-123".to_string(),
            })
        );
        assert_eq!(
            pairing_link(
                r#"{"code":"abc_DEF-123","urls":["http://192.168.1.2:49374","http://100.64.0.3:49374"]}"#
            ),
            Some(PairingLink {
                urls: vec![
                    "http://192.168.1.2:49374".to_string(),
                    "http://100.64.0.3:49374".to_string(),
                ],
                code: "abc_DEF-123".to_string(),
            })
        );
        assert_eq!(
            pairing_link(
                r#"{"urls":["http://192.168.1.2:49374","http://192.168.1.2:49374"],"code":"abc"}"#
            ),
            Some(PairingLink {
                urls: vec!["http://192.168.1.2:49374".to_string()],
                code: "abc".to_string(),
            })
        );
    }

    #[test]
    fn rejects_other_urls_and_malformed_payloads() {
        assert!(pairing_link("http://192.168.1.2:49374/auth/connect/").is_none());
        assert!(pairing_link("http://192.168.1.2:49374/auth/connect/abc/extra").is_none());
        assert!(pairing_link("http://192.168.1.2:49374/connect#abc").is_none());
        assert!(pairing_link("vulkara-ios://auth/connect/abc").is_none());
        assert!(pairing_link("192.168.1.2:49374").is_none());

        assert!(pairing_link(r#"{"code":"abc","urls":[]}"#).is_none());
        assert!(pairing_link(r#"{"code":"a/b","urls":["http://192.168.1.2:49374"]}"#).is_none());
        assert!(pairing_link(r#"{"code":"abc","urls":["vulkara-ios://host"]}"#).is_none());
        assert!(pairing_link(r#"{"urls":["http://192.168.1.2:49374"]}"#).is_none());
        assert!(pairing_link("{not json").is_none());
    }

    #[test]
    fn bare_server_address_requires_host_without_path() {
        assert_eq!(
            bare_server_address("192.168.1.2:4096"),
            Some("http://192.168.1.2:4096".to_string())
        );
        assert_eq!(
            bare_server_address("https://vulkara.example.com/"),
            Some("https://vulkara.example.com".to_string())
        );
        assert_eq!(
            bare_server_address("localhost"),
            Some("http://localhost".to_string())
        );
        assert_eq!(
            bare_server_address("devbox:4096"),
            Some("http://devbox:4096".to_string())
        );
        assert_eq!(
            bare_server_address("[::1]:4096"),
            Some("http://[::1]:4096".to_string())
        );
        assert!(bare_server_address("abc_DEF-123").is_none());
        assert!(bare_server_address("http://192.168.1.2:4096/auth/connect/").is_none());
        assert!(bare_server_address("http://192.168.1.2:4096/connect").is_none());
    }

    #[test]
    fn recognizes_legacy_credential_links() {
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect#eyJ1c2VybmFtZSI6Im9wZW5jb2RlIn0"
        ));
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect?data=eyJ1c2VybmFtZSI6Im9wZW5jb2RlIn0"
        ));
        assert!(!legacy_pairing_link("http://192.168.1.2:49374/connect"));
        assert!(!legacy_pairing_link(
            "http://192.168.1.2:49374/auth/connect/abc"
        ));
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect?data"
        ));
    }

    #[test]
    fn detects_mixed_content_only_for_remote_http_from_https() {
        assert!(is_mixed_content("https://vulk.auchovy.com/", "http://192.168.1.2:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://127.0.0.1:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://localhost:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://dev.localhost:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://[::1]:4096"));
        assert!(!is_mixed_content("http://vulk.auchovy.com/", "http://192.168.1.2:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "https://192.168.1.2:4096"));
    }

    // -----------------------------------------------------------------------
    // 状态机
    // -----------------------------------------------------------------------

    #[test]
    fn invalid_addresses_keep_the_dialog_open_and_explain_the_address() {
        let cases = [
            (
                ServerConnectTarget::Add,
                vec![password(), submitted()],
            ),
            (
                edit(),
                vec![field(ServerConnectField::Url, ""), submitted()],
            ),
            (
                ServerConnectTarget::Add,
                vec![
                    password(),
                    field(ServerConnectField::Url, "ftp://host"),
                    submitted(),
                ],
            ),
            (
                ServerConnectTarget::Add,
                vec![
                    password(),
                    field(ServerConnectField::Url, "http://u:p@host"),
                    submitted(),
                ],
            ),
        ];

        for (target, events) in cases {
            let (state, effects) = replay(target, events);

            assert_eq!(state.status(), ServerConnectStatus::Editing);
            assert_eq!(state.error(), Some(&ServerConnectError::AddressInvalid));
            assert!(effects.is_empty());
            assert_eq!(error_key(&state), Some("server.connect.address.invalid"));
            assert_eq!(
                select_server_connect_view(&state, &context()).error.as_deref(),
                Some("请输入有效的 HTTP 或 HTTPS 服务器地址。")
            );
        }
    }

    #[test]
    fn saving_closes_the_dialog_once_and_emits_expected_effects() {
        let cases = [
            (
                ServerConnectTarget::Add,
                ServerSaveAction::Add {
                    connection: ServerHttp {
                        display_name: Some("Remote".to_string()),
                        label: None,
                        http: ServerHttpBase::new("http://new:4096"),
                    },
                },
            ),
            (
                edit(),
                ServerSaveAction::Replace {
                    original_url: "http://old:4096".to_string(),
                    connection: ServerHttp {
                        display_name: Some("Remote".to_string()),
                        label: None,
                        http: ServerHttpBase::new("http://new:4096"),
                    },
                },
            ),
        ];

        for (target, action) in cases {
            let connection = match &action {
                ServerSaveAction::Connect { .. } => unreachable!(),
                ServerSaveAction::Add { connection }
                | ServerSaveAction::Replace { connection, .. } => connection.clone(),
            };
            let (state, effects) = replay(
                target,
                vec![
                    password(),
                    field(ServerConnectField::Url, "new:4096"),
                    field(ServerConnectField::Name, " Remote "),
                    submitted(),
                    succeeded(1, "http://new:4096", None),
                ],
            );

            assert_eq!(state.status(), ServerConnectStatus::Closed);
            assert_eq!(
                effects[2..].to_vec(),
                vec![
                    ServerConnectEffect::TimerStop,
                    ServerConnectEffect::Save { action },
                    ServerConnectEffect::Close {
                        saved: Some(connection),
                    },
                ]
            );

            let closed = state.clone();

            for event in [
                ServerConnectEvent::OriginalSynced { original: None },
                ServerConnectEvent::Disposed,
            ] {
                let after = transition_server_connect(&state, event);
                assert_eq!(after.state, closed);
                assert!(after.effects.is_empty());
            }
        }
    }

    #[test]
    fn scan_cannot_start_or_land_while_submit_runs() {
        let (submitting, _) = replay(
            ServerConnectTarget::Add,
            vec![
                field(
                    ServerConnectField::Link,
                    "http://192.168.1.2:4096/auth/connect/abc",
                ),
                submitted(),
            ],
        );
        assert_eq!(submitting.status(), ServerConnectStatus::Submitting);

        let overlapping = [
            ServerConnectEvent::ScanStarted,
            ServerConnectEvent::ScanCompleted {
                link: "http://10.0.0.2:4096/auth/connect/xyz".to_string(),
            },
            submitted(),
            field(ServerConnectField::Link, "other"),
        ];

        for event in overlapping {
            let result = transition_server_connect(&submitting, event);
            assert_eq!(result.state, submitting);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn scanned_link_submits_once() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                ServerConnectEvent::ScanStarted,
                ServerConnectEvent::ScanCompleted {
                    link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
                },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Submitting);
        assert_eq!(state.attempt(), 1);
        assert_eq!(
            effects,
            vec![
                ServerConnectEffect::ConnectLink {
                    attempt: 1,
                    link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
                    preferred_url: None,
                    fallback_url: "http://192.168.1.2:4096".to_string(),
                },
                ServerConnectEffect::TimerStart {
                    attempt: 1,
                    timeout_ms: SERVER_CONNECT_TIMEOUT_MS,
                },
            ]
        );

        let again = transition_server_connect(
            &state,
            ServerConnectEvent::ScanCompleted {
                link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
            },
        );
        assert_eq!(again.state, state);
        assert!(again.effects.is_empty());
    }

    #[test]
    fn cancelled_scan_returns_to_form_with_values() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                field(ServerConnectField::Name, "Remote"),
                ServerConnectEvent::ScanStarted,
                ServerConnectEvent::ScanCancelled,
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(state.draft().name, "Remote");
        assert!(effects.is_empty());
    }

    #[test]
    fn result_after_dispose_saves_nothing() {
        let (disposed, effects) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::Disposed,
            ],
        );

        assert_eq!(disposed.status(), ServerConnectStatus::Closed);
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));

        let late = transition_server_connect(&disposed, succeeded(1, "http://new:4096", None));
        assert_eq!(late.state, disposed);
        assert!(late.effects.is_empty());
    }

    #[test]
    fn server_address_in_link_field_moves_to_password_form() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                field(ServerConnectField::Link, "192.168.1.2:4096"),
                submitted(),
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(state.error(), None);
        assert_eq!(state.draft().method, ConnectMethod::Password);
        assert_eq!(state.draft().link, "");
        assert_eq!(state.draft().url, "http://192.168.1.2:4096");
        assert!(effects.is_empty());
    }

    #[test]
    fn pairing_link_in_address_field_still_pairs_at_edited_address_first() {
        let (state, effects) = replay(
            edit(),
            vec![
                field(
                    ServerConnectField::Url,
                    "http://192.168.1.2:4096/auth/connect/abc_123",
                ),
                submitted(),
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Submitting);
        assert_eq!(
            effects.first(),
            Some(&ServerConnectEffect::ConnectLink {
                attempt: 1,
                link: "http://192.168.1.2:4096/auth/connect/abc_123".to_string(),
                preferred_url: Some("http://old:4096".to_string()),
                fallback_url: "http://old:4096".to_string(),
            })
        );
    }

    #[test]
    fn legacy_link_in_either_field_asks_for_a_new_one() {
        for events in [
            vec![
                field(
                    ServerConnectField::Link,
                    "http://host:4096/connect#secret",
                ),
                submitted(),
            ],
            vec![
                password(),
                field(
                    ServerConnectField::Url,
                    "http://host:4096/connect#secret",
                ),
                submitted(),
            ],
        ] {
            let (state, effects) = replay(ServerConnectTarget::Add, events);

            assert_eq!(state.status(), ServerConnectStatus::Editing);
            assert_eq!(state.error(), Some(&ServerConnectError::LinkLegacy));
            assert!(effects.is_empty());
        }
    }

    #[test]
    fn invalid_link_explains_itself_and_editing_clears_the_error() {
        let (invalid, _) = replay(
            ServerConnectTarget::Add,
            vec![field(ServerConnectField::Link, "not a link"), submitted()],
        );
        assert_eq!(invalid.error(), Some(&ServerConnectError::LinkInvalid));

        let retyped = transition_server_connect(
            &invalid,
            field(ServerConnectField::Link, "not a link"),
        );
        assert_eq!(retyped.state.status(), ServerConnectStatus::Editing);
        assert_eq!(retyped.state.error(), None);

        let switched = transition_server_connect(&invalid, password());
        assert_eq!(switched.state.error(), None);

        let (clean, _) = replay(
            ServerConnectTarget::Add,
            vec![field(ServerConnectField::Link, "x")],
        );
        let unchanged = transition_server_connect(
            &clean,
            field(ServerConnectField::Link, "x"),
        );
        assert_eq!(unchanged.state, clean);
        assert!(unchanged.effects.is_empty());
    }

    #[test]
    fn unchanged_edit_closes_without_saving() {
        let target = ServerConnectTarget::Edit {
            original: ServerOriginal {
                display_name: Some("Remote".to_string()),
                password: Some("secret".to_string()),
                ..original()
            },
        };
        let (state, effects) = replay(
            target,
            vec![field(ServerConnectField::Name, " Remote "), submitted()],
        );

        assert_eq!(state.status(), ServerConnectStatus::Closed);
        assert_eq!(
            effects,
            vec![ServerConnectEffect::Close { saved: None }]
        );
    }

    #[test]
    fn unchanged_edit_of_signed_out_server_checks_credentials_again() {
        let target = ServerConnectTarget::Edit {
            original: ServerOriginal {
                password: Some("secret".to_string()),
                unauthorized: true,
                ..original()
            },
        };
        let (state, effects) = replay(target, vec![password(), submitted()]);

        assert_eq!(
            effects.first(),
            Some(&ServerConnectEffect::ConnectHttp {
                attempt: 1,
                http: ServerHttpBase::new("http://old:4096").with_password("secret"),
            })
        );

        let saved = transition_server_connect(
            &state,
            succeeded(1, "http://old:4096", Some("secret")),
        );
        let connection = ServerHttp {
            display_name: None,
            label: None,
            http: ServerHttpBase::new("http://old:4096").with_password("secret"),
        };

        assert_eq!(
            saved.effects,
            vec![
                ServerConnectEffect::TimerStop,
                ServerConnectEffect::Save {
                    action: ServerSaveAction::Add {
                        connection: connection.clone(),
                    },
                },
                ServerConnectEffect::Close {
                    saved: Some(connection),
                },
            ]
        );
    }

    #[test]
    fn retry_ignores_every_result_of_the_attempt_before_it() {
        let (failed, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::SubmitFailed {
                    attempt: 1,
                    error: ServerConnectError::ConnectionFailed {
                        url: "http://new:4096".to_string(),
                    },
                },
            ],
        );

        assert_eq!(failed.status(), ServerConnectStatus::Editing);
        assert!(matches!(
            failed.error(),
            Some(ServerConnectError::ConnectionFailed { .. })
        ));
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));

        let retried = transition_server_connect(&failed, submitted()).state;
        assert_eq!(retried.status(), ServerConnectStatus::Submitting);
        assert_eq!(retried.attempt(), 2);

        let stale_events = [
            succeeded(1, "http://new:4096", None),
            ServerConnectEvent::SubmitFailed {
                attempt: 1,
                error: ServerConnectError::LinkInvalid,
            },
            ServerConnectEvent::SubmitTimedOut { attempt: 1 },
        ];

        for event in stale_events {
            let result = transition_server_connect(&retried, event);
            assert_eq!(result.state, retried);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn timed_out_submit_fails_with_connection_failed() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::SubmitTimedOut { attempt: 1 },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(
            state.error(),
            Some(&ServerConnectError::ConnectionFailed {
                url: "http://new:4096".to_string(),
            })
        );
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));
    }

    #[test]
    fn edited_server_removed_while_saving_closes_the_dialog() {
        let (state, effects) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::OriginalSynced { original: None },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Closed);
        assert_eq!(
            effects[effects.len() - 2..].to_vec(),
            vec![
                ServerConnectEffect::TimerStop,
                ServerConnectEffect::Close { saved: None },
            ]
        );
        assert!(transition_server_connect(&state, succeeded(1, "http://new:4096", None))
            .effects
            .is_empty());
    }

    #[test]
    fn signed_out_original_syncs_without_losing_typed_values() {
        let (typing, _) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
            ],
        );
        let synced_original = ServerOriginal {
            unauthorized: true,
            ..original()
        };
        let signed_out = transition_server_connect(
            &typing,
            ServerConnectEvent::OriginalSynced {
                original: Some(synced_original.clone()),
            },
        );

        assert!(signed_out.effects.is_empty());
        assert_eq!(signed_out.state.status(), ServerConnectStatus::Submitting);
        assert_eq!(signed_out.state.attempt(), 1);
        assert_eq!(signed_out.state.draft().url, "new:4096");
        assert!(select_server_connect_view(&signed_out.state, &context()).signed_out);

        let repeat = transition_server_connect(
            &signed_out.state,
            ServerConnectEvent::OriginalSynced {
                original: Some(synced_original),
            },
        );
        assert_eq!(repeat.state, signed_out.state);
    }

    #[test]
    fn signing_in_on_connect_screen_saves_and_stays_on_form() {
        let (state, effects) = replay(
            ServerConnectTarget::Connect {
                url: Some("http://localhost:4096".to_string()),
            },
            vec![
                field(
                    ServerConnectField::Link,
                    "http://127.0.0.1:4096/auth/connect/abc",
                ),
                submitted(),
            ],
        );

        assert!(matches!(
            effects.first(),
            Some(ServerConnectEffect::ConnectLink {
                preferred_url: Some(url),
                ..
            }) if url == "http://localhost:4096"
        ));

        let saved = transition_server_connect(
            &state,
            succeeded(1, "http://localhost:4096", Some("token")),
        );
        assert_eq!(saved.state.status(), ServerConnectStatus::Editing);
        assert!(!saved
            .effects
            .iter()
            .any(|effect| matches!(effect, ServerConnectEffect::Close { .. })));
        assert!(saved.effects.contains(&ServerConnectEffect::Save {
            action: ServerSaveAction::Connect {
                http: ServerHttpBase::new("http://localhost:4096").with_password("token"),
            },
        }));
    }

    #[test]
    fn edit_starts_from_server_and_uses_link_when_signed_out() {
        let view = |target| select_server_connect_view(&create_server_connect_state(target), &context());

        let editing = view(ServerConnectTarget::Edit {
            original: ServerOriginal {
                display_name: Some("Remote".to_string()),
                password: Some("secret".to_string()),
                ..original()
            },
        });
        assert_eq!(editing.draft.method, ConnectMethod::Password);
        assert_eq!(editing.draft.link, "");
        assert_eq!(editing.draft.url, "http://old:4096");
        assert_eq!(editing.draft.name, "Remote");
        assert_eq!(editing.draft.password, "secret");

        let signed_out = view(ServerConnectTarget::Edit {
            original: ServerOriginal {
                unauthorized: true,
                ..original()
            },
        });
        assert_eq!(signed_out.draft.method, ConnectMethod::Link);

        let connect = view(ServerConnectTarget::Connect {
            url: Some("http://localhost:4096".to_string()),
        });
        assert_eq!(connect.draft.url, "http://localhost:4096");
    }

    #[test]
    fn failed_connection_explains_mixed_content_only_on_https_pages() {
        let mixed = ServerConnectError::ConnectionFailed {
            url: "http://192.168.1.2:4096".to_string(),
        };
        let page = ServerConnectErrorContext {
            surface: ServerConnectSurface::Dialog,
            page_href: Some("https://vulk.auchovy.com/"),
        };

        assert_eq!(
            server_connect_error_key(&mixed, &page, ConnectMethod::Link),
            Some("server.connect.mixedContent")
        );

        let loopback = ServerConnectError::ConnectionFailed {
            url: "http://127.0.0.1:4096".to_string(),
        };
        assert_eq!(
            server_connect_error_key(&loopback, &page, ConnectMethod::Link),
            Some("dialog.server.add.error")
        );
        assert_eq!(
            server_connect_error_key(
                &loopback,
                &ServerConnectErrorContext {
                    surface: ServerConnectSurface::Screen,
                    page_href: Some("https://vulk.auchovy.com/"),
                },
                ConnectMethod::Link,
            ),
            Some("server.connect.failed")
        );
        assert_eq!(
            format_server_connect_error(&mixed, &context(), ConnectMethod::Link),
            "无法连接。请检查服务器地址后重试。"
        );
        assert_eq!(
            format_server_connect_error(&loopback, &page, ConnectMethod::Link),
            "无法连接。请检查服务器地址后重试。"
        );
    }

    #[test]
    fn view_reports_can_submit_and_error_field() {
        let initial = create_server_connect_state(ServerConnectTarget::Add);
        let view = select_server_connect_view(&initial, &context());
        assert!(!view.can_submit);
        assert!(!view.disabled);
        assert!(!view.busy);
        assert!(!view.scanning);
        assert_eq!(view.error_field, None);

        let (state, _) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "ftp://host"),
                submitted(),
            ],
        );
        let view = select_server_connect_view(&state, &context());
        assert_eq!(view.error_field, Some(ServerConnectField::Url));
        assert!(view.can_submit);
    }

    #[test]
    fn registry_connection_key_is_used_for_editing_original_url() {
        let conn = ServerConnection::http_server("http://old:4096");

        assert_eq!(conn.key(), original().url);
    }
}
