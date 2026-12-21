//! 右侧侧面板（对应 `packages/app/src/shell` 的右侧文件树、上下文与检查分区）。
//!
//! 保留无参的 [`render`] 供静态演示调用；实际窗口使用 [`SidePanel`] 实体，
//! 持有分区的数据模型与展开、选中状态。

use gpui::{
    AnyElement, App, ClickEvent, Context, Div, Entity, Render, Window, div, prelude::*, px,
};

use ui::theme::Theme;
use ui::widgets;

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

/// 侧面板的顶部分区。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SidePanelSection {
    #[default]
    Files,
    Context,
    Checks,
}

impl SidePanelSection {
    pub const ALL: [Self; 3] = [Self::Files, Self::Context, Self::Checks];

    pub fn label(self) -> &'static str {
        match self {
            Self::Files => "文件",
            Self::Context => "上下文",
            Self::Checks => "检查",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Files => "files",
            Self::Context => "context",
            Self::Checks => "checks",
        }
    }
}

/// 文件树节点：目录或文件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileNode {
    Directory(DirectoryNode),
    File(FileEntry),
}

impl FileNode {
    pub fn directory(name: impl Into<String>, children: Vec<FileNode>) -> Self {
        Self::Directory(DirectoryNode {
            name: name.into(),
            expanded: true,
            children,
        })
    }

    pub fn file(name: impl Into<String>) -> Self {
        Self::File(FileEntry {
            name: name.into(),
            selected: false,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DirectoryNode {
    pub name: String,
    pub expanded: bool,
    pub children: Vec<FileNode>,
}

impl DirectoryNode {
    pub fn new(name: impl Into<String>, children: Vec<FileNode>) -> Self {
        Self {
            name: name.into(),
            expanded: true,
            children,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileEntry {
    pub name: String,
    pub selected: bool,
}

/// 文件树展平后的一行，供渲染与状态测试使用。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileDisplayRow {
    pub path: Vec<usize>,
    pub depth: usize,
    pub name: String,
    pub directory: bool,
    pub expanded: bool,
    pub selected: bool,
}

/// 上下文摘要。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ContextSummary {
    pub model: Option<String>,
    pub usage: Option<String>,
    pub notes: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckStatus {
    Passed,
    Failed,
    Pending,
}

impl CheckStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Passed => "通过",
            Self::Failed => "失败",
            Self::Pending => "待检查",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckItem {
    pub label: String,
    pub status: CheckStatus,
}

/// 侧面板数据模型；数据由驱动层注入。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SidePanelModel {
    pub section: SidePanelSection,
    pub files: Vec<FileNode>,
    pub context: Option<ContextSummary>,
    pub checks: Vec<CheckItem>,
}

impl SidePanelModel {
    pub fn set_section(&mut self, section: SidePanelSection) -> bool {
        if self.section == section {
            return false;
        }
        self.section = section;
        true
    }

    pub fn toggle_directory(&mut self, path: &[usize]) -> bool {
        let Some(FileNode::Directory(directory)) = node_at_mut(&mut self.files, path) else {
            return false;
        };
        directory.expanded = !directory.expanded;
        true
    }

    /// 仅允许选中文件节点；每次选中会清掉其他文件的选中态。
    pub fn select_file(&mut self, path: &[usize]) -> bool {
        if !matches!(node_at(&self.files, path), Some(FileNode::File(_))) {
            return false;
        }
        clear_selected(&mut self.files);
        let Some(FileNode::File(file)) = node_at_mut(&mut self.files, path) else {
            return false;
        };
        file.selected = true;
        true
    }
}

fn node_at<'a>(nodes: &'a [FileNode], path: &[usize]) -> Option<&'a FileNode> {
    let (first, rest) = path.split_first()?;
    let node = nodes.get(*first)?;
    if rest.is_empty() {
        return Some(node);
    }
    match node {
        FileNode::Directory(directory) => node_at(&directory.children, rest),
        FileNode::File(_) => None,
    }
}

fn node_at_mut<'a>(nodes: &'a mut [FileNode], path: &[usize]) -> Option<&'a mut FileNode> {
    let (first, rest) = path.split_first()?;
    let node = nodes.get_mut(*first)?;
    if rest.is_empty() {
        return Some(node);
    }
    match node {
        FileNode::Directory(directory) => node_at_mut(&mut directory.children, rest),
        FileNode::File(_) => None,
    }
}

fn clear_selected(nodes: &mut [FileNode]) {
    for node in nodes {
        match node {
            FileNode::File(file) => file.selected = false,
            FileNode::Directory(directory) => clear_selected(&mut directory.children),
        }
    }
}

/// 展平可见文件树：折叠目录的子节点不进入列表。
pub fn visible_file_rows(nodes: &[FileNode]) -> Vec<FileDisplayRow> {
    fn collect(
        nodes: &[FileNode],
        prefix: &mut Vec<usize>,
        depth: usize,
        out: &mut Vec<FileDisplayRow>,
    ) {
        for (index, node) in nodes.iter().enumerate() {
            prefix.push(index);
            match node {
                FileNode::Directory(directory) => {
                    out.push(FileDisplayRow {
                        path: prefix.clone(),
                        depth,
                        name: directory.name.clone(),
                        directory: true,
                        expanded: directory.expanded,
                        selected: false,
                    });
                    if directory.expanded {
                        collect(&directory.children, prefix, depth + 1, out);
                    }
                }
                FileNode::File(file) => out.push(FileDisplayRow {
                    path: prefix.clone(),
                    depth,
                    name: file.name.clone(),
                    directory: false,
                    expanded: false,
                    selected: file.selected,
                }),
            }
            prefix.pop();
        }
    }

    let mut rows = Vec::new();
    let mut prefix = Vec::new();
    collect(nodes, &mut prefix, 0, &mut rows);
    rows
}

/// 观察模型变化的侧面板实体。
pub struct SidePanel {
    model: SidePanelModel,
}

impl SidePanel {
    pub fn new() -> Self {
        Self {
            model: SidePanelModel::default(),
        }
    }

    pub fn with_model(model: SidePanelModel) -> Self {
        Self { model }
    }

    pub fn model(&self) -> &SidePanelModel {
        &self.model
    }

    pub fn set_model(&mut self, model: SidePanelModel, cx: &mut Context<Self>) {
        self.model = model;
        cx.notify();
    }

    fn section_handler(
        &self,
        cx: &mut Context<Self>,
        section: SidePanelSection,
    ) -> ClickHandler {
        Box::new(cx.listener(move |this, _: &ClickEvent, _window, cx| {
            if this.model.set_section(section) {
                cx.notify();
            }
        }))
    }

    fn row_handler(&self, cx: &mut Context<Self>, row: &FileDisplayRow) -> ClickHandler {
        let path = row.path.clone();
        if row.directory {
            Box::new(cx.listener(move |this, _: &ClickEvent, _window, cx| {
                if this.model.toggle_directory(&path) {
                    cx.notify();
                }
            }))
        } else {
            Box::new(cx.listener(move |this, _: &ClickEvent, _window, cx| {
                if this.model.select_file(&path) {
                    cx.notify();
                }
            }))
        }
    }
}

impl Default for SidePanel {
    fn default() -> Self {
        Self::new()
    }
}

impl Render for SidePanel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let tabs = SidePanelSection::ALL
            .into_iter()
            .map(|section| {
                let handler = self.section_handler(cx, section);
                section_tab(
                    &theme,
                    section,
                    self.model.section == section,
                    Some(handler),
                )
            })
            .collect::<Vec<_>>();

        let content = match self.model.section {
            SidePanelSection::Files => {
                let rows = visible_file_rows(&self.model.files);
                let view = if rows.is_empty() {
                    empty_hint(&theme, "还没有打开的文件。")
                } else {
                    div()
                        .flex()
                        .flex_col()
                        .gap_0p5()
                        .children(rows.iter().map(|row| {
                            let handler = self.row_handler(cx, row);
                            file_row(&theme, row, Some(handler))
                        }))
                };
                view.into_any_element()
            }
            SidePanelSection::Context => match &self.model.context {
                Some(summary) => context_summary(&theme, summary).into_any_element(),
                None => empty_hint(&theme, "当前会话还没有上下文摘要。").into_any_element(),
            },
            SidePanelSection::Checks => {
                if self.model.checks.is_empty() {
                    empty_hint(&theme, "还没有检查结果。").into_any_element()
                } else {
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .children(self.model.checks.iter().map(|item| {
                            check_row(&theme, item)
                        }))
                        .into_any_element()
                }
            }
        };

        panel_shell(&theme, tabs, content).into_any_element()
    }
}

/// 无交互的静态侧面板，保留原有调用签名。
pub fn render(theme: &Theme) -> AnyElement {
    render_with(theme, &SidePanelModel::default())
}

/// 用给定模型静态渲染侧面板；交互版本使用 [`SidePanel`] 实体。
pub fn render_with(theme: &Theme, model: &SidePanelModel) -> AnyElement {
    let tabs = SidePanelSection::ALL
        .into_iter()
        .map(|section| section_tab(theme, section, model.section == section, None))
        .collect::<Vec<_>>();
    let content = match model.section {
        SidePanelSection::Files => {
            let rows = visible_file_rows(&model.files);
            if rows.is_empty() {
                empty_hint(theme, "还没有打开的文件。").into_any_element()
            } else {
                div()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .children(rows.iter().map(|row| file_row(theme, row, None)))
                    .into_any_element()
            }
        }
        SidePanelSection::Context => match &model.context {
            Some(summary) => context_summary(theme, summary).into_any_element(),
            None => empty_hint(theme, "当前会话还没有上下文摘要。").into_any_element(),
        },
        SidePanelSection::Checks => {
            if model.checks.is_empty() {
                empty_hint(theme, "还没有检查结果。").into_any_element()
            } else {
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .children(model.checks.iter().map(|item| check_row(theme, item)))
                    .into_any_element()
            }
        }
    };
    panel_shell(theme, tabs, content).into_any_element()
}

fn panel_shell(theme: &Theme, tabs: Vec<AnyElement>, content: AnyElement) -> Div {
    div()
        .w(theme.layout.side_panel_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .bg(theme.colors.main_bg)
        .border_l_1()
        .border_color(theme.colors.hairline)
        .child(
            div()
                .flex()
                .items_center()
                .gap_1()
                .h(theme.layout.titlebar_height)
                .px_4()
                .border_b_1()
                .border_color(theme.colors.hairline)
                .children(tabs),
        )
        .child(
            div()
                .flex_1()
                .min_h(px(0.))
                .flex()
                .flex_col()
                .px_2()
                .py_2()
                .overflow_hidden()
                .child(content),
        )
}

fn section_tab(
    theme: &Theme,
    section: SidePanelSection,
    selected: bool,
    on_click: Option<ClickHandler>,
) -> AnyElement {
    let el = div()
        .id(format!("side-panel-tab-{}", section.key()))
        .when_some(on_click, |el, handler| el.on_click(handler))
        .child(widgets::tab_chip(theme, section.label(), selected));
    el.into_any_element()
}

fn file_row(
    theme: &Theme,
    row: &FileDisplayRow,
    on_click: Option<ClickHandler>,
) -> AnyElement {
    let icon = if row.directory {
        if row.expanded {
            "▾"
        } else {
            "▸"
        }
    } else {
        "·"
    };
    let el = div()
        .id(format!("side-panel-file-{:?}", row.path))
        .h(theme.layout.sidebar_row_height)
        .flex()
        .items_center()
        .gap_2()
        .pl(px(8.) + px(12. * row.depth as f32))
        .pr_2()
        .rounded(px(8.))
        .text_size(px(13.))
        .text_color(if row.selected {
            theme.colors.text_base
        } else {
            theme.colors.text_row
        })
        .when(row.selected, |el| el.bg(theme.colors.raised_bg))
        .when(on_click.is_some(), |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .child(
            div()
                .w(px(12.))
                .flex_shrink_0()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(icon),
        )
        .child(div().min_w(px(0.)).overflow_hidden().child(row.name.clone()));
    match on_click {
        Some(handler) => el.on_click(handler).into_any_element(),
        None => el.into_any_element(),
    }
}

fn context_summary(theme: &Theme, summary: &ContextSummary) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_2()
        .rounded(px(12.))
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.titlebar_bg)
        .p_3()
        .when_some(summary.model.as_ref(), |el, model| {
            el.child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_base)
                    .child(model.clone()),
            )
        })
        .when_some(summary.usage.as_ref(), |el, usage| {
            el.child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child(usage.clone()),
            )
        })
        .children(summary.notes.iter().map(|note| {
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(theme.colors.text_secondary)
                .child(note.clone())
        }))
}

fn check_row(theme: &Theme, item: &CheckItem) -> Div {
    let (dot, status_color) = match item.status {
        CheckStatus::Passed => (theme.colors.success, theme.colors.text_secondary),
        CheckStatus::Failed => (theme.colors.danger, theme.colors.danger),
        CheckStatus::Pending => (theme.colors.text_muted, theme.colors.text_muted),
    };
    div()
        .h(theme.layout.sidebar_row_height)
        .flex()
        .items_center()
        .gap_2()
        .px_2()
        .rounded(px(8.))
        .text_size(px(13.))
        .text_color(theme.colors.text_row)
        .child(div().size(px(6.)).rounded_full().bg(dot))
        .child(div().flex_1().min_w(px(0.)).child(item.label.clone()))
        .child(
            div()
                .text_size(px(11.))
                .text_color(status_color)
                .child(item.status.label()),
        )
}

fn empty_hint(theme: &Theme, text: &'static str) -> Div {
    div()
        .px_2()
        .py_3()
        .text_size(px(12.))
        .line_height(px(18.))
        .text_color(theme.colors.text_muted)
        .child(text)
}

/// 侧面板实体的别名，便于驱动层直接持有它。
pub type SidePanelEntity = Entity<SidePanel>;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_tree() -> Vec<FileNode> {
        vec![
            FileNode::directory(
                "src",
                vec![
                    FileNode::file("main.rs"),
                    FileNode::directory("shell", vec![FileNode::file("layout.rs")]),
                ],
            ),
            FileNode::file("Cargo.toml"),
        ]
    }

    #[test]
    fn visible_rows_skip_collapsed_children_and_track_paths() {
        let files = sample_tree();
        let rows = visible_file_rows(&files);
        let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
        assert_eq!(names, ["src", "main.rs", "shell", "layout.rs", "Cargo.toml"]);
        assert_eq!(rows[0].path, vec![0]);
        assert_eq!(rows[1].path, vec![0, 0]);
        assert_eq!(rows[2].path, vec![0, 1]);
        assert_eq!(rows[3].path, vec![0, 1, 0]);
        assert_eq!(rows[4].path, vec![1]);
        assert_eq!(rows[3].depth, 2);
        assert!(rows[0].directory);
        assert!(!rows[1].directory);
        assert!(rows[0].expanded);

        let mut model = SidePanelModel {
            files,
            ..Default::default()
        };
        assert!(model.toggle_directory(&[0, 1]));
        let names: Vec<String> = visible_file_rows(&model.files)
            .into_iter()
            .map(|row| row.name)
            .collect();
        assert_eq!(names, ["src", "main.rs", "shell", "Cargo.toml"]);

        assert!(!model.toggle_directory(&[1]), "文件节点不能当目录展开");
        assert!(model.toggle_directory(&[0]));
        let names: Vec<String> = visible_file_rows(&model.files)
            .into_iter()
            .map(|row| row.name)
            .collect();
        assert_eq!(names, ["src", "Cargo.toml"]);

        model.files.clear();
        assert!(!model.toggle_directory(&[0]));
    }

    #[test]
    fn selecting_a_file_clears_previous_selection() {
        let mut model = SidePanelModel {
            files: sample_tree(),
            ..Default::default()
        };
        assert!(model.select_file(&[0, 0]));
        let rows = visible_file_rows(&model.files);
        let selected: Vec<&str> = rows
            .iter()
            .filter(|row| row.selected)
            .map(|row| row.name.as_str())
            .collect();
        assert_eq!(selected, ["main.rs"]);

        assert!(model.select_file(&[1]));
        let rows = visible_file_rows(&model.files);
        let selected: Vec<&str> = rows
            .iter()
            .filter(|row| row.selected)
            .map(|row| row.name.as_str())
            .collect();
        assert_eq!(selected, ["Cargo.toml"]);

        assert!(!model.select_file(&[0]), "目录不能当文件选中");
        assert!(!model.select_file(&[9]), "路径不存在返回 false");
        assert!(!model.select_file(&[]), "空路径不选中任何文件");
    }

    #[test]
    fn section_switch_only_changes_when_different() {
        let mut model = SidePanelModel::default();
        assert_eq!(model.section, SidePanelSection::Files);
        assert!(model.set_section(SidePanelSection::Context));
        assert!(!model.set_section(SidePanelSection::Context));
        assert_eq!(model.section, SidePanelSection::Context);
        assert_eq!(
            SidePanelSection::ALL.map(SidePanelSection::label),
            ["文件", "上下文", "检查"]
        );
        assert_eq!(CheckStatus::Passed.label(), "通过");
        assert_eq!(CheckStatus::Failed.label(), "失败");
        assert_eq!(CheckStatus::Pending.label(), "待检查");
    }
}
