//! 工作区文件树模型与可渲染组件（对应 `packages/app/src/workspaces/files/`：
//! `tree-machine.ts`、`content-cache.ts`、`types.ts` 与 `model.tsx`）。
//!
//! 文件树生命周期被建模为显式状态机：[`transition_file_tree`] 是纯函数，
//! 返回新状态与副作用列表；[`FileTree`] 是挂在 GPUI 上的可渲染实体，负责把
//! 点击转换回状态机事件，真正的文件列表 I/O 由驱动层（主 agent 接线）消费。

use std::collections::{BTreeMap, HashSet};

use gpui::{
    AnyElement, ClickEvent, Context, Div, FontWeight, Render, Stateful, Window, div, prelude::*,
    px,
};

use ui::theme::Theme;

/// 单个目录列举的超时兜底（毫秒），防止挂起的服务器让目录永远显示加载中。
pub const DIRECTORY_LIST_TIMEOUT_MS: u64 = 30_000;

/// 文件内容缓存最大条目数。
pub const MAX_FILE_CONTENT_ENTRIES: usize = 40;

/// 文件内容缓存最大字节预算（20 MiB）。
pub const MAX_FILE_CONTENT_BYTES: usize = 20 * 1024 * 1024;

// ---------------------------------------------------------------------------
// 基础节点类型与类型定义（warpspaces/files/types.ts）
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileKind {
    File,
    Directory,
}

/// 服务器返回的文件树节点（`FileNode`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileNode {
    pub path: String,
    pub name: String,
    pub kind: FileKind,
}

impl FileNode {
    pub fn file(path: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            name: name.into(),
            kind: FileKind::File,
        }
    }

    pub fn directory(path: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            name: name.into(),
            kind: FileKind::Directory,
        }
    }

    pub fn is_directory(&self) -> bool {
        self.kind == FileKind::Directory
    }
}

/// 内容编码；与 `FileContent.encoding` 对应。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileEncoding {
    Text,
    Base64,
}

/// 文件内容视图（对应插件 SDK 的 `FileContent`，只保留缓存记账需要的字段）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileContent {
    pub content: String,
    pub encoding: FileEncoding,
    pub bytes_len: Option<usize>,
    pub diff_chars: usize,
    pub patch_chars: usize,
}

impl FileContent {
    pub fn text(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            encoding: FileEncoding::Text,
            bytes_len: None,
            diff_chars: 0,
            patch_chars: 0,
        }
    }
}

/// 文件在内容机器中的状态，五种变体与 `types.ts` 的 `FileState` 一一对应。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileState {
    Loading {
        path: String,
        name: String,
    },
    Ready {
        path: String,
        name: String,
        content: FileContent,
    },
    Refreshing {
        path: String,
        name: String,
        content: FileContent,
    },
    Missing {
        path: String,
        name: String,
        error: String,
    },
    Error {
        path: String,
        name: String,
        error: String,
    },
}

impl FileState {
    pub fn path(&self) -> &str {
        match self {
            Self::Loading { path, .. }
            | Self::Ready { path, .. }
            | Self::Refreshing { path, .. }
            | Self::Missing { path, .. }
            | Self::Error { path, .. } => path,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::Loading { name, .. }
            | Self::Ready { name, .. }
            | Self::Refreshing { name, .. }
            | Self::Missing { name, .. }
            | Self::Error { name, .. } => name,
        }
    }

    pub fn content(&self) -> Option<&FileContent> {
        match self {
            Self::Ready { content, .. } | Self::Refreshing { content, .. } => Some(content),
            _ => None,
        }
    }

    pub fn error(&self) -> Option<&str> {
        match self {
            Self::Missing { error, .. } | Self::Error { error, .. } => Some(error),
            _ => None,
        }
    }

    pub fn is_loading(&self) -> bool {
        matches!(self, Self::Loading { .. } | Self::Refreshing { .. })
    }

    pub fn is_loaded(&self) -> bool {
        matches!(self, Self::Ready { .. } | Self::Refreshing { .. })
    }

    pub fn is_not_found(&self) -> bool {
        matches!(self, Self::Missing { .. })
    }
}

/// 行区间侧标记（diff 视图用）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeSide {
    Additions,
    Deletions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SelectedLineRange {
    pub start: i64,
    pub end: i64,
    pub side: Option<ChangeSide>,
    pub end_side: Option<ChangeSide>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileSelection {
    pub start_line: i64,
    pub start_char: i64,
    pub end_line: i64,
    pub end_char: i64,
}

/// 把选中的行区间（可能反向）规整成起止行。
pub fn selection_from_lines(range: SelectedLineRange) -> FileSelection {
    FileSelection {
        start_line: range.start.min(range.end),
        end_line: range.start.max(range.end),
        start_char: 0,
        end_char: 0,
    }
}

// ---------------------------------------------------------------------------
// 文件内容缓存记账（content-cache.ts）
// ---------------------------------------------------------------------------

/// 估算一份文件内容占用的字节数（与 TS `approxBytes` 保持一致）。
pub fn approx_bytes(content: &FileContent) -> usize {
    let body = content.bytes_len.unwrap_or_else(|| {
        let units = content.content.encode_utf16().count();
        units * if content.encoding == FileEncoding::Base64 { 1 } else { 2 }
    });
    body + (content.diff_chars + content.patch_chars) * 2
}

/// 按最近使用顺序记录的字节预算。每个文件提供者各持有一份，互不影响。
#[derive(Clone, Debug, Default)]
pub struct FileContentCache {
    entries: Vec<(String, usize)>,
    total: usize,
}

impl FileContentCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// 触碰条目（可同时更新字节数）；不存在且未给字节数时忽略。
    pub fn touch(&mut self, path: &str, bytes: Option<usize>) {
        let previous = self.entries.iter().find(|(key, _)| key == path).map(|(_, v)| *v);
        if previous.is_none() && bytes.is_none() {
            return;
        }
        let next = bytes.or(previous).unwrap_or(0);
        self.entries.retain(|(key, _)| key != path);
        self.entries.push((path.to_string(), next));
        self.total = self.total + next - previous.unwrap_or(0);
    }

    pub fn remove(&mut self, path: &str) {
        if let Some(index) = self.entries.iter().position(|(key, _)| key == path) {
            let (_, bytes) = self.entries.remove(index);
            self.total -= bytes;
        }
    }

    pub fn reset(&mut self) {
        self.entries.clear();
        self.total = 0;
    }

    /// 丢弃最旧条目直到满足数量与字节上限，`keep` 中的路径受保护并轮转到最新端。
    /// 只遍历一轮，受保护条目本身超预算时也不会死循环。
    pub fn evict(&mut self, keep: Option<&HashSet<String>>) -> Vec<String> {
        let mut evicted = Vec::new();
        let mut remaining = self.entries.len();
        while remaining > 0
            && (self.entries.len() > MAX_FILE_CONTENT_ENTRIES
                || self.total > MAX_FILE_CONTENT_BYTES)
        {
            remaining -= 1;
            let Some((path, _)) = self.entries.first().cloned() else {
                break;
            };
            if keep.is_some_and(|keep| keep.contains(&path)) {
                self.touch(&path, None);
                continue;
            }
            self.remove(&path);
            evicted.push(path);
        }
        evicted
    }

    pub fn total_bytes(&self) -> usize {
        self.total
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn contains(&self, path: &str) -> bool {
        self.entries.iter().any(|(key, _)| key == path)
    }
}

// ---------------------------------------------------------------------------
// 目录状态与文件树状态机（tree-machine.ts）
// ---------------------------------------------------------------------------

/// 单个目录的列举生命周期；`expanded` 在所有状态下都保留（折叠不丢弃已列举条目）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DirectoryState {
    Idle {
        expanded: bool,
    },
    Loading {
        expanded: bool,
        attempt: u32,
        dirty: bool,
    },
    Ready {
        expanded: bool,
        children: Vec<String>,
    },
    Refreshing {
        expanded: bool,
        children: Vec<String>,
        attempt: u32,
        dirty: bool,
    },
    Failed {
        expanded: bool,
        error: Option<String>,
    },
}

impl DirectoryState {
    pub fn expanded(&self) -> bool {
        match self {
            Self::Idle { expanded }
            | Self::Loading { expanded, .. }
            | Self::Ready { expanded, .. }
            | Self::Refreshing { expanded, .. }
            | Self::Failed { expanded, .. } => *expanded,
        }
    }

    fn set_expanded(&self, expanded: bool) -> Self {
        match self {
            Self::Idle { .. } => Self::Idle { expanded },
            Self::Loading {
                attempt, dirty, ..
            } => Self::Loading {
                expanded,
                attempt: *attempt,
                dirty: *dirty,
            },
            Self::Ready { children, .. } => Self::Ready {
                expanded,
                children: children.clone(),
            },
            Self::Refreshing {
                children,
                attempt,
                dirty,
                ..
            } => Self::Refreshing {
                expanded,
                children: children.clone(),
                attempt: *attempt,
                dirty: *dirty,
            },
            Self::Failed { error, .. } => Self::Failed {
                expanded,
                error: error.clone(),
            },
        }
    }

    /// 已列举过的子路径（`Ready` 或 `Refreshing`）。
    pub fn children(&self) -> Option<&[String]> {
        match self {
            Self::Ready { children, .. } | Self::Refreshing { children, .. } => Some(children),
            _ => None,
        }
    }

    pub fn is_loaded(&self) -> bool {
        matches!(self, Self::Ready { .. } | Self::Refreshing { .. })
    }

    pub fn is_loading(&self) -> bool {
        matches!(self, Self::Loading { .. } | Self::Refreshing { .. })
    }

    pub fn error(&self) -> Option<&str> {
        match self {
            Self::Failed { error, .. } => error.as_deref(),
            _ => None,
        }
    }

    fn busy_attempt(&self) -> Option<(u32, bool)> {
        match self {
            Self::Loading { attempt, dirty, .. } | Self::Refreshing { attempt, dirty, .. } => {
                Some((*attempt, *dirty))
            }
            _ => None,
        }
    }
}

/// 一棵工作区的文件树。`epoch` 统计工作区重置次数；`issued` 跨重置连续递增，
/// 保证重置前或目录被裁剪后发出的结果永不匹配后续尝试。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileTreeState {
    Active {
        epoch: u32,
        issued: u32,
        nodes: BTreeMap<String, FileNode>,
        dirs: BTreeMap<String, DirectoryState>,
    },
    Disposed,
}

impl FileTreeState {
    pub fn active(&self) -> bool {
        matches!(self, Self::Active { .. })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileTreeEvent {
    ListRequested {
        dir: String,
        force: bool,
    },
    DirExpanded {
        dir: String,
        list: bool,
    },
    DirCollapsed {
        dir: String,
    },
    ListLoaded {
        dir: String,
        attempt: u32,
        nodes: Vec<FileNode>,
    },
    ListFailed {
        dir: String,
        attempt: u32,
        error: String,
    },
    ListTimedOut {
        dir: String,
        attempt: u32,
    },
    Reset,
    Disposed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileTreeEffect {
    List {
        dir: String,
        attempt: u32,
        timeout_ms: u64,
    },
    NotifyError {
        message: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileTreeTransition {
    pub state: FileTreeState,
    pub effects: Vec<FileTreeEffect>,
}

/// 初始状态：根目录（`""`）默认展开但尚未列举。
pub fn create_file_tree_state() -> FileTreeState {
    let mut dirs = BTreeMap::new();
    dirs.insert(
        String::new(),
        DirectoryState::Idle { expanded: true },
    );
    FileTreeState::Active {
        epoch: 0,
        issued: 0,
        nodes: BTreeMap::new(),
        dirs,
    }
}

/// 文件树唯一的状态转移函数。不匹配当前状态的事件返回原状态且无副作用。
pub fn transition_file_tree(state: FileTreeState, event: FileTreeEvent) -> FileTreeTransition {
    let FileTreeState::Active {
        epoch,
        issued,
        nodes,
        dirs,
    } = state
    else {
        return unchanged(FileTreeState::Disposed);
    };

    if matches!(event, FileTreeEvent::Disposed) {
        return changed(FileTreeState::Disposed, Vec::new());
    }

    if matches!(event, FileTreeEvent::Reset) {
        if is_pristine(&nodes, &dirs) {
            return unchanged(FileTreeState::Active {
                epoch,
                issued,
                nodes,
                dirs,
            });
        }
        let mut fresh_dirs = BTreeMap::new();
        fresh_dirs.insert(
            String::new(),
            DirectoryState::Idle { expanded: true },
        );
        return changed(
            FileTreeState::Active {
                epoch: epoch + 1,
                issued,
                nodes: BTreeMap::new(),
                dirs: fresh_dirs,
            },
            Vec::new(),
        );
    }

    match event {
        FileTreeEvent::Disposed => changed(FileTreeState::Disposed, Vec::new()),
        FileTreeEvent::Reset => {
            if is_pristine(&nodes, &dirs) {
                return unchanged(FileTreeState::Active {
                    epoch,
                    issued,
                    nodes,
                    dirs,
                });
            }
            let mut fresh_dirs = BTreeMap::new();
            fresh_dirs.insert(String::new(), DirectoryState::Idle { expanded: true });
            changed(
                FileTreeState::Active {
                    epoch: epoch + 1,
                    issued,
                    nodes: BTreeMap::new(),
                    dirs: fresh_dirs,
                },
                Vec::new(),
            )
        }
        FileTreeEvent::ListRequested { dir, force } => {
            let current_expanded = dirs.get(&dir).is_some_and(|e| e.expanded());
            let entry = dirs.get(&dir).cloned();
            match entry {
                None
                | Some(DirectoryState::Idle { .. })
                | Some(DirectoryState::Failed { .. }) => {
                    start_listing(epoch, issued, nodes, dirs, dir, |attempt| {
                        DirectoryState::Loading {
                            expanded: current_expanded,
                            attempt,
                            dirty: false,
                        }
                    })
                }
                Some(DirectoryState::Ready { expanded, children }) => {
                    if !force {
                        return unchanged(FileTreeState::Active {
                            epoch,
                            issued,
                            nodes,
                            dirs,
                        });
                    }
                    start_listing(epoch, issued, nodes, dirs, dir, move |attempt| {
                        DirectoryState::Refreshing {
                            expanded,
                            children,
                            attempt,
                            dirty: false,
                        }
                    })
                }
                Some(DirectoryState::Loading {
                    expanded,
                    attempt,
                    dirty,
                }) => {
                    if !force || dirty {
                        return unchanged(FileTreeState::Active {
                            epoch,
                            issued,
                            nodes,
                            dirs,
                        });
                    }
                    with_directory(
                        epoch,
                        issued,
                        nodes,
                        dirs,
                        dir,
                        DirectoryState::Loading {
                            expanded,
                            attempt,
                            dirty: true,
                        },
                    )
                }
                Some(DirectoryState::Refreshing {
                    expanded,
                    children,
                    attempt,
                    dirty,
                }) => {
                    if !force || dirty {
                        return unchanged(FileTreeState::Active {
                            epoch,
                            issued,
                            nodes,
                            dirs,
                        });
                    }
                    with_directory(
                        epoch,
                        issued,
                        nodes,
                        dirs,
                        dir,
                        DirectoryState::Refreshing {
                            expanded,
                            children,
                            attempt,
                            dirty: true,
                        },
                    )
                }
            }
        }
        FileTreeEvent::DirExpanded { dir, list } => {
            let entry = dirs.get(&dir).cloned();
            let needs_list = list
                && matches!(
                    entry.as_ref(),
                    None | Some(DirectoryState::Idle { .. }) | Some(DirectoryState::Failed { .. })
                );
            if needs_list {
                return start_listing(epoch, issued, nodes, dirs, dir, |attempt| {
                    DirectoryState::Loading {
                        expanded: true,
                        attempt,
                        dirty: false,
                    }
                });
            }
            if entry.as_ref().is_some_and(|e| e.expanded()) {
                return unchanged(FileTreeState::Active {
                    epoch,
                    issued,
                    nodes,
                    dirs,
                });
            }
            let next = entry
                .as_ref()
                .map(|e| e.set_expanded(true))
                .unwrap_or(DirectoryState::Idle { expanded: true });
            with_directory(epoch, issued, nodes, dirs, dir, next)
        }
        FileTreeEvent::DirCollapsed { dir } => {
            let entry = dirs.get(&dir).cloned();
            if entry.as_ref().is_some_and(|e| !e.expanded()) {
                return unchanged(FileTreeState::Active {
                    epoch,
                    issued,
                    nodes,
                    dirs,
                });
            }
            let next = entry
                .as_ref()
                .map(|e| e.set_expanded(false))
                .unwrap_or(DirectoryState::Idle { expanded: false });
            with_directory(epoch, issued, nodes, dirs, dir, next)
        }
        FileTreeEvent::ListLoaded {
            dir,
            attempt,
            nodes: listed,
        } => {
            let Some(entry) = dirs.get(&dir).cloned() else {
                return unchanged(FileTreeState::Active {
                    epoch,
                    issued,
                    nodes,
                    dirs,
                });
            };
            if !entry.is_loading() || entry.busy_attempt().map(|(a, _)| a) != Some(attempt) {
                return unchanged(FileTreeState::Active {
                    epoch,
                    issued,
                    nodes,
                    dirs,
                });
            }
            apply_listing(epoch, issued, nodes, dirs, &dir, &entry, listed)
        }
        FileTreeEvent::ListFailed {
            dir,
            attempt,
            error,
        } => finish_listing(epoch, issued, nodes, dirs, &dir, attempt, Some(error)),
        FileTreeEvent::ListTimedOut { dir, attempt } => {
            finish_listing(epoch, issued, nodes, dirs, &dir, attempt, None)
        }
    }
}

fn start_listing(
    epoch: u32,
    issued: u32,
    nodes: BTreeMap<String, FileNode>,
    mut dirs: BTreeMap<String, DirectoryState>,
    dir: String,
    make: impl FnOnce(u32) -> DirectoryState,
) -> FileTreeTransition {
    let attempt = issued + 1;
    dirs.insert(dir.clone(), make(attempt));
    FileTreeTransition {
        state: FileTreeState::Active {
            epoch,
            issued: attempt,
            nodes,
            dirs,
        },
        effects: vec![list_effect(&dir, attempt)],
    }
}

fn with_directory(
    epoch: u32,
    issued: u32,
    nodes: BTreeMap<String, FileNode>,
    mut dirs: BTreeMap<String, DirectoryState>,
    dir: String,
    entry: DirectoryState,
) -> FileTreeTransition {
    dirs.insert(dir, entry);
    changed(
        FileTreeState::Active {
            epoch,
            issued,
            nodes,
            dirs,
        },
        Vec::new(),
    )
}

fn list_effect(dir: &str, attempt: u32) -> FileTreeEffect {
    FileTreeEffect::List {
        dir: dir.to_string(),
        attempt,
        timeout_ms: DIRECTORY_LIST_TIMEOUT_MS,
    }
}

fn changed(state: FileTreeState, effects: Vec<FileTreeEffect>) -> FileTreeTransition {
    FileTreeTransition { state, effects }
}

fn unchanged(state: FileTreeState) -> FileTreeTransition {
    FileTreeTransition {
        state,
        effects: Vec::new(),
    }
}

fn is_pristine(nodes: &BTreeMap<String, FileNode>, dirs: &BTreeMap<String, DirectoryState>) -> bool {
    nodes.is_empty()
        && dirs.len() == 1
        && matches!(
            dirs.get(""),
            Some(DirectoryState::Idle { expanded: true })
        )
}

/// 文件节点路径与目录键之间的比较键：服务器目录路径带平台分隔符，
/// 驱动层按 `normalize_dir` 建键，这里把反斜杠统一成 `/` 并去掉尾斜杠。
pub fn tree_key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_string()
}

fn apply_listing(
    epoch: u32,
    issued: u32,
    mut nodes: BTreeMap<String, FileNode>,
    mut dirs: BTreeMap<String, DirectoryState>,
    dir: &str,
    entry: &DirectoryState,
    listed: Vec<FileNode>,
) -> FileTreeTransition {
    let children: Vec<String> = listed.iter().map(|node| node.path.clone()).collect();
    let by_path: BTreeMap<String, FileNode> = listed
        .iter()
        .map(|node| (node.path.clone(), node.clone()))
        .collect();
    let previous: Vec<String> = entry.children().unwrap_or(&[]).to_vec();
    let removed: HashSet<&str> = previous
        .iter()
        .map(String::as_str)
        .filter(|path| !by_path.contains_key(*path))
        .collect();
    let pruned_roots: Vec<String> = previous
        .iter()
        .filter(|path| {
            nodes.get(*path).is_some_and(FileNode::is_directory)
                && !by_path
                    .get(*path)
                    .is_some_and(FileNode::is_directory)
        })
        .map(|path| tree_key(path))
        .collect();

    let pruned = |path: &str| {
        let key = tree_key(path);
        pruned_roots
            .iter()
            .any(|root| key == *root || key.starts_with(&format!("{root}/")))
    };

    nodes.retain(|path, _| !removed.contains(path.as_str()) && !pruned(path));
    for node in listed {
        nodes.insert(node.path.clone(), node);
    }
    dirs.retain(|path, _| path.as_str() == dir || !pruned(path));

    let expanded = entry.expanded();
    let dirty = entry.busy_attempt().is_some_and(|(_, dirty)| dirty);
    if !dirty {
        dirs.insert(
            dir.to_string(),
            DirectoryState::Ready {
                expanded,
                children,
            },
        );
        return changed(
            FileTreeState::Active {
                epoch,
                issued,
                nodes,
                dirs,
            },
            Vec::new(),
        );
    }

    let attempt = issued + 1;
    dirs.insert(
        dir.to_string(),
        DirectoryState::Refreshing {
            expanded,
            children,
            attempt,
            dirty: false,
        },
    );
    FileTreeTransition {
        state: FileTreeState::Active {
            epoch,
            issued: attempt,
            nodes,
            dirs,
        },
        effects: vec![list_effect(dir, attempt)],
    }
}

#[allow(clippy::too_many_arguments)]
fn finish_listing(
    epoch: u32,
    issued: u32,
    nodes: BTreeMap<String, FileNode>,
    mut dirs: BTreeMap<String, DirectoryState>,
    dir: &str,
    attempt: u32,
    error: Option<String>,
) -> FileTreeTransition {
    let Some(entry) = dirs.get(dir).cloned() else {
        return unchanged(FileTreeState::Active {
            epoch,
            issued,
            nodes,
            dirs,
        });
    };
    let Some((current_attempt, dirty)) = entry.busy_attempt() else {
        return unchanged(FileTreeState::Active {
            epoch,
            issued,
            nodes,
            dirs,
        });
    };
    if current_attempt != attempt {
        return unchanged(FileTreeState::Active {
            epoch,
            issued,
            nodes,
            dirs,
        });
    }

    // 排队的重载先跑：引发它的变更可能已经修复了这个目录。
    if dirty {
        let next_attempt = issued + 1;
        let next = match entry {
            DirectoryState::Loading { expanded, .. } => DirectoryState::Loading {
                expanded,
                attempt: next_attempt,
                dirty: false,
            },
            DirectoryState::Refreshing {
                expanded,
                children,
                ..
            } => DirectoryState::Refreshing {
                expanded,
                children,
                attempt: next_attempt,
                dirty: false,
            },
            other => other,
        };
        dirs.insert(dir.to_string(), next);
        return FileTreeTransition {
            state: FileTreeState::Active {
                epoch,
                issued: next_attempt,
                nodes,
                dirs,
            },
            effects: vec![list_effect(dir, next_attempt)],
        };
    }

    // 失败的刷新保留已有条目；首次列举失败才进入 Failed 并提示错误。
    if let DirectoryState::Refreshing {
        expanded, children, ..
    } = &entry
    {
        dirs.insert(
            dir.to_string(),
            DirectoryState::Ready {
                expanded: *expanded,
                children: children.clone(),
            },
        );
        return changed(
            FileTreeState::Active {
                epoch,
                issued,
                nodes,
                dirs,
            },
            Vec::new(),
        );
    }

    let expanded = entry.expanded();
    let message = error.clone().unwrap_or_default();
    dirs.insert(
        dir.to_string(),
        DirectoryState::Failed { expanded, error },
    );
    FileTreeTransition {
        state: FileTreeState::Active {
            epoch,
            issued,
            nodes,
            dirs,
        },
        effects: vec![FileTreeEffect::NotifyError { message }],
    }
}

// ---------------------------------------------------------------------------
// 视图选择器（tree-machine.ts 后半部分）
// ---------------------------------------------------------------------------

pub fn is_directory_expanded(entry: Option<&DirectoryState>) -> bool {
    entry.is_some_and(DirectoryState::expanded)
}

pub fn is_directory_loaded(entry: Option<&DirectoryState>) -> bool {
    entry.is_some_and(DirectoryState::is_loaded)
}

pub fn is_directory_loading(entry: Option<&DirectoryState>) -> bool {
    entry.is_some_and(DirectoryState::is_loading)
}

pub fn select_directory_error(entry: Option<&DirectoryState>) -> Option<&str> {
    entry.and_then(DirectoryState::error)
}

/// 已列举目录的子节点（保持列举顺序；节点缺失时跳过）。
pub fn select_directory_children<'a>(
    state: &'a FileTreeState,
    dir: &str,
) -> Vec<&'a FileNode> {
    let FileTreeState::Active { nodes, dirs, .. } = state else {
        return Vec::new();
    };
    let Some(children) = dirs.get(dir).and_then(DirectoryState::children) else {
        return Vec::new();
    };
    children
        .iter()
        .filter_map(|path| nodes.get(path))
        .collect()
}

pub fn select_tree_node<'a>(state: &'a FileTreeState, path: &str) -> Option<&'a FileNode> {
    let FileTreeState::Active { nodes, .. } = state else {
        return None;
    };
    nodes.get(path)
}

/// 观察者变更是否应触发该目录重载：已列举或正在列举。
pub fn can_refresh_directory(state: &FileTreeState, dir: &str) -> bool {
    let FileTreeState::Active { dirs, .. } = state else {
        return false;
    };
    dirs.get(dir)
        .is_some_and(|entry| entry.is_loaded() || entry.is_loading())
}

/// 目录是否正在列举；驱动层的 `list_dir` 调用者要等到它不为忙。
pub fn is_directory_busy(state: &FileTreeState, dir: &str) -> bool {
    let FileTreeState::Active { dirs, .. } = state else {
        return false;
    };
    dirs.get(dir).is_some_and(DirectoryState::is_loading)
}

/// 把目录列举结果规范成树键，供驱动层 `list_dir` 落键使用。
pub fn directory_key(path: &str) -> String {
    tree_key(path)
}

// ---------------------------------------------------------------------------
// 可渲染文件树（供侧面板/主界面接线）
// ---------------------------------------------------------------------------

/// 文件树视图中的一行（已按展开状态摊平）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileTreeRow {
    pub path: String,
    pub name: String,
    pub kind: FileKind,
    /// 目录的树键（`""` 表示根目录）；文件行同样携带所属目录键便于高亮判断。
    pub dir_key: String,
    pub depth: usize,
    pub expanded: bool,
    pub loading: bool,
}

/// 把状态机状态摊平成可见行：只进入已展开且有已列举子项的目录。
pub fn file_tree_rows(state: &FileTreeState) -> Vec<FileTreeRow> {
    let FileTreeState::Active { dirs, .. } = state else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    collect_rows(state, dirs, "", 0, &mut rows, 0);
    rows
}

fn collect_rows(
    state: &FileTreeState,
    dirs: &BTreeMap<String, DirectoryState>,
    dir: &str,
    depth: usize,
    rows: &mut Vec<FileTreeRow>,
    guard: usize,
) {
    if guard > 64 {
        return;
    }
    for node in select_directory_children(state, dir) {
        let is_dir = node.is_directory();
        let key = tree_key(&node.path);
        let entry = if is_dir { dirs.get(&key) } else { None };
        if is_dir {
            let expanded = entry.is_some_and(DirectoryState::expanded);
            rows.push(FileTreeRow {
                path: node.path.clone(),
                name: node.name.clone(),
                kind: FileKind::Directory,
                dir_key: key.clone(),
                depth,
                expanded,
                loading: entry.is_some_and(DirectoryState::is_loading),
            });
            if expanded && entry.is_some_and(DirectoryState::is_loaded) {
                collect_rows(state, dirs, &key, depth + 1, rows, guard + 1);
            }
        } else {
            rows.push(FileTreeRow {
                path: node.path.clone(),
                name: node.name.clone(),
                kind: FileKind::File,
                dir_key: dir.to_string(),
                depth,
                expanded: false,
                loading: false,
            });
        }
    }
}

/// 根目录下的第一层子节点（用于判断空树）。
pub fn has_root_children(state: &FileTreeState) -> bool {
    !select_directory_children(state, "").is_empty()
}

/// 纯渲染入口：把文件树状态画成可嵌入侧面板/主界面的元素（无交互回调）。
pub fn render_file_tree(theme: &Theme, state: &FileTreeState) -> AnyElement {
    let rows = file_tree_rows(state);
    if rows.is_empty() {
        return div()
            .flex()
            .flex_col()
            .gap_1()
            .px_2()
            .py_2()
            .text_size(px(12.))
            .text_color(theme.colors.text_muted)
            .child(if is_directory_loading(match state {
                FileTreeState::Active { dirs, .. } => dirs.get(""),
                _ => None,
            }) {
                "正在加载文件…"
            } else {
                "没有可显示的文件"
            })
            .into_any_element();
    }

    div()
        .flex()
        .flex_col()
        .gap_0p5()
        .children(rows.into_iter().map(|row| tree_row_static(theme, &row)))
        .into_any_element()
}

fn tree_row_static(theme: &Theme, row: &FileTreeRow) -> Stateful<Div> {
    div()
        .id(format!("workspace-tree-row-{}", row.path))
        .h(px(26.))
        .w_full()
        .flex()
        .items_center()
        .gap_2()
        .pl(px(8. + row.depth as f32 * 14.))
        .pr_2()
        .rounded_md()
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_row)
        .hover(|style| style.bg(theme.colors.hover_bg))
        .child(tree_row_glyph(theme, row))
        .child(row.name.clone())
}

fn tree_row_glyph(theme: &Theme, row: &FileTreeRow) -> Div {
    let (glyph, color) = match row.kind {
        FileKind::Directory if row.loading => ("…", theme.colors.text_muted),
        FileKind::Directory if row.expanded => ("▾", theme.colors.icon_secondary),
        FileKind::Directory => ("▸", theme.colors.icon_secondary),
        FileKind::File => ("·", theme.colors.text_muted),
    };
    div()
        .w(px(12.))
        .flex_shrink_0()
        .text_size(px(12.))
        .text_color(color)
        .child(glyph)
}

/// 挂在 GPUI 里的可交互文件树实体。
///
/// 交互只改写状态机并收集副作用：目录展开/折叠、文件选中。真正的目录列举由
/// 外部驱动读取 [`FileTree::take_effects`] 并回填 [`FileTreeEvent::ListLoaded`] 等事件。
pub struct FileTree {
    state: FileTreeState,
    selected: Option<String>,
    pending_effects: Vec<FileTreeEffect>,
}

impl FileTree {
    pub fn new() -> Self {
        Self {
            state: create_file_tree_state(),
            selected: None,
            pending_effects: Vec::new(),
        }
    }

    pub fn state(&self) -> &FileTreeState {
        &self.state
    }

    pub fn selected(&self) -> Option<&str> {
        self.selected.as_deref()
    }

    pub fn is_expanded(&self, dir: &str) -> bool {
        match &self.state {
            FileTreeState::Active { dirs, .. } => dirs.get(dir).is_some_and(DirectoryState::expanded),
            FileTreeState::Disposed => false,
        }
    }

    /// 派发一个文件树事件；返回本次转移产生的副作用，并累计到待取队列。
    pub fn dispatch(
        &mut self,
        event: FileTreeEvent,
        cx: &mut Context<Self>,
    ) -> Vec<FileTreeEffect> {
        let result = transition_file_tree(std::mem::replace(&mut self.state, FileTreeState::Disposed), event);
        self.state = result.state;
        self.pending_effects.extend(result.effects.clone());
        cx.notify();
        result.effects
    }

    /// 取走尚未被驱动层消费的副作用。
    pub fn take_effects(&mut self) -> Vec<FileTreeEffect> {
        std::mem::take(&mut self.pending_effects)
    }

    pub fn select(&mut self, path: impl Into<String>, cx: &mut Context<Self>) {
        self.selected = Some(path.into());
        cx.notify();
    }

    /// 点击目录时展开/折叠；展开未列举目录会发出 `List` 副作用。
    pub fn toggle_directory(&mut self, dir: &str, cx: &mut Context<Self>) {
        let expanded = self.is_expanded(dir);
        let event = if expanded {
            FileTreeEvent::DirCollapsed {
                dir: dir.to_string(),
            }
        } else {
            FileTreeEvent::DirExpanded {
                dir: dir.to_string(),
                list: true,
            }
        };
        self.dispatch(event, cx);
    }

    pub fn reset(&mut self, cx: &mut Context<Self>) {
        self.selected = None;
        self.dispatch(FileTreeEvent::Reset, cx);
    }

    fn rows(&self) -> Vec<FileTreeRow> {
        file_tree_rows(&self.state)
    }
}

impl Default for FileTree {
    fn default() -> Self {
        Self::new()
    }
}

impl Render for FileTree {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let rows = self.rows();
        if rows.is_empty() {
            let loading = match &self.state {
                FileTreeState::Active { dirs, .. } => {
                    dirs.get("").is_some_and(DirectoryState::is_loading)
                }
                FileTreeState::Disposed => false,
            };
            return div()
                .flex()
                .flex_col()
                .gap_1()
                .px_2()
                .py_2()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(if loading {
                    "正在加载文件…"
                } else {
                    "没有可显示的文件"
                });
        }

        div()
            .flex()
            .flex_col()
            .gap_0p5()
            .children(rows.into_iter().map(|row| {
                let selected = self.selected.as_deref() == Some(row.path.as_str());
                let path = row.path.clone();
                let dir = row.dir_key.clone();
                let is_dir = row.kind == FileKind::Directory;
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    if is_dir {
                        this.toggle_directory(&dir, cx);
                    } else {
                        this.select(path.clone(), cx);
                    }
                });
                tree_row_interactive(&theme, &row, selected, on_click)
            }))
    }
}

fn tree_row_interactive(
    theme: &Theme,
    row: &FileTreeRow,
    selected: bool,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(format!("workspace-tree-{}", row.path))
        .h(px(26.))
        .w_full()
        .flex()
        .items_center()
        .gap_2()
        .pl(px(8. + row.depth as f32 * 14.))
        .pr_2()
        .rounded_md()
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(if selected {
            theme.colors.text_base
        } else {
            theme.colors.text_row
        })
        .when(selected, |el| el.bg(theme.colors.raised_bg))
        .when(!selected, |el| {
            el.hover(|style| style.bg(theme.colors.hover_bg))
        })
        .cursor_pointer()
        .on_click(on_click)
        .child(tree_row_glyph(theme, row))
        .child(row.name.clone())
}

/// 文件树题目行：标题 + 刷新按钮占位（具体回调由侧面板接线）。
pub fn render_file_tree_header(theme: &Theme, title: &'static str) -> Div {
    div()
        .h(theme.layout.section_height)
        .px_2()
        .flex()
        .items_center()
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(theme.colors.text_secondary)
        .child(title)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> FileNode {
        FileNode::file(path, path.rsplit('/').next().unwrap_or(path))
    }

    fn directory(path: &str) -> FileNode {
        FileNode::directory(
            format!("{path}/"),
            path.rsplit('/').next().unwrap_or(path),
        )
    }

    fn replay(
        events: Vec<FileTreeEvent>,
        state: FileTreeState,
    ) -> (FileTreeState, Vec<FileTreeEffect>) {
        let mut current = state;
        let mut effects = Vec::new();
        for event in events {
            let result = transition_file_tree(current, event);
            effects.extend(result.effects);
            current = result.state;
        }
        (current, effects)
    }

    fn dir_entry<'a>(state: &'a FileTreeState, path: &str) -> Option<&'a DirectoryState> {
        match state {
            FileTreeState::Active { dirs, .. } => dirs.get(path),
            FileTreeState::Disposed => None,
        }
    }

    fn paths(state: &FileTreeState, path: &str) -> Vec<String> {
        select_directory_children(state, path)
            .into_iter()
            .map(|node| node.path.clone())
            .collect()
    }

    fn list(path: &str, attempt: u32) -> FileTreeEffect {
        FileTreeEffect::List {
            dir: path.to_string(),
            attempt,
            timeout_ms: DIRECTORY_LIST_TIMEOUT_MS,
        }
    }

    #[test]
    fn forced_reload_during_listing_runs_one_follow_up() {
        let (started, effects) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        assert_eq!(effects, vec![list("src", 1)]);

        let (queued, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
            ],
            started,
        );
        assert!(effects.is_empty());
        assert_eq!(
            dir_entry(&queued, "src"),
            Some(&DirectoryState::Loading {
                expanded: false,
                attempt: 1,
                dirty: true
            })
        );
        let again = transition_file_tree(
            queued.clone(),
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        );
        assert!(again.effects.is_empty());

        let first = transition_file_tree(
            queued,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
        );
        assert_eq!(paths(&first.state, "src"), vec!["src/a.ts"]);
        assert!(matches!(
            dir_entry(&first.state, "src"),
            Some(DirectoryState::Refreshing {
                attempt: 2,
                dirty: false,
                ..
            })
        ));
        assert_eq!(first.effects, vec![list("src", 2)]);

        let second = transition_file_tree(
            first.state,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 2,
                nodes: vec![file("src/a.ts"), file("src/b.ts")],
            },
        );
        assert_eq!(paths(&second.state, "src"), vec!["src/a.ts", "src/b.ts"]);
        assert!(matches!(
            dir_entry(&second.state, "src"),
            Some(DirectoryState::Ready { .. })
        ));
        assert!(second.effects.is_empty());
    }

    #[test]
    fn watcher_change_during_first_listing_can_reload() {
        let (loading, _) = replay(
            vec![FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            }],
            create_file_tree_state(),
        );
        assert!(can_refresh_directory(&loading, "src"));
        assert!(!can_refresh_directory(&loading, "lib"));

        let (failed, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "lib".into(),
                    force: false,
                },
                FileTreeEvent::ListFailed {
                    dir: "lib".into(),
                    attempt: 2,
                    error: "boom".into(),
                },
            ],
            loading.clone(),
        );
        assert!(!can_refresh_directory(&failed, "lib"));

        let queued = transition_file_tree(
            loading,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        );
        let loaded = transition_file_tree(
            queued.state,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
        );
        assert_eq!(loaded.effects, vec![list("src", 2)]);
    }

    #[test]
    fn results_from_before_reset_never_land_in_new_workspace() {
        let (before, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let reset = transition_file_tree(before, FileTreeEvent::Reset).state;
        match &reset {
            FileTreeState::Active { epoch, issued, .. } => {
                assert_eq!((*epoch, *issued), (1, 1));
            }
            _ => panic!("重置后应为 active"),
        }

        let after = transition_file_tree(
            reset,
            FileTreeEvent::ListRequested {
                dir: "".into(),
                force: false,
            },
        );
        assert_eq!(after.effects, vec![list("", 2)]);

        for event in [
            FileTreeEvent::ListLoaded {
                dir: "".into(),
                attempt: 1,
                nodes: vec![file("a.ts")],
            },
            FileTreeEvent::ListFailed {
                dir: "".into(),
                attempt: 1,
                error: "gone".into(),
            },
            FileTreeEvent::ListTimedOut {
                dir: "".into(),
                attempt: 1,
            },
        ] {
            let result = transition_file_tree(after.state.clone(), event);
            assert_eq!(result.state, after.state);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn failed_reload_keeps_entries_and_failed_first_listing_reports_error() {
        let (ready, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
            ],
            create_file_tree_state(),
        );
        let (reloaded, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
                FileTreeEvent::ListFailed {
                    dir: "src".into(),
                    attempt: 2,
                    error: "boom".into(),
                },
            ],
            ready,
        );
        let entry = dir_entry(&reloaded, "src");
        assert!(is_directory_loaded(entry));
        assert!(!is_directory_loading(entry));
        assert_eq!(select_directory_error(entry), None);
        assert_eq!(paths(&reloaded, "src"), vec!["src/a.ts"]);
        assert_eq!(effects, vec![list("src", 2)]);

        let (failed, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListFailed {
                    dir: "src".into(),
                    attempt: 1,
                    error: "boom".into(),
                },
            ],
            create_file_tree_state(),
        );
        assert!(!is_directory_loaded(dir_entry(&failed, "src")));
        assert_eq!(select_directory_error(dir_entry(&failed, "src")), Some("boom"));
        assert_eq!(
            effects.last(),
            Some(&FileTreeEffect::NotifyError {
                message: "boom".into()
            })
        );

        let retry = transition_file_tree(
            failed,
            FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            },
        );
        assert_eq!(retry.effects, vec![list("src", 2)]);
    }

    #[test]
    fn subdirectory_removal_or_file_replacement_drops_entries_and_state() {
        let (loaded, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts"), directory("src/sub")],
                },
                FileTreeEvent::DirExpanded {
                    dir: "src/sub".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src/sub".into(),
                    attempt: 2,
                    nodes: vec![file("src/sub/old.ts"), directory("src/sub/deep")],
                },
                FileTreeEvent::DirExpanded {
                    dir: "src/sub/deep".into(),
                    list: true,
                },
            ],
            create_file_tree_state(),
        );
        for next in [
            vec![file("src/a.ts")],
            vec![file("src/a.ts"), file("src/sub")],
        ] {
            let (refreshed, _) = replay(
                vec![
                    FileTreeEvent::ListRequested {
                        dir: "src".into(),
                        force: true,
                    },
                    FileTreeEvent::ListLoaded {
                        dir: "src".into(),
                        attempt: 4,
                        nodes: next.clone(),
                    },
                ],
                loaded.clone(),
            );
            let dirs: Vec<String> = match &refreshed {
                FileTreeState::Active { dirs, .. } => dirs.keys().cloned().collect(),
                _ => Vec::new(),
            };
            assert_eq!(dirs, vec!["".to_string(), "src".to_string()]);
            let mut expected: Vec<String> = next.iter().map(|node| node.path.clone()).collect();
            expected.sort();
            let mut actual: Vec<String> = match &refreshed {
                FileTreeState::Active { nodes, .. } => nodes.keys().cloned().collect(),
                _ => Vec::new(),
            };
            actual.sort();
            assert_eq!(actual, expected);

            let late = transition_file_tree(
                refreshed.clone(),
                FileTreeEvent::ListLoaded {
                    dir: "src/sub/deep".into(),
                    attempt: 3,
                    nodes: vec![],
                },
            );
            assert_eq!(late.state, refreshed);
            assert!(late.effects.is_empty());

            let reopened = transition_file_tree(
                refreshed,
                FileTreeEvent::DirExpanded {
                    dir: "src/sub".into(),
                    list: true,
                },
            );
            assert_eq!(reopened.effects, vec![list("src/sub", 5)]);
        }
    }

    #[test]
    fn timeout_ends_listing_and_queued_reload_runs() {
        let (loading, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let failed = transition_file_tree(
            loading.clone(),
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 1,
            },
        );
        assert_eq!(
            dir_entry(&failed.state, "src"),
            Some(&DirectoryState::Failed {
                expanded: false,
                error: None
            })
        );
        assert_eq!(
            failed.effects,
            vec![FileTreeEffect::NotifyError {
                message: String::new()
            }]
        );

        let (refreshing, _) = replay(
            vec![
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
            ],
            loading,
        );
        let kept = transition_file_tree(
            refreshing.clone(),
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 2,
            },
        );
        assert_eq!(
            dir_entry(&kept.state, "src"),
            Some(&DirectoryState::Ready {
                expanded: false,
                children: vec!["src/a.ts".into()]
            })
        );
        assert!(kept.effects.is_empty());

        let queued = transition_file_tree(
            refreshing,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        )
        .state;
        let retried = transition_file_tree(
            queued,
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 2,
            },
        );
        assert!(matches!(
            dir_entry(&retried.state, "src"),
            Some(DirectoryState::Refreshing {
                attempt: 3,
                dirty: false,
                ..
            })
        ));
        assert_eq!(retried.effects, vec![list("src", 3)]);
    }

    #[test]
    fn expand_and_collapse_keep_listing_and_list_only_when_asked() {
        let initial = create_file_tree_state();

        let (filtered, effects) = replay(
            vec![FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: false,
            }],
            initial.clone(),
        );
        assert_eq!(
            dir_entry(&filtered, "src"),
            Some(&DirectoryState::Idle { expanded: true })
        );
        assert!(effects.is_empty());

        let (collapsed, _) = replay(
            vec![FileTreeEvent::DirCollapsed {
                dir: "src".into(),
            }],
            initial.clone(),
        );
        assert_eq!(
            dir_entry(&collapsed, "src"),
            Some(&DirectoryState::Idle { expanded: false })
        );

        let (ready, _) = replay(
            vec![
                FileTreeEvent::DirExpanded {
                    dir: "src".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
                FileTreeEvent::DirCollapsed {
                    dir: "src".into(),
                },
            ],
            initial.clone(),
        );
        assert_eq!(paths(&ready, "src"), vec!["src/a.ts"]);

        let reopened = transition_file_tree(
            ready,
            FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            },
        );
        assert!(matches!(
            dir_entry(&reopened.state, "src"),
            Some(DirectoryState::Ready { expanded: true, .. })
        ));
        assert!(reopened.effects.is_empty());
        let again = transition_file_tree(
            reopened.state,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            },
        );
        assert!(again.effects.is_empty());
    }

    #[test]
    fn untouched_tree_ignores_reset_and_disposed_ignores_everything() {
        let initial = create_file_tree_state();
        let reset = transition_file_tree(initial.clone(), FileTreeEvent::Reset);
        assert_eq!(reset.state, initial);

        let (loading, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let disposed = transition_file_tree(loading, FileTreeEvent::Disposed).state;
        assert_eq!(disposed, FileTreeState::Disposed);
        assert!(!can_refresh_directory(&disposed, "src"));

        for event in [
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
            FileTreeEvent::ListFailed {
                dir: "src".into(),
                attempt: 1,
                error: "boom".into(),
            },
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
            FileTreeEvent::Reset,
        ] {
            let result = transition_file_tree(disposed.clone(), event);
            assert_eq!(result.state, disposed);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn rows_follow_expanded_directories_only() {
        let (state, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "".into(),
                    attempt: 1,
                    nodes: vec![directory("src"), file("README.md")],
                },
            ],
            create_file_tree_state(),
        );
        let rows = file_tree_rows(&state);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "src");
        assert!(!rows[0].expanded);

        let (expanded, _) = replay(
            vec![
                FileTreeEvent::DirExpanded {
                    dir: "src".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 2,
                    nodes: vec![file("src/main.rs")],
                },
            ],
            state,
        );
        let rows = file_tree_rows(&expanded);
        assert_eq!(
            rows.iter().map(|r| (r.name.as_str(), r.depth)).collect::<Vec<_>>(),
            vec![("src", 0), ("main.rs", 1), ("README.md", 0)]
        );
    }

    #[test]
    fn content_cache_evicts_by_entry_cap_in_lru_order() {
        let mut cache = FileContentCache::new();
        for n in 0..41 {
            cache.touch(&format!("f-{n}"), Some(1));
        }
        assert_eq!(cache.evict(None), vec!["f-0"]);
        assert!(cache.evict(None).is_empty());
    }

    #[test]
    fn content_cache_evicts_by_byte_cap_preserving_protected() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk));
        cache.touch("b", Some(chunk));
        cache.touch("c", Some(chunk));
        let keep: HashSet<String> = ["a".to_string()].into_iter().collect();
        assert_eq!(cache.evict(Some(&keep)), vec!["b"]);
        assert!(cache.evict(Some(&keep)).is_empty());
    }

    #[test]
    fn content_cache_evicts_past_protected_paths_it_does_not_hold() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk * 2));
        cache.touch("b", Some(chunk));
        let keep: HashSet<String> = ["a", "unloaded-1", "unloaded-2"]
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(cache.evict(Some(&keep)), vec!["b"]);
    }

    #[test]
    fn content_cache_stops_after_one_pass_when_only_protected_remain_over_budget() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk * 3));
        let keep: HashSet<String> = ["a".to_string()].into_iter().collect();
        assert!(cache.evict(Some(&keep)).is_empty());
    }

    #[test]
    fn content_cache_accounts_for_overwrites_touches_removals_and_resets() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk));
        cache.touch("b", Some(chunk));
        cache.touch("a", Some(1));
        cache.touch("c", Some(chunk));
        assert!(cache.evict(None).is_empty());

        cache.touch("b", None);
        cache.touch("d", Some(chunk));
        assert_eq!(cache.evict(None), vec!["a", "c"]);

        cache.remove("b");
        cache.touch("e", Some(chunk));
        assert!(cache.evict(None).is_empty());

        cache.reset();
        cache.touch("f", Some(chunk));
        cache.touch("g", Some(chunk));
        assert!(cache.evict(None).is_empty());
    }

    #[test]
    fn content_cache_keeps_each_provider_separate() {
        let chunk = 8 * 1024 * 1024;
        let mut first = FileContentCache::new();
        let mut second = FileContentCache::new();
        first.touch("a", Some(chunk));
        first.touch("b", Some(chunk));
        second.touch("x", Some(chunk));
        second.reset();
        first.touch("c", Some(chunk));
        assert_eq!(first.evict(None), vec!["a"]);
        assert!(second.evict(None).is_empty());
    }

    #[test]
    fn approx_bytes_matches_text_and_base64_budget() {
        let mut content = FileContent::text("hello");
        assert_eq!(approx_bytes(&content), 10);
        content.encoding = FileEncoding::Base64;
        content.diff_chars = 3;
        content.patch_chars = 2;
        assert_eq!(approx_bytes(&content), 5 + 10);
        content.bytes_len = Some(100);
        assert_eq!(approx_bytes(&content), 110);
    }

    #[test]
    fn selection_from_lines_normalizes_reverse_range() {
        let selection = selection_from_lines(SelectedLineRange {
            start: 12,
            end: 4,
            side: None,
            end_side: None,
        });
        assert_eq!(
            selection,
            FileSelection {
                start_line: 4,
                end_line: 12,
                start_char: 0,
                end_char: 0
            }
        );
    }
}
