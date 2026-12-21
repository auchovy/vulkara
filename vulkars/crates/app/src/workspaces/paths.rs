//! 路径规范化与工作区清单模型（对应 `packages/util/src/path.ts`、
//! `packages/app/src/workspaces/path-key.ts`、`workspaces/paths.ts`、
//! `workspaces/inventory.ts` 与 `workspaces/files/path.ts`）。
//!
//! 颜色、GPUI 均未出现在此模块：这里只放可单测的纯逻辑，供侧面板文件树、
//! 首页项目列表和新建会话选择器共用。

use std::path::MAIN_SEPARATOR;

/// 会话信息的只读视图。`home` 的会话记录实现这个 trait，工作区模块不反向依赖
/// 任何功能域。
pub trait SessionLike {
    fn session_id(&self) -> &str;
    fn session_directory(&self) -> &str;
    fn session_updated(&self) -> i64;
    fn session_archived(&self) -> bool;
}

/// 已登记的工作树（服务器清单的一项）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorktreeDirectory {
    pub directory: String,
    /// `None` 表示这只登记了目录；`Some(_)` 表示由客户端托管的策略（如 git/copy）。
    pub strategy: Option<String>,
}

impl WorktreeDirectory {
    pub fn new(directory: impl Into<String>, strategy: Option<String>) -> Self {
        Self {
            directory: directory.into(),
            strategy,
        }
    }
}

/// 工作区模块看到的项目视图。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WorkspaceProject {
    pub id: String,
    pub worktree: String,
    pub canonical: Option<String>,
    pub sandboxes: Vec<String>,
    pub worktrees: Vec<WorktreeDirectory>,
}

/// 默认位置设置，对应 `WorkspaceDefaultDestination`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DefaultDestination {
    Local,
    New,
}

/// 删除工作区前的 Git 状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspaceStatus {
    Clean,
    Dirty,
}

/// 删除工作区前的检查结果。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorkspaceDeleteInspection {
    pub active: bool,
    pub linked: bool,
    pub dirty: bool,
}

/// 清单条目：项目 id 与其托管工作区目录。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceRef<'a> {
    pub directory: &'a str,
    pub project_id: &'a str,
}

// ---------------------------------------------------------------------------
// 基础路径函数（comparablePath / containsDirectory / sameDirectory）
// ---------------------------------------------------------------------------

fn is_windows_path(value: &str) -> bool {
    value.as_bytes().get(1) == Some(&b':') || value.starts_with("\\\\")
}

fn is_drive(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic()
}

/// 可比较的路径键：Windows 路径统一正斜杠，除根目录外去掉尾斜杠。
/// 也就是 TS 的 `comparablePath` / `pathKey`。
pub fn comparable_path(path: &str) -> String {
    let normalized = if is_windows_path(path) {
        path.replace('\\', "/")
    } else {
        path.to_string()
    };
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() && normalized.starts_with('/') {
        return "/".to_string();
    }
    if is_drive(trimmed) {
        return format!("{trimmed}/");
    }
    trimmed.to_string()
}

/// 路径键（对应 `path-key.ts` 的 `pathKey`）。
pub fn path_key(path: &str) -> String {
    comparable_path(path)
}

fn normalize_for_contains(value: &str) -> String {
    let key = comparable_path(value);
    let bytes = key.as_bytes();
    let windows_style =
        (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/')
            || key.starts_with("//");
    if windows_style {
        key.to_lowercase()
    } else {
        key
    }
}

/// `child` 等于 `parent` 或位于其中。Windows 盘符与 UNC 路径不区分大小写。
pub fn contains_directory(parent: &str, child: &str) -> bool {
    let root = normalize_for_contains(parent);
    let target = normalize_for_contains(child);
    if target == root {
        return true;
    }
    let prefix = if root.ends_with('/') {
        root
    } else {
        format!("{root}/")
    };
    target.starts_with(&prefix)
}

/// 两个路径是否指向同一目录。
pub fn same_directory(a: &str, b: &str) -> bool {
    contains_directory(a, b) && contains_directory(b, a)
}

/// 取路径最后一段；没有路径时返回空串。
pub fn get_filename(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    match trimmed.rfind(['/', '\\']) {
        Some(index) => &trimmed[index + 1..],
        None => trimmed,
    }
}

/// 取父目录并以 `/` 结尾（对应 `getDirectory`）。
pub fn get_directory(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let parts: Vec<&str> = trimmed.split(['/', '\\']).collect();
    let head = parts[..parts.len().saturating_sub(1)].join("/");
    format!("{head}/")
}

/// 中间截断，超长文件名保留扩展名。
pub fn get_filename_truncated(path: &str, max_length: usize) -> String {
    let filename = get_filename(path);
    if filename.chars().count() <= max_length {
        return filename.to_string();
    }
    let last_dot = filename.rfind('.');
    let extension = match last_dot {
        Some(index) if index > 0 => &filename[index..],
        _ => "",
    };
    let available = max_length.saturating_sub(extension.chars().count() + 1);
    if available == 0 {
        let head: String = filename.chars().take(max_length.saturating_sub(1)).collect();
        return format!("{head}…");
    }
    let head: String = filename.chars().take(available).collect();
    format!("{head}…{extension}")
}

/// 中间截断任意文本。
pub fn truncate_middle(text: &str, max_length: usize) -> String {
    if max_length == 0 {
        return String::new();
    }
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_length {
        return text.to_string();
    }
    let available = max_length - 1;
    let start = available.div_ceil(2);
    let end = available / 2;
    if end == 0 {
        let head: String = chars.iter().take(start).collect();
        return format!("{head}…");
    }
    let head: String = chars.iter().take(start).collect();
    let tail: String = chars.iter().skip(chars.len() - end).collect();
    format!("{head}…{tail}")
}

// ---------------------------------------------------------------------------
// 工作区项目/清单模型（workspaces/paths.ts、inventory.ts）
// ---------------------------------------------------------------------------

/// 项目下、排除主仓库后的沙箱目录。
pub fn workspace_directories(project: &WorkspaceProject) -> Vec<&str> {
    project
        .sandboxes
        .iter()
        .filter(|directory| !same_directory(&project.worktree, directory))
        .map(String::as_str)
        .collect()
}

/// 新会话可选择的所有非主仓库目录（服务器清单 + 项目缓存），去重。
pub fn workspace_selection_directories(
    project: &WorkspaceProject,
    listed: &[WorktreeDirectory],
) -> Vec<String> {
    let mut result = Vec::new();
    let candidates = listed
        .iter()
        .map(|item| item.directory.as_str())
        .chain(project.worktrees.iter().map(|item| item.directory.as_str()))
        .chain(project.sandboxes.iter().map(String::as_str));
    for directory in candidates {
        if same_directory(&project.worktree, directory) {
            continue;
        }
        if result
            .iter()
            .any(|existing: &String| same_directory(existing, directory))
        {
            continue;
        }
        result.push(directory.to_string());
    }
    result
}

/// 由客户端托管策略创建的工作区目录。
pub fn managed_workspace_directories(project: &WorkspaceProject) -> Vec<&str> {
    project
        .worktrees
        .iter()
        .filter(|worktree| worktree.strategy.is_some())
        .map(|worktree| worktree.directory.as_str())
        .filter(|directory| !same_directory(&project.worktree, directory))
        .collect()
}

/// 所有项目的托管工作区清单。
pub fn workspace_inventory<'a>(
    projects: &'a [WorkspaceProject],
) -> Vec<WorkspaceRef<'a>> {
    projects
        .iter()
        .flat_map(|project| {
            managed_workspace_directories(project)
                .into_iter()
                .map(move |directory| WorkspaceRef {
                    directory,
                    project_id: project.id.as_str(),
                })
        })
        .collect()
}

/// 按项目过滤清单；`"all"` 返回全部。
pub fn filter_workspace_inventory<'a>(
    workspaces: &'a [WorkspaceRef<'a>],
    project: &str,
) -> Vec<WorkspaceRef<'a>> {
    if project == "all" {
        return workspaces.to_vec();
    }
    workspaces
        .iter()
        .filter(|workspace| workspace.project_id == project)
        .cloned()
        .collect()
}

/// 项目元数据不带工作树清单时，用已加载的清单补齐。
pub fn with_worktree_inventory(
    project: &WorkspaceProject,
    worktrees: Option<&[WorktreeDirectory]>,
) -> WorkspaceProject {
    let Some(worktrees) = worktrees else {
        return project.clone();
    };
    let mut next = project.clone();
    next.worktrees = worktrees.to_vec();
    next.sandboxes = worktrees
        .iter()
        .map(|item| item.directory.clone())
        .filter(|directory| !same_directory(&project.worktree, directory))
        .collect();
    next
}

/// 某个工作区下未归档的会话，按最近活动倒序。
pub fn sessions_for_workspace<'a, T: SessionLike>(
    sessions: &'a [T],
    workspace: &str,
) -> Vec<&'a T> {
    let mut result: Vec<&T> = sessions
        .iter()
        .filter(|session| !session.session_archived())
        .filter(|session| contains_directory(workspace, session.session_directory()))
        .collect();
    result.sort_by(|a, b| b.session_updated().cmp(&a.session_updated()));
    result
}

/// 合并服务器权威清单与本地缓存；同 id 以更新的时间戳为准，平手保留服务器。
pub fn merge_workspace_session_inventory<'a, T: SessionLike>(
    server: &'a [T],
    cached: &'a [T],
) -> Vec<&'a T> {
    let mut merged: Vec<&T> = server.iter().collect();
    for session in cached {
        match merged
            .iter_mut()
            .find(|current| current.session_id() == session.session_id())
        {
            Some(current) => {
                if session.session_updated() > current.session_updated() {
                    *current = session;
                }
            }
            None => merged.push(session),
        }
    }
    merged
}

/// 删除工作区前的三项检查：是否当前活动位置、是否有未归档会话关联、是否存在未合并更改。
pub fn inspect_workspace_deletion<T: SessionLike>(
    workspace: &str,
    active_directory: Option<&str>,
    sessions: &[T],
    status: WorkspaceStatus,
) -> WorkspaceDeleteInspection {
    WorkspaceDeleteInspection {
        active: active_directory
            .is_some_and(|directory| contains_directory(workspace, directory)),
        linked: sessions.iter().any(|session| {
            !session.session_archived()
                && contains_directory(workspace, session.session_directory())
        }),
        dirty: status == WorkspaceStatus::Dirty,
    }
}

/// 是否是项目下的工作区目录（不是主仓库本身）。
pub fn is_workspace_directory(project: Option<&WorkspaceProject>, directory: &str) -> bool {
    let Some(project) = project else {
        return false;
    };
    if same_directory(&project.worktree, directory) {
        return false;
    }
    workspace_directories(project)
        .iter()
        .any(|workspace| contains_directory(workspace, directory))
}

/// 目录是否属于项目（主仓库或任一沙箱之内）。
pub fn is_project_directory(project: Option<&WorkspaceProject>, directory: &str) -> bool {
    let Some(project) = project else {
        return false;
    };
    std::iter::once(project.worktree.as_str())
        .chain(project.sandboxes.iter().map(String::as_str))
        .any(|root| contains_directory(root, directory))
}

/// 选择值是否是合法的工作区选择："main"、"create"、主仓库或已登记工作区。
pub fn is_workspace_selection(project: Option<&WorkspaceProject>, selection: &str) -> bool {
    if selection == "main" || selection == "create" {
        return true;
    }
    let Some(project) = project else {
        return false;
    };
    if same_directory(&project.worktree, selection) {
        return true;
    }
    is_workspace_directory(Some(project), selection)
}

/// 选择值应落到主仓库（"main"）还是新建工作区（"create"）。
pub fn workspace_selection_destination(selection: &str, project_worktree: &str) -> String {
    if selection == "main" || same_directory(selection, project_worktree) {
        "main".to_string()
    } else {
        "create".to_string()
    }
}

/// 设置项到默认选择值的映射。
pub fn workspace_default_selection(setting: DefaultDestination) -> &'static str {
    match setting {
        DefaultDestination::New => "create",
        DefaultDestination::Local => "main",
    }
}

// ---------------------------------------------------------------------------
// 工作区相对路径（workspaces/files/path.ts）
// ---------------------------------------------------------------------------

/// 去掉 `file://` 协议前缀。
pub fn strip_file_protocol(input: &str) -> &str {
    input.strip_prefix("file://").unwrap_or(input)
}

/// 去掉 `#` 与 `?` 及其后内容，取二者较早出现的位置。
pub fn strip_query_and_hash(input: &str) -> &str {
    let hash = input.find('#');
    let query = input.find('?');
    match (hash, query) {
        (Some(h), Some(q)) => &input[..h.min(q)],
        (Some(h), None) => &input[..h],
        (None, Some(q)) => &input[..q],
        (None, None) => input,
    }
}

/// 解码 git 的 C 风格转义路径（外层带双引号、`\nnn` 八进制等）。
pub fn unquote_git_path(input: &str) -> String {
    if !(input.starts_with('"') && input.ends_with('"') && input.len() >= 2) {
        return input.to_string();
    }
    let body: Vec<char> = input[1..input.len() - 1].chars().collect();
    let mut bytes = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        let ch = body[i];
        if ch != '\\' {
            let mut buf = [0u8; 4];
            bytes.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
            i += 1;
            continue;
        }
        let Some(&next) = body.get(i + 1) else {
            bytes.push(b'\\');
            break;
        };
        if ('0'..='7').contains(&next) {
            let mut digits = String::new();
            for &c in body.iter().skip(i + 1).take(3) {
                if ('0'..='7').contains(&c) {
                    digits.push(c);
                } else {
                    break;
                }
            }
            if digits.is_empty() {
                bytes.push(next as u8);
                i += 2;
                continue;
            }
            if let Ok(value) = u8::from_str_radix(&digits, 8) {
                bytes.push(value);
            }
            i += 1 + digits.chars().count();
            continue;
        }
        let escaped = match next {
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            'b' => '\u{0008}',
            'f' => '\u{000C}',
            'v' => '\u{000B}',
            '\\' => '\\',
            '"' => '"',
            other => other,
        };
        let mut buf = [0u8; 4];
        bytes.extend_from_slice(escaped.encode_utf8(&mut buf).as_bytes());
        i += 2;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// 百分号解码；编码非法时原样返回。
pub fn decode_file_path(input: &str) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let high = (bytes[i + 1] as char).to_digit(16);
            let low = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (high, low) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

/// 按工作区根目录规范化绝对/相对路径，供文件树与选择器使用。
#[derive(Clone, Copy, Debug)]
pub struct WorkspacePathScope<'a> {
    pub root: &'a str,
}

impl<'a> WorkspacePathScope<'a> {
    pub fn new(root: &'a str) -> Self {
        Self { root }
    }

    /// 把 `file://`、查询串、git 引号、百分号编码逐一剥掉，再去掉工作区根前缀。
    pub fn normalize(&self, input: &str) -> String {
        let stripped = strip_query_and_hash(strip_file_protocol(input));
        let decoded = decode_file_path(&unquote_git_path(stripped));
        let mut path = decoded;
        let bytes = path.as_bytes();
        if bytes.len() >= 3
            && matches!(bytes[0], b'/' | b'\\')
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
        {
            path.remove(0);
        }
        let root = self.root;
        let windows = is_windows_path(root);
        let canon_root = if windows {
            root.replace('\\', "/").to_lowercase()
        } else {
            root.replace('\\', "/")
        };
        let canon_path = if windows {
            path.replace('\\', "/").to_lowercase()
        } else {
            path.replace('\\', "/")
        };
        if canon_path.starts_with(&canon_root)
            && (canon_root.ends_with('/')
                || canon_path == canon_root
                || canon_path.as_bytes().get(canon_root.len()) == Some(&b'/'))
        {
            let skipped: String = path.chars().skip(root.chars().count()).collect();
            path = skipped
                .strip_prefix('/')
                .or_else(|| skipped.strip_prefix('\\'))
                .unwrap_or(&skipped)
                .to_string();
        }
        if let Some(rest) = path.strip_prefix("./").or_else(|| path.strip_prefix(".\\")) {
            path = rest.to_string();
        }
        path
    }

    /// 规范化后的路径是否指向工作区之外。
    pub fn is_absolute(&self, path: &str) -> bool {
        if path.starts_with("skill://") || path.starts_with('/') || path.starts_with("\\\\") {
            return true;
        }
        let bytes = path.as_bytes();
        bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\')
    }

    /// 目录键：Windows 根目录统一 `/` 且不留尾斜杠。
    pub fn normalize_dir(&self, input: &str) -> String {
        let path = self.normalize(input);
        let windows = is_windows_path(self.root);
        let value = if windows {
            path.replace('\\', "/")
        } else {
            path
        };
        value.trim_end_matches('/').to_string()
    }
}

/// 当前平台的路径分隔符；界面展示文件名时可用于说明。
pub fn platform_separator() -> char {
    MAIN_SEPARATOR
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_key_normalizes_windows_and_posix_paths() {
        assert_eq!(path_key("/tmp/demo///"), "/tmp/demo");
        assert_eq!(path_key("C:\\tmp\\demo\\\\"), "C:/tmp/demo");
        assert_eq!(path_key("/"), "/");
        assert_eq!(path_key("///"), "/");
        assert_eq!(path_key("C:\\"), "C:/");
        assert_eq!(path_key("C://"), "C:/");
        assert_eq!(path_key("C:///"), "C:/");
        assert_eq!(path_key("c:\\repo\\"), "c:/repo");
        assert_eq!(path_key(""), "");
    }

    #[test]
    fn directory_containment_handles_case_and_separators() {
        assert!(contains_directory("/workspace", "/workspace/packages/app"));
        assert!(contains_directory("C:\\Repo", "c:\\repo\\packages\\app"));
        assert!(!contains_directory("/workspace", "/workspace-other"));
        assert!(same_directory("C:\\repo\\", "c:/repo"));
        assert!(same_directory("/repo/", "/repo"));
        assert!(!same_directory("/repo", "/repo/sub"));
        assert!(contains_directory("\\\\Server\\Share\\root", "\\\\server\\share\\root\\child"));
    }

    #[test]
    fn filename_and_directory_helpers_match_ts() {
        assert_eq!(get_filename("C:\\repo\\src\\main.rs"), "main.rs");
        assert_eq!(get_filename("/repo/src/"), "src");
        assert_eq!(get_filename(""), "");
        assert_eq!(get_directory("C:\\repo\\src\\main.rs"), "C:/repo/src/");
        assert_eq!(truncate_middle("abcdefghij", 6), "abc…ij");
        assert_eq!(get_filename_truncated("/repo/long_filename.tsx", 10), "long_f…tsx");
    }

    #[test]
    fn workspace_selection_directories_deduplicates_by_key() {
        let project = WorkspaceProject {
            id: "p".into(),
            worktree: "C:\\repo".into(),
            canonical: None,
            sandboxes: vec!["C:\\repo".into(), "C:\\other\\ws".into()],
            worktrees: vec![WorktreeDirectory::new("c:/other/ws/", Some("git".into()))],
        };
        let listed = vec![
            WorktreeDirectory::new("C:/repo/.worktrees/a", Some("git".into())),
            WorktreeDirectory::new("C:\\repo", None),
        ];
        let dirs = workspace_selection_directories(&project, &listed);
        assert_eq!(dirs, vec!["C:/repo/.worktrees/a", "C:\\other\\ws"]);
    }

    #[test]
    fn workspace_classification_matches_selection_rules() {
        let project = WorkspaceProject {
            id: "p".into(),
            worktree: "C:\\repo\\".into(),
            canonical: None,
            sandboxes: vec![
                "C:\\repo-workspaces\\feature\\".into(),
                "C:\\repo-workspaces\\other".into(),
            ],
            worktrees: vec![],
        };
        assert!(!is_workspace_directory(Some(&project), "C:\\repo"));
        assert!(is_workspace_directory(
            Some(&project),
            "c:\\repo-workspaces\\feature\\packages\\app"
        ));
        assert!(!is_workspace_directory(Some(&project), "C:\\other"));
        assert!(!is_workspace_directory(None, "C:\\repo-workspaces\\feature"));
        assert!(is_workspace_selection(Some(&project), "main"));
        assert!(is_workspace_selection(Some(&project), "create"));
        assert!(is_workspace_selection(Some(&project), "C:\\repo\\"));
        assert!(is_workspace_selection(
            Some(&project),
            "C:\\repo-workspaces\\feature\\"
        ));
        assert!(!is_workspace_selection(Some(&project), "/other/workspace"));
    }

    #[test]
    fn destination_keeps_local_intent_for_main_and_root() {
        assert_eq!(workspace_selection_destination("main", "/repo"), "main");
        assert_eq!(workspace_selection_destination("/repo/", "/repo"), "main");
        assert_eq!(
            workspace_selection_destination("c:\\repo\\", "C:\\repo"),
            "main"
        );
        assert_eq!(workspace_selection_destination("create", "/repo"), "create");
        assert_eq!(
            workspace_selection_destination("/workspaces/feature", "/repo"),
            "create"
        );
        assert_eq!(
            workspace_default_selection(DefaultDestination::New),
            "create"
        );
        assert_eq!(
            workspace_default_selection(DefaultDestination::Local),
            "main"
        );
    }

    #[test]
    fn inventory_lists_and_filters_managed_workspaces() {
        let projects = vec![
            WorkspaceProject {
                id: "a".into(),
                worktree: "/a".into(),
                canonical: None,
                sandboxes: vec!["/a".into(), "/a/one".into(), "/a/two".into()],
                worktrees: vec![
                    WorktreeDirectory::new("/a", None),
                    WorktreeDirectory::new("/a/one", Some("git".into())),
                    WorktreeDirectory::new("/a/two", Some("git".into())),
                ],
            },
            WorkspaceProject {
                id: "b".into(),
                worktree: "/b".into(),
                canonical: None,
                sandboxes: vec!["/b/one".into()],
                worktrees: vec![WorktreeDirectory::new("/b/one", Some("git".into()))],
            },
        ];
        let inventory = workspace_inventory(&projects);
        let pairs: Vec<(&str, &str)> = inventory
            .iter()
            .map(|item| (item.project_id, item.directory))
            .collect();
        assert_eq!(pairs, vec![("a", "/a/one"), ("a", "/a/two"), ("b", "/b/one")]);
        assert_eq!(filter_workspace_inventory(&inventory, "a").len(), 2);
        assert_eq!(filter_workspace_inventory(&inventory, "all").len(), 3);
    }

    #[test]
    fn deletion_inspection_reports_active_linked_dirty() {
        #[derive(Clone)]
        struct S {
            id: String,
            dir: String,
            updated: i64,
            archived: bool,
        }
        impl SessionLike for S {
            fn session_id(&self) -> &str {
                &self.id
            }
            fn session_directory(&self) -> &str {
                &self.dir
            }
            fn session_updated(&self) -> i64 {
                self.updated
            }
            fn session_archived(&self) -> bool {
                self.archived
            }
        }
        let make = |dir: &str, archived: bool| S {
            id: dir.to_string(),
            dir: dir.to_string(),
            updated: 1,
            archived,
        };

        let report = inspect_workspace_deletion(
            "/workspace",
            Some("/workspace/app"),
            &[] as &[S],
            WorkspaceStatus::Dirty,
        );
        assert_eq!(
            report,
            WorkspaceDeleteInspection {
                active: true,
                linked: false,
                dirty: true
            }
        );

        let report = inspect_workspace_deletion(
            "/workspace",
            None,
            &[make("/workspace/packages/app", false)],
            WorkspaceStatus::Dirty,
        );
        assert!(report.linked);
        assert!(!report.active);

        let report = inspect_workspace_deletion(
            "/workspace",
            None,
            &[make("/workspace", true)],
            WorkspaceStatus::Clean,
        );
        assert!(!report.linked);
        assert!(!report.dirty);
    }

    #[test]
    fn sessions_for_workspace_sorts_by_updated_and_skips_archived() {
        struct S(&'static str, &'static str, i64, bool);
        impl SessionLike for S {
            fn session_id(&self) -> &str {
                self.0
            }
            fn session_directory(&self) -> &str {
                self.1
            }
            fn session_updated(&self) -> i64 {
                self.2
            }
            fn session_archived(&self) -> bool {
                self.3
            }
        }
        let sessions = vec![
            S("old", "/workspace", 2, false),
            S("nested", "/workspace/packages/app", 3, false),
            S("archived", "/workspace", 4, true),
            S("other", "/other", 6, false),
        ];
        let ids: Vec<&str> = sessions_for_workspace(&sessions, "/workspace")
            .iter()
            .map(|item| item.session_id())
            .collect();
        assert_eq!(ids, vec!["nested", "old"]);
    }

    #[test]
    fn merge_inventory_prefers_newer_and_keeps_server_on_tie() {
        struct S(&'static str, &'static str, i64, bool);
        impl SessionLike for S {
            fn session_id(&self) -> &str {
                self.0
            }
            fn session_directory(&self) -> &str {
                self.1
            }
            fn session_updated(&self) -> i64 {
                self.2
            }
            fn session_archived(&self) -> bool {
                self.3
            }
        }
        let server = vec![S("session", "/destination", 3, false)];
        let cached_newer = vec![S("session", "/source", 4, false)];
        let cached_tie = vec![S("session", "/source", 3, false)];
        assert_eq!(
            merge_workspace_session_inventory(&server, &cached_newer)[0].session_directory(),
            "/source"
        );
        assert_eq!(
            merge_workspace_session_inventory(&server, &cached_tie)[0].session_directory(),
            "/destination"
        );
    }

    #[test]
    fn workspace_path_scope_normalizes_relative_and_absolute_paths() {
        let scope = WorkspacePathScope::new("C:\\work\\repo");
        assert_eq!(scope.normalize("C:\\work\\repo\\src\\main.rs"), "src\\main.rs");
        assert_eq!(
            scope.normalize("file:///C:/work/repo/src/main.rs?x=1#L2"),
            "src/main.rs"
        );
        assert_eq!(scope.normalize("./README.md"), "README.md");
        assert_eq!(scope.normalize("D:\\elsewhere\\a.ts"), "D:\\elsewhere\\a.ts");
        assert!(scope.is_absolute("D:\\elsewhere\\a.ts"));
        assert!(!scope.is_absolute("src/main.rs"));
        assert!(scope.is_absolute("skill://foo"));
        assert_eq!(scope.normalize_dir("C:\\work\\repo\\src\\"), "src");

        let unix = WorkspacePathScope::new("/work/repo");
        assert_eq!(unix.normalize("/work/repo/pkg/a.rs"), "pkg/a.rs");
        assert_eq!(unix.normalize("./a.rs"), "a.rs");
    }

    #[test]
    fn git_and_percent_decoding_handle_escapes() {
        assert_eq!(unquote_git_path("\"a\\tb\\303\\251\""), "a\tbé");
        assert_eq!(decode_file_path("a%20b.ts"), "a b.ts");
        assert_eq!(decode_file_path("bad%zz"), "bad%zz");
        assert_eq!(strip_query_and_hash("a?b#c"), "a");
    }
}
