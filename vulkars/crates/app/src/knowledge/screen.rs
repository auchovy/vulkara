//! 知识库屏幕：书架、打开的书本（目录 + 阅读页）与全文检索三个面。
//! 对外契约与 Electron `packages/app/src/knowledge/route.tsx` 的工作区一致。

use gpui::{
    App, ClickEvent, Context, Div, Entity, FontWeight, Render, Stateful, Subscription, Window, div,
    prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::Navigation;

use super::model::{
    ImportJobs, KnowledgeLibrary, PreviewEvent, PreviewState, SearchEvent, SearchHit, SearchState,
    file_chunks, file_folder, file_name, file_status, file_type, file_vectors, format_bytes,
    format_when, group_label, preview_transition, search_transition, source_label, visible_hits,
};
use super::workspace::{
    LibrarySort, StatusFilter, WorkspaceState, WorkspaceView, file_counts, filter_files,
    own_files, paged_files, shelf_rows, shelf_totals,
};

/// 知识库屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    _navigation_sub: Subscription,
    pub state: WorkspaceState,
    pub libraries: Vec<KnowledgeLibrary>,
    pub preview: PreviewState,
    pub search: SearchState,
    pub imports: ImportJobs,
    pub search_attempt: u64,
    pub loaded: bool,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            _navigation_sub: subscription,
            state: WorkspaceState::default(),
            libraries: Vec::new(),
            preview: PreviewState::Idle,
            search: SearchState::Idle,
            imports: ImportJobs::new(),
            search_attempt: 0,
            loaded: false,
        }
    }

    /// 服务端列表返回后替换本地库视图。
    pub fn set_libraries(&mut self, libraries: Vec<KnowledgeLibrary>, cx: &mut Context<Self>) {
        self.libraries = libraries;
        self.loaded = true;
        cx.notify();
    }

    /// 提交一次检索；attempt 递增，旧 attempt 的返回由状态机丢弃。
    pub fn submit_search(&mut self, query: String, cx: &mut Context<Self>) {
        self.search_attempt += 1;
        self.search = search_transition(
            self.search.clone(),
            SearchEvent::QuerySubmitted {
                query: query.clone(),
                attempt: self.search_attempt,
            },
        );
        self.state.search_query = query;
        cx.notify();
    }

    /// 检索结果回到屏幕；attempt 不匹配时状态机保持原状。
    pub fn complete_search(
        &mut self,
        attempt: u64,
        hits: Vec<SearchHit>,
        elapsed: u64,
        cx: &mut Context<Self>,
    ) {
        self.search = search_transition(
            self.search.clone(),
            SearchEvent::QueryCompleted {
                attempt,
                hits,
                elapsed,
            },
        );
        cx.notify();
    }

    fn current_library(&self) -> Option<&KnowledgeLibrary> {
        let id = self.state.library_id.as_deref()?;
        self.libraries.iter().find(|library| library.id == id)
    }

    fn render_header(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let title = match self.state.view {
            WorkspaceView::Libraries => "知识库",
            WorkspaceView::Library => "书架",
            WorkspaceView::Search => "检索书架",
        };
        let mut header = div()
            .flex_shrink_0()
            .h(theme.layout.titlebar_height)
            .px_5()
            .flex()
            .items_center()
            .gap_3()
            .border_b_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.titlebar_bg);

        if self.state.view == WorkspaceView::Libraries {
            header = header.child(
                div()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            );
        } else {
            let on_back = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.preview = PreviewState::Idle;
                this.state.close_library();
                cx.notify();
            });
            header = header.child(button(theme, "kb-back", "‹ 返回知识库", false, on_back));
            let label = match self.state.view {
                WorkspaceView::Library => self
                    .current_library()
                    .map(|library| library.name.clone())
                    .unwrap_or_else(|| "书架".to_string()),
                _ => title.to_string(),
            };
            header = header.child(
                div()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(label),
            );
        }

        header = header.child(div().flex_1());

        if self.state.view != WorkspaceView::Search {
            let on_search = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.state.open_search();
                cx.notify();
            });
            header = header.child(button(theme, "kb-search", "搜索知识", false, on_search));
        }

        header.child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(self.header_note()),
        )
    }

    fn header_note(&self) -> String {
        match self.state.view {
            WorkspaceView::Libraries => format!("{} 个知识库", self.libraries.len()),
            WorkspaceView::Library => self
                .current_library()
                .map(|library| format!("{} 份资料", own_files(library).len()))
                .unwrap_or_default(),
            WorkspaceView::Search => match &self.search {
                SearchState::Ready { hits, elapsed, .. } => {
                    format!("{} 条结果 · {elapsed} 毫秒", hits.len())
                }
                SearchState::Searching { query, .. } => format!("正在搜索「{query}」…"),
                SearchState::Failed { .. } => "搜索失败".to_string(),
                SearchState::Idle => "搜索所有已建立索引的知识库".to_string(),
            },
        }
    }

    fn render_shelf(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let now = now_millis();
        let (lib_count, docs, chunks, vectors) = shelf_totals(&self.libraries);
        let rows = shelf_rows(
            &self.libraries,
            &self.state.library_query,
            self.state.library_sort,
        );

        let mut body = div()
            .id("kb-shelf-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_4()
            .p_6();

        body = body.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .text_size(px(20.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("书架"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(format!(
                            "{lib_count} 个知识库 · {docs} 份文档 · {chunks} 个段落 · {vectors} 条向量"
                        )),
                ),
        );

        body = body.child(self.render_shelf_toolbar(theme, cx));

        if rows.is_empty() {
            let (title, hint) = if self.libraries.is_empty() {
                if self.loaded {
                    ("还没有知识库", "新建知识库后，导入文件夹或文件来建立索引。")
                } else {
                    ("正在加载知识库…", "连接服务端后显示全部知识库。")
                }
            } else {
                (
                    "书架上没有符合条件的知识库",
                    "换个书名试试，或清除筛选查看全部藏书。",
                )
            };
            return body.child(empty_state(theme, title, hint));
        }

        let cards: Vec<Stateful<Div>> = rows
            .iter()
            .enumerate()
            .map(|(index, library)| self.library_card(theme, index, library, now, cx))
            .collect();
        body.child(div().flex().flex_col().gap_2().children(cards))
    }

    fn render_shelf_toolbar(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let sort = self.state.library_sort;
        let mut row = div()
            .flex()
            .items_center()
            .gap_2()
            .h(px(36.))
            .px_3()
            .rounded_md()
            .border_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.raised_bg)
            .child(
                div()
                    .text_size(px(13.))
                    .text_color(theme.colors.text_muted)
                    .child("搜索知识库"),
            )
            .child(div().flex_1());

        for option in [LibrarySort::Updated, LibrarySort::Name, LibrarySort::Count] {
            let selected = option == sort;
            let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.state.library_sort = option;
                cx.notify();
            });
            let id = format!("kb-sort-{}", option.label());
            let chip = div()
                .id(id)
                .h(px(26.))
                .px_2()
                .flex()
                .items_center()
                .rounded_md()
                .text_size(px(12.))
                .cursor_pointer()
                .when(selected, |el| {
                    el.bg(theme.colors.active_bg)
                        .text_color(theme.colors.text_base)
                })
                .when(!selected, |el| {
                    el.text_color(theme.colors.text_secondary)
                        .hover(|style| style.bg(theme.colors.hover_bg))
                })
                .on_click(on_click)
                .child(option.label());
            row = row.child(chip);
        }
        row
    }

    fn library_card(
        &self,
        theme: &Theme,
        index: usize,
        library: &KnowledgeLibrary,
        now: i64,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let id = library.id.clone();
        let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.preview = PreviewState::Idle;
            this.state.open_library(&id);
            cx.notify();
        });
        let source = library
            .sources
            .first()
            .map(|root| source_label(root))
            .unwrap_or_else(|| "本地".to_string());
        let files = own_files(library);
        let chunks: u32 = files.iter().map(file_chunks).sum();
        let meta = format!(
            "{} 份文档 · {} 个段落 · 更新于 {}",
            files.len(),
            chunks,
            format_when(library.updated_at.or(Some(library.created_at)), now)
        );

        div()
            .id(format!("kb-library-{}", library.id))
            .flex()
            .flex_col()
            .gap_2()
            .p_4()
            .rounded_lg()
            .border_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.raised_bg)
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.active_bg))
            .on_click(on_click)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .size(px(40.))
                            .rounded_md()
                            .flex()
                            .items_center()
                            .justify_center()
                            .bg(theme.colors.active_bg)
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(theme.colors.text_secondary)
                            .child(format!("{:02}", index + 1)),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_0p5()
                            .child(
                                div()
                                    .text_size(px(14.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .child(library.name.clone()),
                            )
                            .child(
                                div()
                                    .text_size(px(12.))
                                    .text_color(theme.colors.text_muted)
                                    .child(format!("{:02} · {source}", index + 1)),
                            ),
                    )
                    .child(div().flex_1())
                    .child(
                        div()
                            .text_size(px(12.)
                            )
                            .text_color(theme.colors.text_muted)
                            .child(library.index.status.label()),
                    ),
            )
            .when_some(library.description.clone(), |el, description| {
                el.child(
                    div()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_secondary)
                        .child(description),
                )
            })
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child(meta),
            )
    }

    fn render_book(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let Some(library) = self.current_library().cloned() else {
            return div()
                .id("kb-book-empty")
                .flex_1()
                .flex()
                .items_center()
                .justify_center()
                .child(empty_state(
                    theme,
                    "尚未打开知识库",
                    "从书架选择一本知识库后在这里阅读目录与正文。",
                ));
        };

        let own = own_files(&library);
        let filtered = filter_files(
            &own,
            &self.state.query,
            self.state.status,
            self.state.folder.as_deref(),
        );
        let (page, paged) = paged_files(&filtered, self.state.file_page);
        let (total, ready, busy, flag) = file_counts(&own);
        let no_ready = own.is_empty();

        let mut toc = div()
            .w(px(320.))
            .flex_shrink_0()
            .h_full()
            .min_h(px(0.))
            .flex()
            .flex_col()
            .border_r_1()
            .border_color(theme.colors.hairline)
            .child(
                div()
                    .flex_shrink_0()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .p_4()
                    .border_b_1()
                    .border_color(theme.colors.hairline)
                    .child(
                        div()
                            .text_size(px(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("目录"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(theme.colors.text_muted)
                            .child(format!("{total} 份资料")),
                    )
                    .child(self.status_filter_row(theme, total, ready, busy, flag, cx)),
            );

        if let Some(job) = self.imports.get(&library.id) {
            toc = toc.child(
                div()
                    .flex_shrink_0()
                    .mx_4()
                    .mt_3()
                    .p_2()
                    .rounded_md()
                    .bg(theme.colors.active_bg)
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(theme.colors.text_base)
                            .child(format!(
                                "{}：{} / {}",
                                job.stage.label(),
                                job.processed,
                                job.total
                            )),
                    )
                    .when(!job.current.is_empty(), |el| {
                        el.child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child(job.current.clone()),
                        )
                    }),
            );
        }

        if no_ready {
            toc = toc.child(
                div().p_4().child(empty_state(
                    theme,
                    "这个知识库还是空的",
                    "添加资料，或拖入文件夹为其中的文档建立索引。",
                )),
            );
        } else if paged.is_empty() {
            toc = toc.child(
                div().p_4().child(empty_state(
                    theme,
                    "没有符合条件的资料",
                    "换个关键词，或清除筛选条件。",
                )),
            );
        } else {
            let rows: Vec<Stateful<Div>> = paged
                .iter()
                .map(|file| self.chapter_row(theme, &library.id, file, cx))
                .collect();
            toc = toc
                .child(
                    div()
                        .id("kb-chapters-scroll")
                        .flex_1()
                        .min_h(px(0.))
                        .overflow_y_scroll()
                        .flex()
                        .flex_col()
                        .p_2()
                        .gap_0p5()
                        .children(rows),
                )
                .child(self.pager(theme, page, filtered.len(), cx));
        }

        let reader = self.render_reader(theme, &library, cx);
        div()
            .id("kb-book")
            .flex_1()
            .min_h(px(0.))
            .flex()
            .flex_row()
            .child(toc)
            .child(reader)
    }

    fn status_filter_row(
        &self,
        theme: &Theme,
        all: usize,
        ready: usize,
        busy: usize,
        flag: usize,
        cx: &mut Context<Self>,
    ) -> Div {
        let current = self.state.status;
        let tabs = [
            (StatusFilter::All, format!("全部 {all}")),
            (StatusFilter::Ready, format!("就绪 {ready}")),
            (StatusFilter::Busy, format!("处理中 {busy}")),
            (StatusFilter::Flag, format!("失败 {flag}")),
        ];
        let chips = tabs.into_iter().map(|(filter, label)| {
            let selected = filter == current;
            let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.state.status = filter;
                this.state.file_page = 1;
                cx.notify();
            });
            div()
                .id(format!("kb-status-{}", filter.label()))
                .h(px(24.))
                .px_2()
                .flex()
                .items_center()
                .rounded_md()
                .text_size(px(11.))
                .cursor_pointer()
                .when(selected, |el| {
                    el.bg(theme.colors.active_bg)
                        .text_color(theme.colors.text_base)
                })
                .when(!selected, |el| {
                    el.text_color(theme.colors.text_secondary)
                        .hover(|style| style.bg(theme.colors.hover_bg))
                })
                .on_click(on_click)
                .child(label)
        });
        div().flex().flex_wrap().gap_1().children(chips)
    }

    fn chapter_row(
        &self,
        theme: &Theme,
        library_id: &str,
        file: &super::model::KnowledgeFile,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let selected = self.state.doc_path.as_deref() == Some(file.path.as_str());
        let library_id = library_id.to_string();
        let path = file.path.clone();
        let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.state.open_doc(&library_id, &path);
            this.preview = preview_transition(
                this.preview.clone(),
                PreviewEvent::FileOpened { path: path.clone() },
            );
            cx.notify();
        });
        let status = file_status(file);
        let folder = file_folder(file);
        let row = div()
            .id(format!("kb-file-{}", file.path))
            .flex()
            .flex_col()
            .gap_0p5()
            .px_2()
            .py_1p5()
            .rounded_md()
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.hover_bg))
            .when(selected, |el| el.bg(theme.colors.raised_bg))
            .on_click(on_click)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .truncate()
                            .text_size(px(13.))
                            .text_color(theme.colors.text_base)
                            .child(file_name(file).to_string()),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(if status == super::model::KnowledgeFileStatus::Failed {
                                theme.colors.accent
                            } else {
                                theme.colors.text_muted
                            })
                            .child(status.label()),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .truncate()
                            .text_size(px(11.))
                            .text_color(theme.colors.text_muted)
                            .child(if folder.is_empty() {
                                "根目录".to_string()
                            } else {
                                folder
                            }),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(theme.colors.text_weak)
                            .child(format!(
                                "{} · {}",
                                file_type(file).label(),
                                format_bytes(file.size as f64)
                            )),
                    ),
            );
        row
    }

    fn pager(&self, theme: &Theme, page: usize, total: usize, cx: &mut Context<Self>) -> Div {
        let from = if total == 0 { 0 } else { (page - 1) * 20 + 1 };
        let to = (page * 20).min(total);
        let page_count = total.div_ceil(20).max(1);
        let prev = page > 1;
        let next = page < page_count;

        let on_prev = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.state.file_page = this.state.file_page.saturating_sub(1).max(1);
            cx.notify();
        });
        let on_next = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.state.file_page += 1;
            cx.notify();
        });

        div()
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .px_4()
            .py_3()
            .border_t_1()
            .border_color(theme.colors.hairline)
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(format!("显示 {from}–{to} / {total}")),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .child(button(
                        theme,
                        "kb-prev-page",
                        "上一页",
                        false,
                        on_prev,
                    ))
                    .child(
                        div()
                            .text_size(px(11.))
                            .text_color(theme.colors.text_muted)
                            .child(format!("第 {page} 页")),
                    )
                    .child(button(
                        theme,
                        "kb-next-page",
                        "下一页",
                        false,
                        on_next,
                    ))
                    .when(!prev && !next, |el| el),
            )
    }

    fn render_reader(
        &self,
        theme: &Theme,
        library: &KnowledgeLibrary,
        cx: &mut Context<Self>,
    ) -> Div {
        let pane = div()
            .flex_1()
            .min_w(px(0.))
            .min_h(px(0.))
            .h_full()
            .flex()
            .flex_col();

        let Some(path) = self.state.doc_path.as_deref() else {
            return pane.child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(empty_state(
                        theme,
                        "尚未打开章节",
                        "从左侧目录选一章，或为这本书添加文档。",
                    )),
            );
        };

        let Some(file) = library.files.iter().find(|file| file.path == path) else {
            return pane.child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(empty_state(
                        theme,
                        "这份资料已不在知识库中",
                        "刷新知识库或从目录重新选择一份资料。",
                    )),
            );
        };

        let folder = file_folder(file);
        let kicker = if folder.is_empty() {
            library.name.clone()
        } else {
            format!("{} · {}", library.name, group_label(&folder))
        };
        let footer = format!(
            "{} · {} 个切片 · {} 条向量",
            file.path,
            file_chunks(file),
            file_vectors(file)
        );

        let header = div()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap_1()
            .px_6()
            .py_4()
            .border_b_1()
            .border_color(theme.colors.hairline)
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(kicker),
            )
            .child(
                div()
                    .text_size(px(20.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(file_name(file).to_string()),
            )
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(format!(
                        "{} · {} · 更新于 {}",
                        file_type(file).label(),
                        format_bytes(file.size as f64),
                        format_when(file.updated_at.or(file.opened_at), now_millis())
                    )),
            );

        let content = match &self.preview {
            PreviewState::Idle => empty_state(
                theme,
                "尚未打开章节",
                "从左侧目录选一章，或为这本书添加文档。",
            ),
            PreviewState::Loading { path: loading } if loading == path => {
                empty_state(theme, "正在加载文档…", "稍候即可阅读这份资料的正文。")
            }
            PreviewState::Ready { path: ready, text } if ready == path => {
                div()
                    .text_size(px(14.))
                    .line_height(px(22.))
                    .text_color(theme.colors.text_base)
                    .child(text.clone())
            }
            PreviewState::Failed { path: failed, message } if failed == path => {
                empty_state(theme, "无法读取这份文档", message)
            }
            _ => empty_state(
                theme,
                "尚未打开章节",
                "从左侧目录选一章，或为这本书添加文档。",
            ),
        };

        let open_btn = {
            let target = file.path.clone();
            let on_open = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.preview = preview_transition(
                    this.preview.clone(),
                    PreviewEvent::FileOpened {
                        path: target.clone(),
                    },
                );
                cx.notify();
            });
            button(theme, "kb-open-doc", "打开", true, on_open)
        };

        pane.child(header)
            .child(
                div()
                    .id("kb-reader-scroll")
                    .flex_1()
                    .min_h(px(0.))
                    .overflow_y_scroll()
                    .px_6()
                    .py_5()
                    .child(
                        div()
                            .max_w(theme.layout.conversation_max_width)
                            .flex()
                            .flex_col()
                            .gap_4()
                            .child(content)
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .child(open_btn)
                                    .child(
                                        div()
                                            .text_size(px(11.))
                                            .text_color(theme.colors.text_muted)
                                            .child(footer.clone()),
                                    ),
                            ),
                    ),
            )
    }

    fn render_search(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut body = div()
            .id("kb-search-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_4()
            .p_6();

        body = body.child(
            div()
                .text_size(px(20.))
                .font_weight(FontWeight::SEMIBOLD)
                .child("检索书架"),
        );

        match &self.search {
            SearchState::Idle => {
                let on_open = cx.listener(|this, _: &ClickEvent, _window, cx| {
                    this.submit_search("索引".to_string(), cx);
                });
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(empty_state(
                            theme,
                            "搜索你的知识",
                            "输入关键词，搜索所有已建立索引的知识库。结果来自服务端索引，无需先打开文档。",
                        ))
                        .child(
                            div()
                                .flex()
                                .gap_2()
                                .child(button(theme, "kb-search-demo", "搜索示例「索引」", true, on_open)),
                        ),
                );
            }
            SearchState::Searching { query, .. } => {
                body = body.child(empty_state(
                    theme,
                    "正在搜索…",
                    &format!("正在检索「{query}」，结果返回后自动显示。"),
                ));
            }
            SearchState::Failed { query, message, .. } => {
                body = body.child(empty_state(
                    theme,
                    "搜索失败",
                    &format!("「{query}」没有完成检索：{message}"),
                ));
            }
            SearchState::Ready { query, hits, elapsed, .. } => {
                body = body.child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(format!(
                            "{} 条结果 · {elapsed} 毫秒 · 关键词「{query}」",
                            visible_hits(&self.search).len()
                        )),
                );
                if hits.is_empty() {
                    body = body.child(empty_state(
                        theme,
                        &format!("没有找到「{query}」"),
                        "换一个更短的关键词，或勾选更多知识库。",
                    ));
                } else {
                    let cards: Vec<Div> = hits
                        .iter()
                        .map(|hit| {
                            div()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .p_4()
                                .rounded_lg()
                                .border_1()
                                .border_color(theme.colors.hairline)
                                .bg(theme.colors.raised_bg)
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap_2()
                                        .child(
                                            div()
                                                .text_size(px(14.))
                                                .font_weight(FontWeight::MEDIUM)
                                                .child(hit.title.clone()),
                                        )
                                        .child(div().flex_1())
                                        .child(
                                            div()
                                                .text_size(px(11.))
                                                .text_color(theme.colors.text_muted)
                                                .child(format!("相关度 {:.2}", hit.score)),
                                        ),
                                )
                                .child(
                                    div()
                                        .text_size(px(13.))
                                        .text_color(theme.colors.text_secondary)
                                        .child(hit.snippet.clone()),
                                )
                                .child(
                                    div()
                                        .text_size(px(11.))
                                        .text_color(theme.colors.text_muted)
                                        .child(format!("{} · {}", hit.library_name, hit.path)),
                                )
                        })
                        .collect();
                    body = body.child(div().flex().flex_col().gap_2().children(cards));
                }
            }
        }
        body
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let header = self.render_header(&theme, cx);
        let body = match self.state.view {
            WorkspaceView::Libraries => self.render_shelf(&theme, cx),
            WorkspaceView::Library => self.render_book(&theme, cx),
            WorkspaceView::Search => self.render_search(&theme, cx),
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(header)
            .child(body)
    }
}

/// 屏幕内的通用按钮：主操作使用主题强调文字前的反色底。
fn button(
    theme: &Theme,
    id: &'static str,
    label: &'static str,
    primary: bool,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(28.))
        .px_3()
        .flex()
        .items_center()
        .justify_center()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .text_size(px(12.))
        .cursor_pointer()
        .when(primary, |el| {
            el.bg(theme.colors.send_bg)
                .text_color(theme.colors.text_base)
                .hover(|style| style.bg(theme.colors.active_bg))
        })
        .when(!primary, |el| {
            el.bg(theme.colors.raised_bg)
                .text_color(theme.colors.text_base)
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(on_click)
        .child(label)
}

fn empty_state(theme: &Theme, title: &str, hint: &str) -> Div {
    div()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap_2()
        .py_10()
        .flex_grow_1()
        .child(
            div()
                .size(px(40.))
                .rounded_lg()
                .flex()
                .items_center()
                .justify_center()
                .bg(theme.colors.raised_bg)
                .text_size(px(16.))
                .text_color(theme.colors.text_muted)
                .child("◫"),
        )
        .child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .child(title.to_string()),
        )
        .child(
            div()
                .max_w(px(320.))
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(hint.to_string()),
        )
}

fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
