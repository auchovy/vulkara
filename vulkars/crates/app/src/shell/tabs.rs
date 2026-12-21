//! 标签页模型（对应 `packages/app/src/shell/tabs/` 与
//! `state/session-tabs.ts`）。
//!
//! 这里只保留可单测的纯逻辑：会话内的标签条与分栏、预览/提升状态机、
//! 最近关闭标签页栈，以及标签的持久化与路由换算。

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::navigation::Route;

pub const CLOSED_TAB_LIMIT: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum SessionPane {
    Side,
    Split,
    Bottom,
}

impl SessionPane {
    pub const ALL: [Self; 3] = [Self::Side, Self::Split, Self::Bottom];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Side => "side",
            Self::Split => "split",
            Self::Bottom => "bottom",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "side" => Some(Self::Side),
            "split" => Some(Self::Split),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }
}

/// 一个会话内的标签条状态，对应 `SessionTabs`。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SessionTabs {
    pub all: Vec<String>,
    pub active: Option<String>,
    /// 只记录不在侧栏分区的标签。
    pub panes: Option<BTreeMap<String, SessionPane>>,
    pub selected: Option<BTreeMap<SessionPane, String>>,
}

/// 标签条加当前预览标签，对应 `SessionTabState`。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SessionTabState {
    pub tabs: SessionTabs,
    pub preview: Option<String>,
}

pub fn session_tab_pane(tabs: &SessionTabs, tab: &str) -> SessionPane {
    tabs.panes
        .as_ref()
        .and_then(|panes| panes.get(tab))
        .copied()
        .unwrap_or(SessionPane::Side)
}

fn pane_tabs<'a>(tabs: &'a SessionTabs, pane: SessionPane) -> Vec<&'a str> {
    tabs.all
        .iter()
        .map(String::as_str)
        .filter(|tab| session_tab_pane(tabs, tab) == pane)
        .collect()
}

/// 某个分区当前显示的标签：激活标签所在分区直接显示它，否则用分区自己的选中项。
pub fn session_pane_tab(tabs: &SessionTabs, pane: SessionPane) -> Option<&str> {
    if let Some(active) = tabs.active.as_deref() {
        if session_tab_pane(tabs, active) == pane {
            return Some(active);
        }
    }
    tabs.selected
        .as_ref()
        .and_then(|selected| selected.get(&pane))
        .map(String::as_str)
}

/// 把上一次的分区归属带入刚写入的标签条，对应 `placeSessionTabs`。
/// 新标签优先去 `target`，其次接替被替换标签的位置，再按同插件末尾标签归属，
/// 最后回落到侧栏分区。
pub fn place_session_tabs(
    previous: &SessionTabs,
    next: &SessionTabs,
    target: Option<SessionPane>,
) -> SessionTabs {
    let kept: BTreeSet<&str> = previous.all.iter().map(String::as_str).collect();
    let placement = if next.panes.is_some() {
        next
    } else {
        previous
    };

    let placed = |tab: &str, index: usize| -> SessionPane {
        if kept.contains(tab) {
            return session_tab_pane(placement, tab);
        }
        if let Some(target) = target {
            return target;
        }
        if let Some(replaced) = previous.all.get(index) {
            if !next.all.iter().any(|item| item == replaced) {
                return session_tab_pane(previous, replaced);
            }
        }
        if let Some(colon) = tab.find(':') {
            let plugin = &tab[..=colon];
            if let Some(sibling) = previous
                .all
                .iter()
                .rev()
                .find(|item| item.starts_with(plugin))
            {
                return session_tab_pane(previous, sibling);
            }
        }
        SessionPane::Side
    };

    let panes: BTreeMap<String, SessionPane> = next
        .all
        .iter()
        .enumerate()
        .filter_map(|(index, tab)| {
            let pane = placed(tab, index);
            (pane != SessionPane::Side).then(|| (tab.clone(), pane))
        })
        .collect();
    let placed_tabs = SessionTabs {
        all: next.all.clone(),
        active: next.active.clone(),
        panes: (!panes.is_empty()).then(|| panes.clone()),
        selected: None,
    };
    let active_pane = next
        .active
        .as_deref()
        .map(|active| session_tab_pane(&placed_tabs, active));
    let mut selected = BTreeMap::new();

    for pane in SessionPane::ALL {
        if Some(pane) == active_pane {
            if let Some(active) = &next.active {
                selected.insert(pane, active.clone());
            }
            continue;
        }
        let members = pane_tabs(&placed_tabs, pane);
        let Some(shown) = session_pane_tab(previous, pane) else {
            if pane != SessionPane::Side {
                if let Some(first) = members.first() {
                    selected.insert(pane, (*first).to_string());
                }
            }
            continue;
        };
        if members.iter().any(|member| *member == shown)
            || (pane == SessionPane::Side
                && !kept.contains(shown)
                && !next.all.iter().any(|tab| tab == shown))
        {
            selected.insert(pane, shown.to_string());
            continue;
        }
        let before = pane_tabs(previous, pane);
        let index = before.iter().position(|tab| *tab == shown);
        let neighbour = index.and_then(|index| {
            let mut candidates: Vec<&str> = before[..index].iter().rev().copied().collect();
            candidates.extend(before.iter().skip(index + 1).copied());
            candidates
                .into_iter()
                .find(|tab| members.iter().any(|member| member == tab))
        });
        let fallback = neighbour.or_else(|| members.first().copied());
        if let Some(fallback) = fallback {
            selected.insert(pane, fallback.to_string());
        }
    }

    SessionTabs {
        all: next.all.clone(),
        active: next.active.clone(),
        panes: (!panes.is_empty()).then_some(panes),
        selected: (!selected.is_empty()).then_some(selected),
    }
}

/// 把标签移入指定分区并选中，对应 `moveSessionTab`。
pub fn move_session_tab(
    current: &SessionTabs,
    tab: &str,
    pane: SessionPane,
    before: Option<&str>,
) -> SessionTabs {
    let rest: Vec<String> = current
        .all
        .iter()
        .filter(|item| item.as_str() != tab)
        .cloned()
        .collect();
    let members: Vec<String> = rest
        .iter()
        .filter(|item| session_tab_pane(current, item) == pane)
        .cloned()
        .collect();
    let anchor = before.and_then(|before| {
        if members.iter().any(|member| member == before) {
            Some(before.to_string())
        } else {
            members.first().cloned()
        }
    });
    let last = members.last().cloned();
    let position = if let Some(anchor) = anchor {
        rest.iter()
            .position(|item| item == &anchor)
            .unwrap_or(rest.len())
    } else if let Some(last) = last {
        rest.iter()
            .position(|item| item == &last)
            .map(|index| index + 1)
            .unwrap_or(rest.len())
    } else {
        rest.len()
    };

    let mut panes = current.panes.clone().unwrap_or_default();
    panes.remove(tab);
    if pane != SessionPane::Side {
        panes.insert(tab.to_string(), pane);
    }

    let mut all = Vec::with_capacity(rest.len() + 1);
    all.extend_from_slice(&rest[..position]);
    all.push(tab.to_string());
    all.extend_from_slice(&rest[position..]);

    place_session_tabs(
        current,
        &SessionTabs {
            all,
            active: Some(tab.to_string()),
            panes: Some(panes),
            selected: None,
        },
        None,
    )
}

fn session_tab_preview(
    current: &SessionTabState,
    launchers: Option<&BTreeSet<String>>,
) -> Option<String> {
    if let Some(active) = &current.tabs.active {
        if launchers.is_some_and(|set| set.contains(active)) {
            return Some(active.clone());
        }
    }
    current.preview.clone().or_else(|| {
        launchers.and_then(|set| {
            current
                .tabs
                .all
                .iter()
                .find(|tab| set.contains(*tab))
                .cloned()
        })
    })
}

fn bare_tabs(all: Vec<String>, active: Option<String>) -> SessionTabs {
    SessionTabs {
        all,
        active,
        panes: None,
        selected: None,
    }
}

/// 预览某个标签：用新标签替换当前预览标签，对应 `previewSessionTab`。
pub fn preview_session_tab(current: &SessionTabState, tab: &str) -> SessionTabState {
    preview_session_tab_with_launchers(current, tab, &BTreeSet::new())
}

pub fn preview_session_tab_with_launchers(
    current: &SessionTabState,
    tab: &str,
    launchers: &BTreeSet<String>,
) -> SessionTabState {
    preview_session_tab_inner(current, tab, Some(launchers))
}

fn preview_session_tab_inner(
    current: &SessionTabState,
    tab: &str,
    launchers: Option<&BTreeSet<String>>,
) -> SessionTabState {
    let preview = session_tab_preview(current, launchers);
    let preview_index = preview
        .as_deref()
        .and_then(|item| current.tabs.all.iter().position(|tab| tab == item));
    let existing_index = current.tabs.all.iter().position(|item| item == tab);

    if existing_index.is_some() {
        if preview_index.is_none() || preview.as_deref() == Some(tab) {
            let keep_preview = (preview.as_deref() == Some(tab)).then(|| tab.to_string());
            return SessionTabState {
                tabs: bare_tabs(current.tabs.all.clone(), Some(tab.to_string())),
                preview: keep_preview,
            };
        }
        let preview = preview.clone().unwrap_or_default();
        return SessionTabState {
            tabs: bare_tabs(
                current
                    .tabs
                    .all
                    .iter()
                    .filter(|item| item.as_str() != preview)
                    .cloned()
                    .collect(),
                Some(tab.to_string()),
            ),
            preview: None,
        };
    }

    if preview_index.is_none() {
        let mut all = current.tabs.all.clone();
        all.push(tab.to_string());
        return SessionTabState {
            tabs: bare_tabs(all, Some(tab.to_string())),
            preview: Some(tab.to_string()),
        };
    }

    let index = preview_index.unwrap_or_default();
    let all = current
        .tabs
        .all
        .iter()
        .enumerate()
        .map(|(current_index, item)| {
            if current_index == index {
                tab.to_string()
            } else {
                item.clone()
            }
        })
        .collect();
    SessionTabState {
        tabs: bare_tabs(all, Some(tab.to_string())),
        preview: Some(tab.to_string()),
    }
}

/// 打开（固定）标签：`first` 把它放到最前并保留预览标签，对应 `openSessionTab`。
pub fn open_session_tab(current: &SessionTabState, tab: &str, first: bool) -> SessionTabState {
    open_session_tab_with_launchers(current, tab, &BTreeSet::new(), first)
}

pub fn open_session_tab_with_launchers(
    current: &SessionTabState,
    tab: &str,
    launchers: &BTreeSet<String>,
    first: bool,
) -> SessionTabState {
    let preview = session_tab_preview(current, Some(launchers));

    if first {
        let mut all = vec![tab.to_string()];
        all.extend(
            current
                .tabs
                .all
                .iter()
                .filter(|item| item.as_str() != tab)
                .cloned(),
        );
        return SessionTabState {
            tabs: bare_tabs(all, Some(tab.to_string())),
            preview,
        };
    }

    let preview_index = preview
        .as_deref()
        .and_then(|item| current.tabs.all.iter().position(|tab| tab == item));
    let existing_index = current.tabs.all.iter().position(|item| item == tab);

    if existing_index.is_some() {
        if preview_index.is_none() || preview.as_deref() == Some(tab) {
            return SessionTabState {
                tabs: bare_tabs(current.tabs.all.clone(), Some(tab.to_string())),
                preview: None,
            };
        }
        let preview = preview.as_deref().unwrap_or_default();
        return SessionTabState {
            tabs: bare_tabs(
                current
                    .tabs
                    .all
                    .iter()
                    .filter(|item| item.as_str() != preview)
                    .cloned()
                    .collect(),
                Some(tab.to_string()),
            ),
            preview: None,
        };
    }

    if preview_index.is_none() {
        let mut all = current.tabs.all.clone();
        all.push(tab.to_string());
        return SessionTabState {
            tabs: bare_tabs(all, Some(tab.to_string())),
            preview: None,
        };
    }

    let index = preview_index.unwrap_or_default();
    let all = current
        .tabs
        .all
        .iter()
        .enumerate()
        .map(|(current_index, item)| {
            if current_index == index {
                tab.to_string()
            } else {
                item.clone()
            }
        })
        .collect();
    SessionTabState {
        tabs: bare_tabs(all, Some(tab.to_string())),
        preview: None,
    }
}

/// 关闭标签并选出新的激活标签，对应 `closeSessionTab`。
pub fn close_session_tab(current: &SessionTabState, tab: &str) -> SessionTabState {
    let all: Vec<String> = current
        .tabs
        .all
        .iter()
        .filter(|item| item.as_str() != tab)
        .cloned()
        .collect();
    let preview = if current.preview.as_deref() == Some(tab) {
        None
    } else {
        current.preview.clone()
    };

    if current.tabs.active.as_deref() != Some(tab) {
        let mut tabs = current.tabs.clone();
        tabs.all = all;
        return SessionTabState { tabs, preview };
    }

    let pane = session_tab_pane(&current.tabs, tab);
    let members: Vec<String> = pane_tabs(&current.tabs, pane)
        .into_iter()
        .map(str::to_string)
        .collect();
    let index = members.iter().position(|item| item == tab);
    let other: Vec<String> = SessionPane::ALL
        .iter()
        .flat_map(|pane| {
            if *pane == session_tab_pane(&current.tabs, tab) {
                Vec::new()
            } else {
                session_pane_tab(&current.tabs, *pane)
                    .map(str::to_string)
                    .into_iter()
                    .collect()
            }
        })
        .collect();
    let next_active = index
        .and_then(|index| {
            if index > 0 {
                Some(members[index - 1].clone())
            } else {
                members.get(index + 1).cloned()
            }
        })
        .or_else(|| {
            other
                .into_iter()
                .find(|item| all.iter().any(|tab| tab == item))
        })
        .or_else(|| all.first().cloned());

    let mut tabs = current.tabs.clone();
    tabs.all = all;
    tabs.active = next_active;
    SessionTabState { tabs, preview }
}

// ---------------------------------------------------------------------------
// 标签类型与持久化（对应 `tabs/schema.ts` 与 `tabs/tabs.tsx`）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionTab {
    pub server: String,
    pub session_id: String,
    pub route_session_id: Option<String>,
    pub route_parent_id: Option<String>,
}

impl SessionTab {
    pub fn new(server: impl Into<String>, session_id: impl Into<String>) -> Self {
        Self {
            server: server.into(),
            session_id: session_id.into(),
            route_session_id: None,
            route_parent_id: None,
        }
    }

    /// 对应 `withRoute`：路由等于会话本身时丢弃路由，没有路由时丢弃父会话。
    pub fn normalized(&self) -> Self {
        let route = self
            .route_session_id
            .as_deref()
            .filter(|route| !route.is_empty() && *route != self.session_id);
        let Some(route) = route else {
            return Self {
                server: self.server.clone(),
                session_id: self.session_id.clone(),
                route_session_id: None,
                route_parent_id: None,
            };
        };
        Self {
            server: self.server.clone(),
            session_id: self.session_id.clone(),
            route_session_id: Some(route.to_string()),
            route_parent_id: self
                .route_parent_id
                .as_deref()
                .filter(|parent| !parent.is_empty())
                .map(str::to_string),
        }
    }

    pub fn from_json(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        if let Some(kind) = object.get("type").and_then(Value::as_str) {
            if kind != "session" {
                return None;
            }
        }
        let server = object.get("server")?.as_str()?.to_string();
        let session_id = object.get("sessionId")?.as_str()?.to_string();
        let route_session_id = object
            .get("routeSessionId")
            .and_then(Value::as_str)
            .map(str::to_string);
        let route_parent_id = object
            .get("routeParentId")
            .and_then(Value::as_str)
            .map(str::to_string);
        Some(
            Self {
                server,
                session_id,
                route_session_id,
                route_parent_id,
            }
            .normalized(),
        )
    }

    pub fn to_json(&self) -> Value {
        let normalized = self.normalized();
        let mut object = Map::new();
        object.insert("type".into(), "session".into());
        object.insert("server".into(), normalized.server.into());
        object.insert("sessionId".into(), normalized.session_id.into());
        if let Some(route) = normalized.route_session_id {
            object.insert("routeSessionId".into(), route.into());
        }
        if let Some(parent) = normalized.route_parent_id {
            object.insert("routeParentId".into(), parent.into());
        }
        Value::Object(object)
    }
}

fn same_session_tab(first: &SessionTab, second: &SessionTab) -> bool {
    first.server == second.server && first.session_id == second.session_id
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpSelection {
    pub target: String,
    pub states: BTreeMap<String, bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DraftTab {
    pub draft_id: String,
    pub server: String,
    pub directory: String,
    pub worktree: Option<String>,
    pub branch: Option<String>,
    pub mcp: Option<McpSelection>,
}

impl DraftTab {
    pub fn new(
        draft_id: impl Into<String>,
        server: impl Into<String>,
        directory: impl Into<String>,
    ) -> Self {
        Self {
            draft_id: draft_id.into(),
            server: server.into(),
            directory: directory.into(),
            worktree: None,
            branch: None,
            mcp: None,
        }
    }

    pub fn from_json(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        if let Some(kind) = object.get("type").and_then(Value::as_str) {
            if kind != "draft" {
                return None;
            }
        }
        let draft_id = object.get("draftID")?.as_str()?.to_string();
        let server = object.get("server")?.as_str()?.to_string();
        let directory = object.get("directory")?.as_str()?.to_string();
        let worktree = object
            .get("worktree")
            .and_then(Value::as_str)
            .map(str::to_string);
        let branch = object
            .get("branch")
            .and_then(Value::as_str)
            .map(str::to_string);
        let mcp = object.get("mcp").and_then(Value::as_object).and_then(|raw| {
            let target = raw.get("target")?.as_str()?.to_string();
            let states = raw
                .get("states")
                .and_then(Value::as_object)
                .map(|states| {
                    states
                        .iter()
                        .filter_map(|(key, value)| {
                            value.as_bool().map(|flag| (key.clone(), flag))
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(McpSelection { target, states })
        });
        Some(Self {
            draft_id,
            server,
            directory,
            worktree,
            branch,
            mcp,
        })
    }

    pub fn to_json(&self) -> Value {
        let mut object = Map::new();
        object.insert("type".into(), "draft".into());
        object.insert("draftID".into(), self.draft_id.clone().into());
        object.insert("server".into(), self.server.clone().into());
        object.insert("directory".into(), self.directory.clone().into());
        if let Some(worktree) = &self.worktree {
            object.insert("worktree".into(), worktree.clone().into());
        }
        if let Some(branch) = &self.branch {
            object.insert("branch".into(), branch.clone().into());
        }
        if let Some(mcp) = &self.mcp {
            let states = mcp
                .states
                .iter()
                .map(|(key, value)| (key.clone(), Value::Bool(*value)))
                .collect::<Map<_, _>>();
            let mut raw = Map::new();
            raw.insert("target".into(), mcp.target.clone().into());
            raw.insert("states".into(), Value::Object(states));
            object.insert("mcp".into(), Value::Object(raw));
        }
        Value::Object(object)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tab {
    Session(SessionTab),
    Draft(DraftTab),
}

impl Tab {
    pub fn session(server: impl Into<String>, session_id: impl Into<String>) -> Self {
        Self::Session(SessionTab::new(server, session_id))
    }

    pub fn draft(draft_id: impl Into<String>, server: impl Into<String>, directory: impl Into<String>) -> Self {
        Self::Draft(DraftTab::new(draft_id, server, directory))
    }

    pub fn session_tab(&self) -> Option<&SessionTab> {
        match self {
            Self::Session(tab) => Some(tab),
            Self::Draft(_) => None,
        }
    }

    pub fn draft_tab(&self) -> Option<&DraftTab> {
        match self {
            Self::Session(_) => None,
            Self::Draft(tab) => Some(tab),
        }
    }

    pub fn from_json(value: &Value) -> Option<Self> {
        match value.get("type").and_then(Value::as_str)? {
            "session" => SessionTab::from_json(value).map(Self::Session),
            "draft" => DraftTab::from_json(value).map(Self::Draft),
            _ => None,
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Self::Session(tab) => tab.to_json(),
            Self::Draft(tab) => tab.to_json(),
        }
    }

    pub fn key(&self) -> String {
        tab_key(self)
    }

    pub fn href(&self) -> String {
        tab_href(self)
    }
}

fn base64url_encode(value: &str) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let bytes = value.as_bytes();
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (first << 16) | (second << 8) | third;
        encoded.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        encoded.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            encoded.push(ALPHABET[((triple >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            encoded.push(ALPHABET[(triple & 0x3f) as usize] as char);
        }
    }
    encoded
}

fn encode_uri_component(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            encoded.push(byte as char);
        } else {
            encoded.push('%');
            encoded.push(HEX[(byte >> 4) as usize] as char);
            encoded.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    encoded
}

/// 会话路由，对应 `routes/session.ts` 的 `sessionHref`。
pub fn session_href(server: &str, session_id: &str) -> String {
    format!("/server/{}/session/{session_id}", base64url_encode(server))
}

/// 草稿路由，对应 `tabs/tabs.tsx` 的 `draftHref`。
pub fn draft_href(draft_id: &str) -> String {
    format!("/new-session?draftId={}", encode_uri_component(draft_id))
}

/// 标签要跳转的地址；会话标签优先跳到子会话路由。
pub fn tab_href(tab: &Tab) -> String {
    match tab {
        Tab::Draft(draft) => draft_href(&draft.draft_id),
        Tab::Session(tab) => {
            let session_id = tab
                .route_session_id
                .as_deref()
                .unwrap_or(&tab.session_id);
            session_href(&tab.server, session_id)
        }
    }
}

/// 标签在持久化和激活态比较里的唯一键；会话标签不受子路由影响。
pub fn tab_key(tab: &Tab) -> String {
    match tab {
        Tab::Draft(draft) => format!("draft:{}", draft.draft_id),
        Tab::Session(tab) => format!("{}\n{}", tab.server, session_href(&tab.server, &tab.session_id)),
    }
}

pub fn tab_matches_route(tab: &Tab, route: &Route) -> bool {
    match (tab, route) {
        (Tab::Draft(tab), Route::NewSession { draft_id: Some(id) }) => &tab.draft_id == id,
        (Tab::Session(tab), Route::Session { server, session_id }) => {
            &tab.server == server
                && (&tab.session_id == session_id
                    || tab.route_session_id.as_deref() == Some(session_id.as_str()))
        }
        _ => false,
    }
}

pub fn find_session_tab<'a>(
    tabs: &'a [Tab],
    server: &str,
    session_id: &str,
) -> Option<&'a SessionTab> {
    tabs.iter().find_map(|tab| {
        let Tab::Session(tab) = tab else {
            return None;
        };
        (tab.server == server
            && (tab.session_id == session_id
                || tab.route_session_id.as_deref() == Some(session_id)))
        .then_some(tab)
    })
}

pub fn session_id_has_open_tab(tabs: &[Tab], server: &str, session_id: &str) -> bool {
    find_session_tab(tabs, server, session_id).is_some()
}

pub fn session_has_open_tab(tabs: &[Tab], server: &str, session_id: &str) -> bool {
    session_id_has_open_tab(tabs, server, session_id)
}

/// 同一位置最新的草稿标签，对应 `findDraftTab`。
pub fn find_draft_tab<'a>(tabs: &'a [Tab], server: &str, directory: &str) -> Option<&'a DraftTab> {
    tabs.iter().rev().find_map(|tab| match tab {
        Tab::Draft(draft) if draft.server == server && draft.directory == directory => Some(draft),
        _ => None,
    })
}

// ---------------------------------------------------------------------------
// 预览状态机（对应 `tabs/preview-machine.ts`）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub enum PreviewState {
    #[default]
    Idle,
    Previewing(SessionTab),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreviewEvent {
    Open(SessionTab),
    Release,
    Activate(Tab),
    Keep(SessionTab),
    Route {
        session_id: String,
        parent_id: Option<String>,
    },
}

pub const INITIAL_PREVIEW_STATE: PreviewState = PreviewState::Idle;

pub fn current_preview(state: &PreviewState) -> Option<&SessionTab> {
    match state {
        PreviewState::Previewing(tab) => Some(tab),
        PreviewState::Idle => None,
    }
}

fn matches_session_preview(state: &PreviewState, tab: &SessionTab) -> bool {
    current_preview(state).is_some_and(|current| same_session_tab(current, tab))
}

pub fn matches_preview(state: &PreviewState, tab: &Tab) -> bool {
    match tab {
        Tab::Session(tab) => matches_session_preview(state, tab),
        Tab::Draft(_) => false,
    }
}

pub fn transition_preview(state: PreviewState, event: PreviewEvent) -> PreviewState {
    match event {
        PreviewEvent::Open(tab) => {
            if matches_session_preview(&state, &tab) {
                state
            } else {
                PreviewState::Previewing(tab)
            }
        }
        PreviewEvent::Release => {
            if matches!(state, PreviewState::Idle) {
                state
            } else {
                PreviewState::Idle
            }
        }
        PreviewEvent::Activate(tab) => {
            if matches!(state, PreviewState::Idle) {
                state
            } else if matches_preview(&state, &tab) {
                state
            } else {
                PreviewState::Idle
            }
        }
        PreviewEvent::Keep(tab) => {
            if matches!(state, PreviewState::Idle) {
                state
            } else if matches_session_preview(&state, &tab) {
                PreviewState::Idle
            } else {
                state
            }
        }
        PreviewEvent::Route {
            session_id,
            parent_id,
        } => {
            let PreviewState::Previewing(tab) = &state else {
                return state;
            };
            let same = session_id == tab.session_id;
            let route_session_id = if same { None } else { Some(session_id) };
            let route_parent_id = if same { None } else { parent_id };
            if tab.route_session_id == route_session_id && tab.route_parent_id == route_parent_id {
                return state;
            }
            let mut next = tab.clone();
            next.route_session_id = route_session_id;
            next.route_parent_id = route_parent_id;
            PreviewState::Previewing(next)
        }
    }
}

// ---------------------------------------------------------------------------
// 最近关闭标签页栈（对应 `tabs/closed.ts`）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct TabInfo {
    pub title: Option<String>,
    pub directory: Option<String>,
    pub prompted: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClosedTab {
    pub tab: SessionTab,
    pub index: usize,
    pub info: Option<TabInfo>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct TakenClosedTab {
    pub entry: Option<ClosedTab>,
    pub stack: Vec<ClosedTab>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NextTab<'a> {
    /// 关闭的不是当前标签，路由保持不动。
    Stay,
    Select(&'a Tab),
    /// 关闭后没有剩余标签，回到首页。
    Clear,
}

fn is_open(tabs: &[Tab], target: &SessionTab) -> bool {
    tabs.iter().any(|tab| {
        tab.session_tab()
            .is_some_and(|session| same_session_tab(session, target))
    })
}

/// 记录一个关闭的会话标签；草稿标签关闭即删除，不进入栈。
pub fn push_closed_tab(
    stack: &[ClosedTab],
    tab: &Tab,
    index: usize,
    info: Option<TabInfo>,
) -> Vec<ClosedTab> {
    let Some(session) = tab.session_tab() else {
        return stack.to_vec();
    };
    let mut next: Vec<ClosedTab> = stack
        .iter()
        .filter(|entry| !same_session_tab(&entry.tab, session))
        .cloned()
        .collect();
    next.push(ClosedTab {
        tab: session.clone(),
        index,
        info,
    });
    if next.len() > CLOSED_TAB_LIMIT {
        let excess = next.len() - CLOSED_TAB_LIMIT;
        next.drain(..excess);
    }
    next
}

/// 最近关闭且当前没打开的标签，按最近优先。
pub fn list_closed_tabs<'a>(stack: &'a [ClosedTab], tabs: &[Tab]) -> Vec<&'a ClosedTab> {
    let mut seen = BTreeSet::new();
    stack
        .iter()
        .rev()
        .filter(|entry| {
            let key = (entry.tab.server.as_str(), entry.tab.session_id.as_str());
            if !seen.insert(key) {
                return false;
            }
            !is_open(tabs, &entry.tab)
        })
        .collect()
}

/// 取出一个最近关闭的标签；没有目标时跳过已重新打开的旧条目。
pub fn take_closed_tab(
    stack: &[ClosedTab],
    tabs: &[Tab],
    target: Option<&SessionTab>,
) -> TakenClosedTab {
    if let Some(target) = target {
        let Some(index) = stack
            .iter()
            .rposition(|entry| same_session_tab(&entry.tab, target))
        else {
            return TakenClosedTab {
                entry: None,
                stack: stack.to_vec(),
            };
        };
        let entry = &stack[index];
        if is_open(tabs, &entry.tab) {
            return TakenClosedTab {
                entry: None,
                stack: stack.to_vec(),
            };
        }
        let mut remaining = stack.to_vec();
        remaining.remove(index);
        return TakenClosedTab {
            entry: Some(entry.clone()),
            stack: remaining,
        };
    }

    let mut remaining = stack.to_vec();
    while let Some(entry) = remaining.pop() {
        if !is_open(tabs, &entry.tab) {
            return TakenClosedTab {
                entry: Some(entry),
                stack: remaining,
            };
        }
    }
    TakenClosedTab {
        entry: None,
        stack: remaining,
    }
}

pub fn remove_closed_tabs(stack: &[ClosedTab], server: &str, session_ids: &[String]) -> Vec<ClosedTab> {
    let removed: BTreeSet<&str> = session_ids.iter().map(String::as_str).collect();
    stack
        .iter()
        .filter(|entry| {
            entry.tab.server != server || !removed.contains(entry.tab.session_id.as_str())
        })
        .cloned()
        .collect()
}

/// 关闭 `index` 处标签后应跳转的相邻标签。
pub fn next_tab_after_close<'a>(
    tabs: &'a [Tab],
    index: usize,
    active: bool,
) -> NextTab<'a> {
    if !active {
        return NextTab::Stay;
    }
    if let Some(tab) = tabs.get(index + 1) {
        return NextTab::Select(tab);
    }
    if index > 0 {
        if let Some(tab) = tabs.get(index - 1) {
            return NextTab::Select(tab);
        }
    }
    NextTab::Clear
}

// ---------------------------------------------------------------------------
// 草稿提升状态机（对应 `tabs/promotion-machine.ts`）
// ---------------------------------------------------------------------------

/// 输入框快照。具体结构由输入框模块负责，这里按不透明 JSON 载荷保存，
/// 以便纯状态机在驱动层之间原样搬运。
pub type ComposerSnapshot = Value;

/// 等待转正为新会话的草稿快照。
#[derive(Clone, Debug, PartialEq)]
pub struct PendingSession {
    pub draft: DraftTab,
    pub composer: ComposerSnapshot,
}

/// 提升条目的阶段；`complete` 与 `rollback` 各自先抢占条目，只有一方能收尾。
#[derive(Clone, Debug, PartialEq)]
pub enum PromotionPhase {
    Preparing,
    Completing {
        target: ComposerSnapshot,
    },
    RollingBack {
        worktree: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct PromotionEntry {
    pub attempt: u64,
    pub session: SessionTab,
    pub pending: PendingSession,
    pub phase: PromotionPhase,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TabPromotionState {
    Active {
        attempt: u64,
        entries: BTreeMap<String, PromotionEntry>,
    },
    Disposed,
}

impl Default for TabPromotionState {
    fn default() -> Self {
        Self::Active {
            attempt: 0,
            entries: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum TabPromotionEvent {
    Prepare {
        key: String,
        session: SessionTab,
        pending: PendingSession,
    },
    CompleteStart {
        key: String,
        attempt: u64,
        target: ComposerSnapshot,
    },
    CompleteSettled {
        key: String,
        attempt: u64,
    },
    RollbackStart {
        key: String,
        attempt: u64,
        worktree: Option<String>,
    },
    /// `open` 表示回滚提交时待转正会话标签是否仍在标签条上。
    RollbackSettled {
        key: String,
        attempt: u64,
        open: bool,
    },
    /// 会话标签被永久移除（归档、删除或不可用），而不是用户关闭。
    Abandon {
        keys: Vec<String>,
    },
    AbandonServer {
        server: String,
    },
    KeepServers {
        servers: BTreeSet<String>,
    },
    Dispose,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TabPromotionEffect {
    ComposerTransfer {
        composer: ComposerSnapshot,
        target: ComposerSnapshot,
    },
    ComposerRecover {
        draft: DraftTab,
        composer: ComposerSnapshot,
    },
    TabRestore {
        key: String,
        session: SessionTab,
        draft: DraftTab,
    },
    SessionCleanup {
        key: String,
        session: SessionTab,
    },
    DraftDispose {
        draft: DraftTab,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct TabPromotionTransition {
    pub state: TabPromotionState,
    pub effects: Vec<TabPromotionEffect>,
}

/// 清理会话内存或持久化草稿要等移除屏幕的转换提交后再执行。
pub fn runs_after_commit(effect: &TabPromotionEffect) -> bool {
    matches!(
        effect,
        TabPromotionEffect::SessionCleanup { .. } | TabPromotionEffect::DraftDispose { .. }
    )
}

/// 正在替代被提升草稿显示的待转正会话。
pub fn pending_promotion<'a>(
    state: &'a TabPromotionState,
    key: &str,
) -> Option<&'a PendingSession> {
    match state {
        TabPromotionState::Active { entries, .. } => entries.get(key).map(|entry| &entry.pending),
        TabPromotionState::Disposed => None,
    }
}

/// 进行中的提升是否仍占着该草稿：草稿标签在会话导航提交前就离开标签条，
/// 这段时间草稿路由不能回落首页。
pub fn promotion_holds_draft(state: &TabPromotionState, draft_id: &str) -> bool {
    match state {
        TabPromotionState::Active { entries, .. } => entries
            .values()
            .any(|entry| entry.pending.draft.draft_id == draft_id),
        TabPromotionState::Disposed => false,
    }
}

fn promotion_unchanged(state: TabPromotionState) -> TabPromotionTransition {
    TabPromotionTransition {
        state,
        effects: Vec::new(),
    }
}

fn remove_promotions(state: &TabPromotionState, keys: &[String]) -> TabPromotionState {
    let TabPromotionState::Active { attempt, entries } = state else {
        return TabPromotionState::Disposed;
    };
    TabPromotionState::Active {
        attempt: *attempt,
        entries: entries
            .iter()
            .filter(|(key, _)| !keys.iter().any(|removed| removed == *key))
            .map(|(key, entry)| (key.clone(), entry.clone()))
            .collect(),
    }
}

fn abandon_promotions(
    state: TabPromotionState,
    matched: &[String],
) -> TabPromotionTransition {
    let TabPromotionState::Active { entries, .. } = &state else {
        return promotion_unchanged(state);
    };
    if matched.is_empty() {
        return promotion_unchanged(state);
    }
    let effects = matched
        .iter()
        .filter_map(|key| entries.get(key).map(|entry| (key, entry)))
        .flat_map(|(key, entry)| {
            [
                TabPromotionEffect::SessionCleanup {
                    key: key.clone(),
                    session: entry.session.clone(),
                },
                TabPromotionEffect::DraftDispose {
                    draft: entry.pending.draft.clone(),
                },
            ]
        })
        .collect();
    TabPromotionTransition {
        state: remove_promotions(&state, matched),
        effects,
    }
}

pub fn transition_tab_promotion(
    state: TabPromotionState,
    event: TabPromotionEvent,
) -> TabPromotionTransition {
    if matches!(state, TabPromotionState::Disposed) {
        return promotion_unchanged(state);
    }
    if matches!(event, TabPromotionEvent::Dispose) {
        return TabPromotionTransition {
            state: TabPromotionState::Disposed,
            effects: Vec::new(),
        };
    }
    if let TabPromotionEvent::Prepare {
        key,
        session,
        pending,
    } = event
    {
        let TabPromotionState::Active { attempt, entries } = state else {
            return promotion_unchanged(state);
        };
        let next_attempt = attempt + 1;
        let effects = entries
            .get(&key)
            .map(|previous| {
                vec![TabPromotionEffect::DraftDispose {
                    draft: previous.pending.draft.clone(),
                }]
            })
            .unwrap_or_default();
        let mut next_entries = entries;
        next_entries.insert(
            key,
            PromotionEntry {
                attempt: next_attempt,
                session,
                pending,
                phase: PromotionPhase::Preparing,
            },
        );
        return TabPromotionTransition {
            state: TabPromotionState::Active {
                attempt: next_attempt,
                entries: next_entries,
            },
            effects,
        };
    }

    match event {
        TabPromotionEvent::Abandon { keys } => {
            let matched = match &state {
                TabPromotionState::Active { entries, .. } => entries
                    .keys()
                    .filter(|key| keys.iter().any(|abandon| abandon == *key))
                    .cloned()
                    .collect::<Vec<_>>(),
                TabPromotionState::Disposed => Vec::new(),
            };
            return abandon_promotions(state, &matched);
        }
        TabPromotionEvent::AbandonServer { server } => {
            let matched = match &state {
                TabPromotionState::Active { entries, .. } => entries
                    .iter()
                    .filter(|(_, entry)| entry.session.server == server)
                    .map(|(key, _)| key.clone())
                    .collect::<Vec<_>>(),
                TabPromotionState::Disposed => Vec::new(),
            };
            return abandon_promotions(state, &matched);
        }
        TabPromotionEvent::KeepServers { servers } => {
            let matched = match &state {
                TabPromotionState::Active { entries, .. } => entries
                    .iter()
                    .filter(|(_, entry)| !servers.contains(&entry.session.server))
                    .map(|(key, _)| key.clone())
                    .collect::<Vec<_>>(),
                TabPromotionState::Disposed => Vec::new(),
            };
            return abandon_promotions(state, &matched);
        }
        _ => {}
    }

    let TabPromotionState::Active { attempt, entries } = state else {
        return promotion_unchanged(state);
    };
    let key = match &event {
        TabPromotionEvent::CompleteStart { key, .. }
        | TabPromotionEvent::CompleteSettled { key, .. }
        | TabPromotionEvent::RollbackStart { key, .. }
        | TabPromotionEvent::RollbackSettled { key, .. } => key.clone(),
        _ => return promotion_unchanged(TabPromotionState::Active { attempt, entries }),
    };
    let event_attempt = match &event {
        TabPromotionEvent::CompleteStart { attempt, .. }
        | TabPromotionEvent::CompleteSettled { attempt, .. }
        | TabPromotionEvent::RollbackStart { attempt, .. }
        | TabPromotionEvent::RollbackSettled { attempt, .. } => *attempt,
        _ => return promotion_unchanged(TabPromotionState::Active { attempt, entries }),
    };
    let Some(entry) = entries.get(&key).cloned() else {
        return promotion_unchanged(TabPromotionState::Active { attempt, entries });
    };
    if entry.attempt != event_attempt {
        return promotion_unchanged(TabPromotionState::Active { attempt, entries });
    }

    match event {
        TabPromotionEvent::CompleteStart {
            key,
            target,
            ..
        } => {
            if entry.phase != PromotionPhase::Preparing {
                return promotion_unchanged(TabPromotionState::Active { attempt, entries });
            }
            let mut next_entries = entries;
            next_entries.insert(
                key,
                PromotionEntry {
                    phase: PromotionPhase::Completing { target },
                    ..entry
                },
            );
            TabPromotionTransition {
                state: TabPromotionState::Active {
                    attempt,
                    entries: next_entries,
                },
                effects: Vec::new(),
            }
        }
        TabPromotionEvent::RollbackStart {
            key,
            worktree,
            ..
        } => {
            if entry.phase != PromotionPhase::Preparing {
                return promotion_unchanged(TabPromotionState::Active { attempt, entries });
            }
            let mut next_entries = entries;
            next_entries.insert(
                key,
                PromotionEntry {
                    phase: PromotionPhase::RollingBack { worktree },
                    ..entry
                },
            );
            TabPromotionTransition {
                state: TabPromotionState::Active {
                    attempt,
                    entries: next_entries,
                },
                effects: Vec::new(),
            }
        }
        TabPromotionEvent::CompleteSettled { .. } => {
            let PromotionPhase::Completing { target } = entry.phase else {
                return promotion_unchanged(TabPromotionState::Active { attempt, entries });
            };
            let effects = vec![
                TabPromotionEffect::ComposerTransfer {
                    composer: entry.pending.composer.clone(),
                    target,
                },
                TabPromotionEffect::DraftDispose {
                    draft: entry.pending.draft.clone(),
                },
            ];
            TabPromotionTransition {
                state: remove_promotions(
                    &TabPromotionState::Active {
                        attempt,
                        entries: entries.clone(),
                    },
                    &[key],
                ),
                effects,
            }
        }
        TabPromotionEvent::RollbackSettled { key, open, .. } => {
            let PromotionPhase::RollingBack { worktree } = entry.phase else {
                return promotion_unchanged(TabPromotionState::Active { attempt, entries });
            };
            let cleanup = TabPromotionEffect::SessionCleanup {
                key: key.clone(),
                session: entry.session.clone(),
            };
            let draft = entry.pending.draft.clone();
            let effects = if open {
                let restored = match worktree {
                    Some(worktree) => DraftTab {
                        worktree: Some(worktree),
                        branch: None,
                        ..draft.clone()
                    },
                    None => draft.clone(),
                };
                vec![
                    TabPromotionEffect::ComposerRecover {
                        draft: draft.clone(),
                        composer: entry.pending.composer.clone(),
                    },
                    TabPromotionEffect::TabRestore {
                        key: key.clone(),
                        session: entry.session.clone(),
                        draft: restored,
                    },
                    cleanup,
                ]
            } else {
                vec![
                    cleanup,
                    TabPromotionEffect::DraftDispose { draft },
                ]
            };
            TabPromotionTransition {
                state: remove_promotions(
                    &TabPromotionState::Active {
                        attempt,
                        entries: entries.clone(),
                    },
                    &[key],
                ),
                effects,
            }
        }
        _ => promotion_unchanged(TabPromotionState::Active { attempt, entries }),
    }
}

/// 会话标签的持久化键，对应 `tabKey({ type: "session", ... })`。
pub fn session_tab_key(tab: &SessionTab) -> String {
    tab_key(&Tab::Session(tab.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn side_tabs(all: &[&str], active: Option<&str>) -> SessionTabs {
        SessionTabs {
            all: all.iter().map(|tab| (*tab).to_string()).collect(),
            active: active.map(str::to_string),
            panes: None,
            selected: None,
        }
    }

    #[test]
    fn place_tabs_keeps_existing_panes_and_routes_new_tabs() {
        let previous = SessionTabs {
            all: vec!["file:1".into(), "a".into()],
            active: Some("file:1".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: Some([(SessionPane::Split, "file:1".into())].into()),
        };
        let next = side_tabs(&["file:1", "a", "b"], Some("b"));
        let placed = place_session_tabs(&previous, &next, None);

        assert_eq!(placed.all, next.all);
        assert_eq!(session_tab_pane(&placed, "file:1"), SessionPane::Split);
        assert_eq!(session_tab_pane(&placed, "b"), SessionPane::Side);
        let selected = placed.selected.unwrap();
        assert_eq!(selected.get(&SessionPane::Split).map(String::as_str), Some("file:1"));
        assert_eq!(selected.get(&SessionPane::Side).map(String::as_str), Some("b"));

        let targeted = place_session_tabs(&previous, &next, Some(SessionPane::Bottom));
        assert_eq!(session_tab_pane(&targeted, "b"), SessionPane::Bottom);
        assert_eq!(
            targeted
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side))
                .map(String::as_str),
            Some("a")
        );
    }

    #[test]
    fn place_tabs_replaces_in_place_and_follows_plugin_sibling() {
        let previous = SessionTabs {
            all: vec!["file:1".into()],
            active: None,
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let replaced = place_session_tabs(&previous, &side_tabs(&["file:2"], None), None);
        assert_eq!(session_tab_pane(&replaced, "file:2"), SessionPane::Split);

        let with_two = SessionTabs {
            all: vec!["file:1".into(), "x".into()],
            active: None,
            panes: Some([("file:1".to_string(), SessionPane::Bottom)].into()),
            selected: None,
        };
        let sibling = place_session_tabs(&with_two, &side_tabs(&["file:1", "x", "file:2"], None), None);
        assert_eq!(session_tab_pane(&sibling, "file:2"), SessionPane::Bottom);
    }

    #[test]
    fn place_tabs_falls_back_to_nearest_neighbour_for_remaining_pane() {
        let previous = SessionTabs {
            all: vec!["a".into(), "b".into()],
            active: Some("a".into()),
            panes: None,
            selected: Some([
                (SessionPane::Side, "a".into()),
                (SessionPane::Split, "b".into()),
            ].into()),
        };
        let next = side_tabs(&["b"], Some("b"));
        let placed = place_session_tabs(&previous, &next, None);
        assert_eq!(session_pane_tab(&placed, SessionPane::Side), None);
        assert_eq!(
            placed
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side)),
            None
        );
    }

    #[test]
    fn move_tab_between_panes_and_back_to_side() {
        let current = SessionTabs {
            all: vec!["a".into(), "file:1".into(), "b".into()],
            active: Some("a".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let moved = move_session_tab(&current, "a", SessionPane::Split, Some("file:1"));
        assert_eq!(moved.all, vec!["a", "file:1", "b"]);
        assert_eq!(moved.active.as_deref(), Some("a"));
        assert_eq!(session_tab_pane(&moved, "a"), SessionPane::Split);
        assert_eq!(session_tab_pane(&moved, "file:1"), SessionPane::Split);
        assert_eq!(
            moved
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side))
                .map(String::as_str),
            Some("b")
        );

        let from_split = SessionTabs {
            all: vec!["file:1".into(), "x".into()],
            active: Some("file:1".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let moved_side = move_session_tab(&from_split, "file:1", SessionPane::Side, None);
        assert_eq!(moved_side.all, vec!["x", "file:1"]);
        assert_eq!(session_tab_pane(&moved_side, "file:1"), SessionPane::Side);
        assert_eq!(moved_side.panes, None);
    }

    #[test]
    fn preview_replaces_current_preview_and_honours_launchers() {
        let current = SessionTabState {
            tabs: side_tabs(&["launcher", "old"], Some("old")),
            preview: Some("old".into()),
        };
        let next = preview_session_tab(&current, "new");
        assert_eq!(next.tabs.all, vec!["launcher", "new"]);
        assert_eq!(next.tabs.active.as_deref(), Some("new"));
        assert_eq!(next.preview.as_deref(), Some("new"));

        let launchers: BTreeSet<String> = ["launcher".to_string()].into();
        let reopened = preview_session_tab_with_launchers(
            &SessionTabState {
                tabs: side_tabs(&["launcher", "old"], Some("old")),
                preview: Some("old".into()),
            },
            "launcher",
            &launchers,
        );
        assert!(reopened.tabs.all.contains(&"launcher".to_string()));
        assert!(!reopened.tabs.all.contains(&"old".to_string()));
        assert_eq!(reopened.preview, None);

        let launcher_active = SessionTabState {
            tabs: side_tabs(&["launcher"], Some("launcher")),
            preview: None,
        };
        let replaced = preview_session_tab_with_launchers(&launcher_active, "next", &launchers);
        assert_eq!(replaced.tabs.all, vec!["next"]);
        assert_eq!(replaced.preview.as_deref(), Some("next"));
    }

    #[test]
    fn open_tab_first_and_preview_semantics() {
        let current = SessionTabState {
            tabs: side_tabs(&["a", "b"], Some("a")),
            preview: Some("b".into()),
        };
        let first = open_session_tab(&current, "c", true);
        assert_eq!(first.tabs.all, vec!["c", "a", "b"]);
        assert_eq!(first.preview.as_deref(), Some("b"));

        let existing = open_session_tab(&current, "b", false);
        assert_eq!(existing.tabs.all, vec!["a", "b"]);
        assert_eq!(existing.tabs.active.as_deref(), Some("b"));
        assert_eq!(existing.preview, None);

        let appended = open_session_tab(&SessionTabState {
            tabs: side_tabs(&["a"], Some("a")),
            preview: Some("a".into()),
        }, "b", false);
        assert_eq!(appended.tabs.all, vec!["a", "b"]);
        assert_eq!(appended.preview, None);
    }

    #[test]
    fn close_tab_picks_previous_then_next_then_other_pane() {
        let state = SessionTabState {
            tabs: side_tabs(&["a", "b", "c"], Some("b")),
            preview: Some("c".into()),
        };
        let closed = close_session_tab(&state, "b");
        assert_eq!(closed.tabs.all, vec!["a", "c"]);
        assert_eq!(closed.tabs.active.as_deref(), Some("a"));
        assert_eq!(closed.preview.as_deref(), Some("c"));

        let first = close_session_tab(
            &SessionTabState {
                tabs: side_tabs(&["a", "b"], Some("a")),
                preview: None,
            },
            "a",
        );
        assert_eq!(first.tabs.active.as_deref(), Some("b"));

        let panned = SessionTabState {
            tabs: SessionTabs {
                all: vec!["a".into(), "b".into()],
                active: Some("b".into()),
                panes: Some([("b".to_string(), SessionPane::Split)].into()),
                selected: Some([(SessionPane::Side, "a".into())].into()),
            },
            preview: None,
        };
        let closed_panned = close_session_tab(&panned, "b");
        assert_eq!(closed_panned.tabs.active.as_deref(), Some("a"));

        let last = close_session_tab(
            &SessionTabState {
                tabs: side_tabs(&["only"], Some("only")),
                preview: None,
            },
            "only",
        );
        assert_eq!(last.tabs.active, None);
    }

    #[test]
    fn session_tab_routes_and_round_trip() {
        let raw = json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
            "routeSessionId": "s1",
            "routeParentId": "p1",
        });
        let tab = SessionTab::from_json(&raw).unwrap();
        assert_eq!(tab.route_session_id, None);
        assert_eq!(tab.route_parent_id, None);
        assert_eq!(tab.to_json(), json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
        }));

        let child = json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
            "routeSessionId": "child",
            "routeParentId": "p1",
        });
        let decoded = Tab::from_json(&child).unwrap();
        assert_eq!(decoded.to_json(), child);
        assert_eq!(
            tab_href(&decoded),
            "/server/bG9jYWw/session/child"
        );
        assert_eq!(
            tab_key(&decoded),
            "local\n/server/bG9jYWw/session/s1"
        );

        let draft = json!({
            "type": "draft",
            "draftID": "d 中",
            "server": "local",
            "directory": "D:/work",
            "worktree": "wt",
            "mcp": { "target": "local", "states": { "a": true } },
        });
        let decoded_draft = Tab::from_json(&draft).unwrap();
        assert_eq!(decoded_draft.to_json(), draft);
        assert_eq!(
            tab_href(&decoded_draft),
            "/new-session?draftId=d%20%E4%B8%AD"
        );
        assert_eq!(tab_key(&decoded_draft), "draft:d 中");
    }

    #[test]
    fn find_helpers_match_session_and_draft() {
        let tabs = vec![
            Tab::Session(SessionTab {
                server: "local".into(),
                session_id: "s1".into(),
                route_session_id: Some("child".into()),
                route_parent_id: None,
            }),
            Tab::draft("d1", "local", "D:/a"),
            Tab::draft("d2", "local", "D:/a"),
        ];
        assert!(session_id_has_open_tab(&tabs, "local", "s1"));
        assert!(session_id_has_open_tab(&tabs, "local", "child"));
        assert!(session_has_open_tab(&tabs, "local", "child"));
        assert!(!session_id_has_open_tab(&tabs, "other", "s1"));
        assert_eq!(find_draft_tab(&tabs, "local", "D:/a").unwrap().draft_id, "d2");
        assert!(find_draft_tab(&tabs, "local", "D:/b").is_none());
        assert!(!tab_matches_route(&tabs[0], &Route::Home));
        assert!(tab_matches_route(
            &tabs[0],
            &Route::Session {
                server: "local".into(),
                session_id: "child".into(),
            }
        ));
        assert!(tab_matches_route(
            &tabs[1],
            &Route::NewSession {
                draft_id: Some("d1".into()),
            }
        ));
    }

    #[test]
    fn preview_machine_transitions() {
        let s1 = SessionTab::new("local", "s1");
        let s2 = SessionTab::new("local", "s2");
        let mut state = INITIAL_PREVIEW_STATE;
        assert_eq!(current_preview(&state), None);

        state = transition_preview(state, PreviewEvent::Open(s1.clone()));
        assert!(matches!(state, PreviewState::Previewing(_)));
        let same = transition_preview(state.clone(), PreviewEvent::Open(s1.clone()));
        assert_eq!(same, state);

        let routed = transition_preview(
            state.clone(),
            PreviewEvent::Route {
                session_id: "child".into(),
                parent_id: Some("parent".into()),
            },
        );
        assert_eq!(
            current_preview(&routed).and_then(|tab| tab.route_session_id.as_deref()),
            Some("child")
        );
        assert_eq!(
            transition_preview(
                routed.clone(),
                PreviewEvent::Route {
                    session_id: "child".into(),
                    parent_id: Some("parent".into()),
                },
            ),
            routed
        );
        assert_eq!(
            current_preview(&transition_preview(
                routed,
                PreviewEvent::Route {
                    session_id: "s1".into(),
                    parent_id: Some("parent".into()),
                },
            ))
            .map(|tab| (&tab.route_session_id, &tab.route_parent_id)),
            Some((&None, &None))
        );

        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Keep(s1.clone())),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Keep(s2.clone())),
            state
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Activate(Tab::Session(s1.clone()))),
            state
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Activate(Tab::Session(s2.clone()))),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(
                state.clone(),
                PreviewEvent::Activate(Tab::draft("d1", "local", "D:/a")),
            ),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Release),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(
                PreviewState::Idle,
                PreviewEvent::Route {
                    session_id: "x".into(),
                    parent_id: None,
                },
            ),
            PreviewState::Idle
        );
    }

    #[test]
    fn closed_tab_stack_dedupes_limits_and_filters_open_tabs() {
        let s1 = Tab::session("local", "s1");
        let s2 = Tab::session("local", "s2");
        let draft = Tab::draft("d1", "local", "D:/a");
        let mut stack = Vec::new();
        stack = push_closed_tab(&stack, &draft, 0, None);
        assert!(stack.is_empty());

        stack = push_closed_tab(
            &stack,
            &s1,
            2,
            Some(TabInfo {
                title: Some("一".into()),
                ..Default::default()
            }),
        );
        stack = push_closed_tab(&stack, &s2, 1, None);
        stack = push_closed_tab(&stack, &s1, 0, None);
        assert_eq!(stack.len(), 2);
        assert_eq!(stack[0].tab.session_id, "s2");
        assert_eq!(stack[1].tab.session_id, "s1");
        assert_eq!(stack[1].index, 0);

        let listed = list_closed_tabs(&stack, &[s2.clone()]);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].tab.session_id, "s1");

        let taken = take_closed_tab(&stack, &[s2.clone()], None);
        assert!(taken.entry.is_some());
        assert_eq!(taken.entry.unwrap().tab.session_id, "s1");
        assert_eq!(taken.stack.len(), 1);
        assert_eq!(taken.stack[0].tab.session_id, "s2");

        let stale = take_closed_tab(&stack, &[s1.clone()], None);
        assert!(stale.entry.unwrap().tab.session_id == "s2");
        assert_eq!(stale.stack.len(), 1);

        let targeted = take_closed_tab(&stack, &[], Some(&s2.session_tab().unwrap().clone()));
        assert_eq!(targeted.entry.unwrap().tab.session_id, "s2");
        assert_eq!(targeted.stack.len(), 1);

        let opened_target = take_closed_tab(&stack, &[s2.clone()], Some(&s2.session_tab().unwrap().clone()));
        assert!(opened_target.entry.is_none());
        assert_eq!(opened_target.stack.len(), 2);

        let removed = remove_closed_tabs(&stack, "local", &["s1".to_string()]);
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].tab.session_id, "s2");

        let mut many = Vec::new();
        for index in 0..120 {
            many = push_closed_tab(&many, &Tab::session("local", format!("s{index}")), index, None);
        }
        assert_eq!(many.len(), CLOSED_TAB_LIMIT);
        assert_eq!(many.first().unwrap().tab.session_id, "s20");
        assert_eq!(many.last().unwrap().tab.session_id, "s119");
    }

    #[test]
    fn next_tab_after_close_prefers_next_then_previous() {
        let tabs = vec![Tab::session("local", "a"), Tab::session("local", "b")];
        assert_eq!(next_tab_after_close(&tabs, 0, false), NextTab::Stay);
        assert_eq!(
            next_tab_after_close(&tabs, 0, true),
            NextTab::Select(&tabs[1])
        );
        assert_eq!(
            next_tab_after_close(&tabs, 1, true),
            NextTab::Select(&tabs[0])
        );
        assert_eq!(
            next_tab_after_close(&tabs[..1], 0, true),
            NextTab::Clear
        );
        assert_eq!(next_tab_after_close(&[], 0, true), NextTab::Clear);
    }

    fn pending(session_id: &str, directory: &str) -> PendingSession {
        PendingSession {
            draft: DraftTab::new(format!("draft-{session_id}"), "local", directory),
            composer: json!({ "text": session_id }),
        }
    }

    fn prepare(state: TabPromotionState, key: &str) -> TabPromotionState {
        transition_tab_promotion(
            state,
            TabPromotionEvent::Prepare {
                key: key.into(),
                session: SessionTab::new("local", key),
                pending: pending(key, "D:/work"),
            },
        )
        .state
    }

    #[test]
    fn promotion_prepare_replaces_previous_entry_and_tracks_draft() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("准备后应处于活动状态");
        };
        assert_eq!(*attempt, 1);
        assert_eq!(
            pending_promotion(&state, "s1").map(|item| item.draft.draft_id.as_str()),
            Some("draft-s1")
        );
        assert!(promotion_holds_draft(&state, "draft-s1"));
        assert!(!promotion_holds_draft(&state, "draft-other"));

        let replaced = transition_tab_promotion(
            state,
            TabPromotionEvent::Prepare {
                key: "s1".into(),
                session: SessionTab::new("local", "s1"),
                pending: pending("s1-next", "D:/next"),
            },
        );
        assert_eq!(
            replaced.effects,
            vec![TabPromotionEffect::DraftDispose {
                draft: DraftTab::new("draft-s1", "local", "D:/work"),
            }]
        );
        let TabPromotionState::Active { attempt, .. } = &replaced.state else {
            panic!("应仍处于活动状态");
        };
        assert_eq!(*attempt, 2);
    }

    #[test]
    fn promotion_complete_settles_only_from_completing_with_current_attempt() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("应处于活动状态");
        };
        let attempt = *attempt;

        let stale = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::CompleteSettled {
                key: "s1".into(),
                attempt: attempt + 1,
            },
        );
        assert_eq!(stale.state, state);
        assert!(stale.effects.is_empty());

        let started = transition_tab_promotion(
            state,
            TabPromotionEvent::CompleteStart {
                key: "s1".into(),
                attempt,
                target: json!({ "selection": "a" }),
            },
        );
        assert!(started.effects.is_empty());
        let TabPromotionState::Active { entries, .. } = &started.state else {
            panic!("应处于活动状态");
        };
        assert!(matches!(
            entries.get("s1").map(|entry| &entry.phase),
            Some(PromotionPhase::Completing { .. })
        ));

        let settled = transition_tab_promotion(
            started.state,
            TabPromotionEvent::CompleteSettled {
                key: "s1".into(),
                attempt,
            },
        );
        assert_eq!(settled.effects.len(), 2);
        assert!(matches!(
            &settled.effects[0],
            TabPromotionEffect::ComposerTransfer { .. }
        ));
        assert!(matches!(
            &settled.effects[1],
            TabPromotionEffect::DraftDispose { .. }
        ));
        assert!(runs_after_commit(&settled.effects[0]) == false);
        assert!(runs_after_commit(&settled.effects[1]));
        let TabPromotionState::Active { entries, .. } = &settled.state else {
            panic!("应处于活动状态");
        };
        assert!(entries.is_empty());
    }

    #[test]
    fn promotion_rollback_restores_or_disposes_according_to_open() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("应处于活动状态");
        };
        let attempt = *attempt;

        let started = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::RollbackStart {
                key: "s1".into(),
                attempt,
                worktree: Some("wt".into()),
            },
        );
        let TabPromotionState::Active { entries, .. } = &started.state else {
            panic!("应处于活动状态");
        };
        assert!(matches!(
            entries.get("s1").map(|entry| &entry.phase),
            Some(PromotionPhase::RollingBack { worktree: Some(worktree) }) if worktree == "wt"
        ));

        // 已进入完成阶段后不能再回滚。
        let complete_started = transition_tab_promotion(
            prepare(TabPromotionState::default(), "s1"),
            TabPromotionEvent::CompleteStart {
                key: "s1".into(),
                attempt: 1,
                target: json!({}),
            },
        );
        let blocked = transition_tab_promotion(
            complete_started.state,
            TabPromotionEvent::RollbackStart {
                key: "s1".into(),
                attempt: 1,
                worktree: None,
            },
        );
        assert!(matches!(
            &blocked.state,
            TabPromotionState::Active { entries, .. }
                if matches!(
                    entries.get("s1").map(|entry| &entry.phase),
                    Some(PromotionPhase::Completing { .. })
                )
        ));

        let restored = transition_tab_promotion(
            started.state.clone(),
            TabPromotionEvent::RollbackSettled {
                key: "s1".into(),
                attempt,
                open: true,
            },
        );
        assert_eq!(restored.effects.len(), 3);
        assert!(matches!(
            &restored.effects[0],
            TabPromotionEffect::ComposerRecover { .. }
        ));
        let TabPromotionEffect::TabRestore { draft, .. } = &restored.effects[1] else {
            panic!("应恢复草稿标签");
        };
        assert_eq!(draft.worktree.as_deref(), Some("wt"));
        assert_eq!(draft.branch, None);
        assert!(matches!(
            &restored.effects[2],
            TabPromotionEffect::SessionCleanup { .. }
        ));

        let closed = transition_tab_promotion(
            started.state,
            TabPromotionEvent::RollbackSettled {
                key: "s1".into(),
                attempt,
                open: false,
            },
        );
        assert_eq!(closed.effects.len(), 2);
        assert!(matches!(
            &closed.effects[0],
            TabPromotionEffect::SessionCleanup { .. }
        ));
        assert!(matches!(
            &closed.effects[1],
            TabPromotionEffect::DraftDispose { .. }
        ));
    }

    #[test]
    fn promotion_abandon_keep_servers_and_dispose() {
        let state = prepare(prepare(TabPromotionState::default(), "s1"), "s2");
        let abandoned = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::Abandon {
                keys: vec!["s1".into()],
            },
        );
        assert_eq!(abandoned.effects.len(), 2);
        assert!(pending_promotion(&abandoned.state, "s1").is_none());
        assert!(pending_promotion(&abandoned.state, "s2").is_some());

        let kept = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::KeepServers {
                servers: BTreeSet::new(),
            },
        );
        assert_eq!(kept.effects.len(), 4);
        assert!(matches!(
            &kept.state,
            TabPromotionState::Active { entries, .. } if entries.is_empty()
        ));

        let mut other = prepare(TabPromotionState::default(), "s3");
        let TabPromotionState::Active { entries, .. } = &mut other else {
            panic!("应处于活动状态");
        };
        let entry = entries.get_mut("s3").unwrap();
        entry.session.server = "remote".into();
        let server_abandon = transition_tab_promotion(
            other,
            TabPromotionEvent::AbandonServer {
                server: "remote".into(),
            },
        );
        assert_eq!(server_abandon.effects.len(), 2);
        assert!(matches!(
            &server_abandon.state,
            TabPromotionState::Active { entries, .. } if entries.is_empty()
        ));

        let disposed = transition_tab_promotion(state.clone(), TabPromotionEvent::Dispose);
        assert_eq!(disposed.state, TabPromotionState::Disposed);
        let after = transition_tab_promotion(
            disposed.state,
            TabPromotionEvent::Prepare {
                key: "s9".into(),
                session: SessionTab::new("local", "s9"),
                pending: pending("s9", "D:/work"),
            },
        );
        assert_eq!(after.state, TabPromotionState::Disposed);
        assert!(after.effects.is_empty());
    }
}
