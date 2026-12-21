//! 知识库工作区的导航与选择状态，以及书架 / 书本 / 检索三面用的纯筛选与排序。
//! 对应 Electron `packages/app/src/knowledge/workspace/{state,shelf,book}.tsx`。

use super::model::{
    KnowledgeFile, KnowledgeLibrary, file_folder, file_name, file_status, file_updated_at,
    format_when, full_name, library_updated_at,
};

/// 内容页每页条目数。
pub const PAGE_SIZE: usize = 20;

/// 知识库目的地的三个面：书架、打开的一本书、全文检索。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspaceView {
    Libraries,
    Library,
    Search,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LibrarySort {
    Updated,
    Name,
    Count,
}

impl LibrarySort {
    pub fn label(self) -> &'static str {
        match self {
            Self::Updated => "最近更新",
            Self::Name => "名称",
            Self::Count => "文档数",
        }
    }
}

/// 目录页一次只按一种处理状态收窄章节列表。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatusFilter {
    All,
    Ready,
    Busy,
    Flag,
}

impl StatusFilter {
    pub fn label(self) -> &'static str {
        match self {
            Self::All => "全部状态",
            Self::Ready => "已就绪",
            Self::Busy => "处理中",
            Self::Flag => "失败",
        }
    }
}

/// 章节状态到筛选分组的映射：失败归标记，就绪归就绪，其余都在处理中。
pub fn file_state(status: super::model::KnowledgeFileStatus) -> StatusFilter {
    use super::model::KnowledgeFileStatus::{Failed, Ready};
    match status {
        Failed => StatusFilter::Flag,
        Ready => StatusFilter::Ready,
        _ => StatusFilter::Busy,
    }
}

/// 工作区自己的导航与选择；库内容仍留在知识库存储里。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceState {
    pub view: WorkspaceView,
    pub library_id: Option<String>,
    pub doc_path: Option<String>,
    /// 目录页在本书内查找的查询词。
    pub query: String,
    pub status: StatusFilter,
    /// 章节必须来自的导入来源；缺省表示全部文件夹。
    pub folder: Option<String>,
    /// 目录页页码，从 1 开始，由书本按筛选后的长度夹紧。
    pub file_page: usize,
    /// 书架的标题筛选。
    pub library_query: String,
    pub library_sort: LibrarySort,
    pub search_query: String,
    /// 快捷键重新打开检索视图时递增，用于重新聚焦输入框。
    pub search_focused: u64,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            view: WorkspaceView::Libraries,
            library_id: None,
            doc_path: None,
            query: String::new(),
            status: StatusFilter::All,
            folder: None,
            file_page: 1,
            library_query: String::new(),
            library_sort: LibrarySort::Updated,
            search_query: String::new(),
            search_focused: 0,
        }
    }
}

impl WorkspaceState {
    pub fn go(&mut self, view: WorkspaceView) {
        self.view = view;
    }

    pub fn open_library(&mut self, library_id: &str) {
        self.library_id = Some(library_id.to_string());
        self.view = WorkspaceView::Library;
        self.query.clear();
        self.status = StatusFilter::All;
        self.folder = None;
        self.file_page = 1;
        self.doc_path = None;
    }

    pub fn close_library(&mut self) {
        self.library_id = None;
        self.doc_path = None;
        self.view = WorkspaceView::Libraries;
    }

    /// 打开书本右页的章节。
    pub fn open_doc(&mut self, library_id: &str, path: &str) {
        self.library_id = Some(library_id.to_string());
        self.doc_path = Some(path.to_string());
    }

    pub fn close_doc(&mut self) {
        self.doc_path = None;
    }

    pub fn clear_file_filters(&mut self) {
        self.query.clear();
        self.status = StatusFilter::All;
        self.folder = None;
        self.file_page = 1;
    }

    pub fn open_search(&mut self) {
        self.view = WorkspaceView::Search;
        self.search_focused += 1;
    }
}

/// 未删除的可读文档，按更新时间从新到旧排列。
pub fn own_files(library: &KnowledgeLibrary) -> Vec<KnowledgeFile> {
    let mut files: Vec<KnowledgeFile> = library
        .files
        .iter()
        .filter(|file| file.deleted_at.is_none())
        .cloned()
        .collect();
    files.sort_by_key(|file| std::cmp::Reverse(file_updated_at(file)));
    files
}

/// 章节列表按状态、文件夹与查询词过滤。
pub fn filter_files(
    files: &[KnowledgeFile],
    query: &str,
    status: StatusFilter,
    folder: Option<&str>,
) -> Vec<KnowledgeFile> {
    let needle = query.trim().to_lowercase();
    files
        .iter()
        .filter(|file| status == StatusFilter::All || file_state(file_status(file)) == status)
        .filter(|file| folder.is_none_or(|target| file_folder(file) == target))
        .filter(|file| {
            if needle.is_empty() {
                return true;
            }
            let haystack = format!("{}\n{}", file_name(file), file.path).to_lowercase();
            haystack.contains(&needle)
        })
        .cloned()
        .collect()
}

/// 筛选后的章节分页；页码按筛选后的长度夹紧。
pub fn paged_files(files: &[KnowledgeFile], page: usize) -> (usize, Vec<KnowledgeFile>) {
    let page_count = files.len().div_ceil(PAGE_SIZE).max(1);
    let page = page.clamp(1, page_count);
    let start = (page - 1) * PAGE_SIZE;
    let end = (start + PAGE_SIZE).min(files.len());
    (page, files[start..end].to_vec())
}

/// 各状态分组下的章节数。
pub fn file_counts(files: &[KnowledgeFile]) -> (usize, usize, usize, usize) {
    let mut ready = 0;
    let mut busy = 0;
    let mut flag = 0;
    for file in files {
        match file_state(file_status(file)) {
            StatusFilter::Ready => ready += 1,
            StatusFilter::Busy => busy += 1,
            StatusFilter::Flag => flag += 1,
            StatusFilter::All => {}
        }
    }
    (files.len(), ready, busy, flag)
}

/// 书架上显示的知识库：按查询词筛名称与说明，再按选定顺序排列。
pub fn shelf_rows(
    libraries: &[KnowledgeLibrary],
    query: &str,
    sort: LibrarySort,
) -> Vec<KnowledgeLibrary> {
    let needle = query.trim().to_lowercase();
    let mut rows: Vec<KnowledgeLibrary> = libraries
        .iter()
        .filter(|library| {
            if needle.is_empty() {
                return true;
            }
            let haystack = format!(
                "{}\n{}",
                library.name,
                library.description.as_deref().unwrap_or("")
            )
            .to_lowercase();
            haystack.contains(&needle)
        })
        .cloned()
        .collect();

    match sort {
        LibrarySort::Name => rows.sort_by(|left, right| left.name.cmp(&right.name)),
        LibrarySort::Count => rows.sort_by(|left, right| {
            own_files(right)
                .len()
                .cmp(&own_files(left).len())
                .then_with(|| left.name.cmp(&right.name))
        }),
        LibrarySort::Updated => {
            rows.sort_by_key(|library| std::cmp::Reverse(library_updated_at(library)));
        }
    }
    rows
}

/// 书架顶部汇总：知识库数、文档数、段落数与向量数。
pub fn shelf_totals(libraries: &[KnowledgeLibrary]) -> (usize, usize, usize, usize) {
    let mut documents = 0;
    let mut chunks = 0;
    let mut vectors = 0;
    for library in libraries {
        let files = own_files(library);
        documents += files.len();
        chunks += files
            .iter()
            .map(|file| super::model::file_chunks(file) as usize)
            .sum::<usize>();
        vectors += library.index.embedded as usize;
    }
    (libraries.len(), documents, chunks, vectors)
}

/// 书本左侧目录按文件夹分组，保留筛选后的顺序。
pub fn file_groups(files: &[KnowledgeFile]) -> Vec<(String, Vec<KnowledgeFile>)> {
    let mut groups: Vec<(String, Vec<KnowledgeFile>)> = Vec::new();
    for file in files {
        let directory = match file.path.rfind('/') {
            Some(index) if index > 0 => file.path[..index].to_string(),
            _ => String::new(),
        };
        if let Some((_, entries)) = groups.iter_mut().find(|(name, _)| *name == directory) {
            entries.push(file.clone());
        } else {
            groups.push((directory, vec![file.clone()]));
        }
    }
    groups
}

/// 知识库列表行需要的摘要文案。
pub fn library_meta(library: &KnowledgeLibrary, now: i64) -> String {
    let files = own_files(library);
    let processing = files
        .iter()
        .filter(|file| file_status(file).is_busy())
        .count();
    let failed = files
        .iter()
        .filter(|file| file_status(file) == super::model::KnowledgeFileStatus::Failed)
        .count();
    let mut parts = vec![format!("{} 份资料", files.len())];
    if processing > 0 {
        parts.push(format!("{processing} 个处理中"));
    }
    if failed > 0 {
        parts.push(format!("{failed} 个失败"));
    }
    parts.push(format!(
        "更新于 {}",
        format_when(Some(library_updated_at(library)), now)
    ));
    parts.join(" · ")
}

/// 行内展示的文件标题：重命名后的标签优先。
pub fn file_display_title(file: &KnowledgeFile) -> String {
    full_name(file).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::model::{
        DiscardReason, KnowledgeFileKind, KnowledgeFileProcessing, KnowledgeFileStatus,
        KnowledgeImportStats, KnowledgeIndexHealth, LibraryStatus,
    };

    fn file(path: &str, name: &str, updated: i64, status: KnowledgeFileStatus) -> KnowledgeFile {
        KnowledgeFile {
            path: path.to_string(),
            name: name.to_string(),
            label: None,
            size: 10,
            kind: KnowledgeFileKind::Document,
            root: "/root".to_string(),
            source: format!("/disk/{name}"),
            hash: String::new(),
            signature: String::new(),
            length: 1,
            folder: None,
            favorite: false,
            opened_at: None,
            updated_at: Some(updated),
            deleted_at: None,
            flag: None,
            processing: Some(KnowledgeFileProcessing {
                status,
                progress: None,
                chunks: Some(3),
                embedded: Some(3),
                error: None,
                at: None,
            }),
        }
    }

    fn library(id: &str, name: &str, updated: i64, files: Vec<KnowledgeFile>) -> KnowledgeLibrary {
        KnowledgeLibrary {
            id: id.to_string(),
            name: name.to_string(),
            description: Some("工作笔记".into()),
            created_at: 1,
            files,
            sources: vec![],
            stats: KnowledgeImportStats::default(),
            discards: vec![],
            flags: vec![],
            favorite: false,
            opened_at: None,
            updated_at: Some(updated),
            folders: vec![],
            index: KnowledgeIndexHealth {
                status: LibraryStatus::Ready,
                embedded: 6,
                chunks: 6,
            },
        }
    }

    #[test]
    fn filters_by_status_folder_and_name() {
        let mut deleted = file("notes/old.md", "old.md", 5, KnowledgeFileStatus::Ready);
        deleted.deleted_at = Some(1);
        let files = vec![
            file("notes/a.md", "a.md", 10, KnowledgeFileStatus::Ready),
            file("notes/b.md", "b.md", 20, KnowledgeFileStatus::Indexing),
            file("other/c.pdf", "c.pdf", 30, KnowledgeFileStatus::Failed),
            deleted,
        ];

        let all = filter_files(&files, "", StatusFilter::All, None);
        assert_eq!(all.len(), 3);

        let busy = filter_files(&files, "", StatusFilter::Busy, None);
        assert_eq!(busy.len(), 1);
        assert_eq!(busy[0].path, "notes/b.md");

        let flagged = filter_files(&files, "", StatusFilter::Flag, None);
        assert_eq!(flagged.len(), 1);
        assert_eq!(flagged[0].path, "other/c.pdf");

        let folder = filter_files(&files, "", StatusFilter::All, Some("notes"));
        assert_eq!(folder.len(), 2);

        let named = filter_files(&files, "C.PDF", StatusFilter::All, None);
        assert_eq!(named.len(), 1);
        assert_eq!(named[0].path, "other/c.pdf");

        let counts = file_counts(&files);
        assert_eq!(counts, (3, 1, 1, 1));
    }

    #[test]
    fn pages_clamp_and_slice_twenty_per_page() {
        let files: Vec<KnowledgeFile> = (0..45)
            .map(|i| file(&format!("n/f{i}.md"), &format!("f{i}.md"), i, KnowledgeFileStatus::Ready))
            .collect();
        let (page, items) = paged_files(&files, 99);
        assert_eq!(page, 3);
        assert_eq!(items.len(), 5);
        let (page, items) = paged_files(&files, 0);
        assert_eq!(page, 1);
        assert_eq!(items.len(), 20);
    }

    #[test]
    fn shelf_filters_and_sorts_libraries() {
        let alpha = library(
            "a",
            "Alpha",
            10,
            vec![
                file("x/1.md", "1.md", 1, KnowledgeFileStatus::Ready),
                file("x/2.md", "2.md", 2, KnowledgeFileStatus::Ready),
            ],
        );
        let beta = library(
            "b",
            "Beta",
            20,
            vec![file("y/1.md", "1.md", 1, KnowledgeFileStatus::Ready)],
        );
        let libraries = vec![alpha, beta];

        let by_name = shelf_rows(&libraries, "", LibrarySort::Name);
        assert_eq!(by_name[0].id, "a");
        let by_updated = shelf_rows(&libraries, "", LibrarySort::Updated);
        assert_eq!(by_updated[0].id, "b");
        let by_count = shelf_rows(&libraries, "", LibrarySort::Count);
        assert_eq!(by_count[0].id, "a");

        let filtered = shelf_rows(&libraries, "工作笔记", LibrarySort::Updated);
        assert_eq!(filtered.len(), 2);
        let none = shelf_rows(&libraries, "不存在", LibrarySort::Updated);
        assert!(none.is_empty());

        let totals = shelf_totals(&libraries);
        assert_eq!(totals, (2, 3, 9, 12));
    }

    #[test]
    fn workspace_state_resets_filters_on_open_and_close() {
        let mut state = WorkspaceState::default();
        state.query = "旧".into();
        state.status = StatusFilter::Busy;
        state.file_page = 4;
        state.open_library("lib");
        assert_eq!(state.view, WorkspaceView::Library);
        assert_eq!(state.library_id.as_deref(), Some("lib"));
        assert!(state.query.is_empty());
        assert_eq!(state.status, StatusFilter::All);
        assert_eq!(state.file_page, 1);
        assert!(state.doc_path.is_none());

        state.open_doc("lib", "a/b.md");
        assert_eq!(state.doc_path.as_deref(), Some("a/b.md"));
        state.close_library();
        assert_eq!(state.view, WorkspaceView::Libraries);
        assert!(state.library_id.is_none());

        state.open_search();
        assert_eq!(state.view, WorkspaceView::Search);
        assert_eq!(state.search_focused, 1);
    }

    #[test]
    fn groups_files_by_directory_and_summarizes_meta() {
        let files = vec![
            file("notes/a.md", "a.md", 1, KnowledgeFileStatus::Ready),
            file("notes/sub/b.md", "b.md", 2, KnowledgeFileStatus::Failed),
            file("root.md", "root.md", 3, KnowledgeFileStatus::Ready),
        ];
        let groups = file_groups(&files);
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].0, "notes");
        assert_eq!(groups[1].0, "notes/sub");
        assert_eq!(groups[2].0, "");

        let lib = library("x", "X", 1_000, files);
        let meta = library_meta(&lib, 1_000 + 5_000);
        assert!(meta.contains("3 份资料"));
        assert!(meta.contains("1 个失败"));
        assert!(meta.contains("刚刚"));
        assert_eq!(
            super::super::model::discard_group(DiscardReason::Duplicate).label(),
            "已去重"
        );
    }
}
