//! 新建会话的选择器组件：位置（项目/工作区/服务器）与模型、agent 选择。

use gpui::{AnyElement, ClickEvent, Context, Div, Stateful, div, prelude::*, px};

use ui::theme::Theme;
use ui::widgets::{list_row, popover, search_input};

use super::model::{
    PickerPane, get_filename, matches_project, model_matches_query, project_matches_query,
    project_server_label, workspace_entries, workspace_matches_query,
};
use super::screen::Screen;

/// 项目触发器：显示当前项目名，点击打开项目列表。
pub fn project_trigger(
    theme: &Theme,
    model: &super::model::NewSessionModel,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let open = model.picker == Some(PickerPane::Projects);
    let project = model.selected_project();
    let label = project
        .as_ref()
        .map(|item| item.display_name().to_string())
        .unwrap_or_else(|| "选择项目".to_string());
    let on_click = cx.listener(|this, _: &ClickEvent, _window, cx| {
        this.toggle_project_picker();
        cx.notify();
    });

    nav_trigger(theme, "new-session-project-trigger", "▣", &label, open, on_click)
}

/// 工作区触发器：仅 Git 项目显示，点击打开工作区列表。
pub fn workspace_trigger(
    theme: &Theme,
    model: &super::model::NewSessionModel,
    cx: &mut Context<Screen>,
) -> Option<Stateful<Div>> {
    if !model.git_visible() {
        return None;
    }
    let open = matches!(model.picker, Some(PickerPane::Worktrees { .. }));
    let value = model.workspace_value();
    let label = match value.as_str() {
        "main" => "本地".to_string(),
        "create" => "新建工作树".to_string(),
        directory => get_filename(directory).to_string(),
    };
    let on_click = cx.listener(|this, _: &ClickEvent, _window, cx| {
        this.toggle_workspace_picker();
        cx.notify();
    });
    Some(nav_trigger(
        theme,
        "new-session-workspace-trigger",
        "⑂",
        &label,
        open,
        on_click,
    ))
}

fn nav_trigger(
    theme: &Theme,
    id: &'static str,
    glyph: &'static str,
    label: &str,
    open: bool,
    on_click: impl Fn(&ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(30.))
        .px(px(10.))
        .flex()
        .items_center()
        .gap(px(6.))
        .rounded(px(999.))
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_secondary)
        .cursor_pointer()
        .when(open, |el| el.bg(theme.colors.active_bg))
        .when(!open, |el| {
            el.hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(on_click)
        .child(
            div()
                .text_color(theme.colors.text_muted)
                .child(glyph),
        )
        .child(label.to_string())
}

/// 位置选择卡片：项目列表、某个项目的工作区列表或服务器列表。
pub fn location_card(
    theme: &Theme,
    model: &super::model::NewSessionModel,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let pane = model.picker.clone().unwrap_or(PickerPane::Projects);
    let placeholder = match &pane {
        PickerPane::Projects => "搜索项目",
        PickerPane::Worktrees { .. } => "搜索工作区",
        PickerPane::Servers => "搜索服务器",
    };

    let mut rows: Vec<AnyElement> = Vec::new();
    match pane {
        PickerPane::Projects => {
            for project in model.ordered_projects() {
                if !project_matches_query(&project, &model.picker_query) {
                    continue;
                }
                let selected = matches_project(&project, model.current_project());
                let label = format!(
                    "{}{}",
                    project.display_name(),
                    project_server_label(&project)
                        .map(|server| format!(" · {server}"))
                        .unwrap_or_default()
                );
                let choice = project.clone();
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.choose_project(choice.clone(), cx);
                });
                rows.push(
                    list_row(theme, label, selected)
                        .id(format!("new-session-project-{}", project.worktree))
                        .on_click(on_click)
                        .into_any_element(),
                );
            }
            let on_add = cx.listener(|this, _: &ClickEvent, _window, cx| {
                this.request_add_project(cx);
            });
            rows.push(
                list_row(theme, "添加项目", false)
                    .id("new-session-add-project")
                    .on_click(on_add)
                    .into_any_element(),
            );
        }
        PickerPane::Worktrees { project_id } => {
            let project = model
                .projects
                .iter()
                .find(|item| item.id.as_deref() == project_id.as_deref())
                .or_else(|| model.current_project());
            if let Some(project) = project {
                let listed = model.listed_worktrees(project);
                let current = model.workspace_value();
                for entry in workspace_entries(project, &listed) {
                    if !workspace_matches_query(&entry.title, &entry.directory, &model.picker_query)
                    {
                        continue;
                    }
                    let selected = match (current.as_str(), entry.value.as_str()) {
                        ("main", "main") | ("create", "create") => true,
                        _ => current == entry.value,
                    };
                    let label = if entry.directory == entry.title {
                        entry.title.clone()
                    } else {
                        format!("{}   {}", entry.title, entry.directory)
                    };
                    let value = entry.value.clone();
                    let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                        this.choose_workspace(value.clone(), cx);
                    });
                    rows.push(
                        list_row(theme, label, selected)
                            .id(format!("new-session-workspace-{}", entry.id))
                            .on_click(on_click)
                            .into_any_element(),
                    );
                }
            }
        }
        PickerPane::Servers => {
            for server in model.location_servers() {
                if !server_matches_query(&server, &model.picker_query) {
                    continue;
                }
                let selected = model.server_key.as_deref() == Some(server.key.as_str());
                let label = server
                    .hint
                    .as_deref()
                    .map(|hint| format!("{} · {hint}", server.name))
                    .unwrap_or_else(|| server.name.clone());
                let key = server.key.clone();
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.choose_server(key.clone(), cx);
                });
                rows.push(
                    list_row(theme, label, selected)
                        .id(format!("new-session-server-{}", server.key))
                        .on_click(on_click)
                        .into_any_element(),
                );
            }
        }
    }

    popover(theme)
        .id("new-session-location-card")
        .w(px(320.))
        .child(search_input(theme, &model.picker_query, placeholder))
        .when(rows.is_empty(), |el| {
            el.child(
                div()
                    .px(px(8.))
                    .py(px(12.))
                    .text_size(px(13.))
                    .line_height(px(20.))
                    .text_color(theme.colors.text_muted)
                    .child("没有匹配的结果"),
            )
        })
        .children(rows)
}

fn server_matches_query(server: &super::model::PromptServer, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    query.is_empty() || server.name.to_lowercase().contains(&query)
}

/// 模型选择按钮与下拉项。
pub fn model_selector(
    theme: &Theme,
    model: &super::model::NewSessionModel,
    cx: &mut Context<Screen>,
) -> AnyElement {
    let label = model
        .effective_model()
        .map(|choice| choice.label())
        .unwrap_or_else(|| "选择模型".to_string());
    let open = model.model_picker_open;
    let on_toggle = cx.listener(|this, _: &ClickEvent, _window, cx| {
        this.toggle_model_picker();
        cx.notify();
    });
    let trigger = pill_trigger(
        theme,
        "new-session-model-trigger",
        &label,
        open,
        on_toggle,
    );

    let panel = open.then(|| {
        let selected_id = model
            .effective_model()
            .map(|choice| choice.id.clone())
            .unwrap_or_default();
        let rows: Vec<AnyElement> = model
            .models
            .iter()
            .filter(|choice| model_matches_query(choice, &model.picker_query))
            .map(|choice| {
                let selected = choice.id == selected_id && choice.available;
                let id = choice.id.clone();
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.choose_model(id.clone(), cx);
                });
                list_row(theme, choice.label(), selected)
                    .id(format!("new-session-model-{}", choice.id))
                    .when(!choice.available, |el| el.opacity(0.5))
                    .on_click(on_click)
                    .into_any_element()
            })
            .collect();
        div()
            .id("new-session-model-panel")
            .absolute()
            .top(px(36.))
            .left(px(0.))
            .child(
                popover(theme)
                    .w(px(240.))
                    .when(rows.is_empty(), |el| {
                        el.child(
                            div()
                                .px(px(8.))
                                .py(px(8.))
                                .text_size(px(13.))
                                .text_color(theme.colors.text_muted)
                                .child("没有可用模型"),
                        )
                    })
                    .children(rows),
            )
    });

    div()
        .relative()
        .flex_shrink_0()
        .child(trigger)
        .children(panel)
        .into_any_element()
}

/// Agent 选择按钮与下拉项。
pub fn agent_selector(
    theme: &Theme,
    model: &super::model::NewSessionModel,
    cx: &mut Context<Screen>,
) -> AnyElement {
    let label = model
        .effective_agent()
        .map(|choice| choice.name.clone())
        .unwrap_or_else(|| "选择 Agent".to_string());
    let open = model.agent_picker_open;
    let on_toggle = cx.listener(|this, _: &ClickEvent, _window, cx| {
        this.toggle_agent_picker();
        cx.notify();
    });
    let trigger = pill_trigger(
        theme,
        "new-session-agent-trigger",
        &label,
        open,
        on_toggle,
    );

    let panel = open.then(|| {
        let rows: Vec<AnyElement> = model
            .agents
            .iter()
            .map(|choice| {
                let selected = model
                    .effective_agent()
                    .is_some_and(|active| active.id == choice.id);
                let id = choice.id.clone();
                let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.choose_agent(id.clone(), cx);
                });
                list_row(theme, choice.name.clone(), selected)
                    .id(format!("new-session-agent-{}", choice.id))
                    .on_click(on_click)
                    .into_any_element()
            })
            .collect();
        div()
            .id("new-session-agent-panel")
            .absolute()
            .top(px(36.))
            .left(px(0.))
            .child(
                popover(theme)
                    .w(px(220.))
                    .when(rows.is_empty(), |el| {
                        el.child(
                            div()
                                .px(px(8.))
                                .py(px(8.))
                                .text_size(px(13.))
                                .text_color(theme.colors.text_muted)
                                .child("没有可用 Agent"),
                        )
                    })
                    .children(rows),
            )
    });

    div()
        .relative()
        .flex_shrink_0()
        .child(trigger)
        .children(panel)
        .into_any_element()
}

fn pill_trigger(
    theme: &Theme,
    id: &'static str,
    label: &str,
    open: bool,
    on_click: impl Fn(&ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(28.))
        .px(px(10.))
        .flex()
        .items_center()
        .gap(px(6.))
        .rounded(px(999.))
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_secondary)
        .cursor_pointer()
        .when(open, |el| el.bg(theme.colors.active_bg))
        .when(!open, |el| {
            el.hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(on_click)
        .child(label.to_string())
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child("▾"),
        )
}


