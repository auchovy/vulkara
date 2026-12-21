//! 新建会话首页屏幕实体。
//!
//! 只保留项目/模型选择、首条消息输入与提交；界面通过 [`ui::new_session`]
//! 的借用视图渲染，提交结果由驱动层通过 [`Screen::take_submission`] 取走。

use gpui::{
    App, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, Render, Subscription, Window,
};
use protocol::model::ModelRef;

use ui::new_session::{MenuRowView, MenuView, ScreenAction, ScreenView, TriggerView};
use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

const TITLE: &str = "Vulkara";
const SUBTITLE: &str = "在任意项目里开始一段对话，或直接描述你想构建的东西。";
const PROMPT_PLACEHOLDER: &str = "描述你想构建的东西…";

/// 可选择的工作目录。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectOption {
    pub name: String,
    pub directory: String,
}

/// 可选择的模型。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelOption {
    pub name: String,
    pub model: ModelRef,
    pub available: bool,
}

impl ModelOption {
    fn label(&self) -> String {
        if self.available {
            self.name.clone()
        } else {
            format!("{}（不可用）", self.name)
        }
    }
}

/// 校验通过、等待驱动层发送的首条消息请求。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartRequest {
    pub directory: String,
    pub model: ModelRef,
    pub prompt: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Menu {
    Project,
    Model,
}

/// 新建会话首页屏幕实体。
pub struct Screen {
    _navigation_sub: Subscription,
    focus_handle: FocusHandle,
    projects: Vec<ProjectOption>,
    models: Vec<ModelOption>,
    selected_project: Option<String>,
    selected_model: Option<ModelRef>,
    prompt: String,
    menu: Option<Menu>,
    submitting: bool,
    error: Option<String>,
    submission: Option<StartRequest>,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let navigation_sub = cx.observe(&navigation, |screen, navigation, cx| {
            if matches!(
                navigation.read(cx).route(),
                Route::Home | Route::NewSession { .. }
            ) {
                screen.reset();
            }
            cx.notify();
        });
        Self {
            _navigation_sub: navigation_sub,
            focus_handle: cx.focus_handle(),
            projects: Vec::new(),
            models: Vec::new(),
            selected_project: None,
            selected_model: None,
            prompt: String::new(),
            menu: None,
            submitting: false,
            error: None,
            submission: None,
        }
    }

    pub fn set_projects(&mut self, projects: Vec<ProjectOption>, cx: &mut Context<Self>) {
        self.projects = projects;
        let valid = self.selected_project.as_deref().is_some_and(|directory| {
            self.projects
                .iter()
                .any(|project| project.directory == directory)
        });
        if !valid {
            self.selected_project = self
                .projects
                .first()
                .map(|project| project.directory.clone());
        }
        cx.notify();
    }

    pub fn set_models(&mut self, models: Vec<ModelOption>, cx: &mut Context<Self>) {
        self.models = models;
        let valid = self.models.iter().any(|model| {
            model.available && self.selected_model.as_ref() == Some(&model.model)
        });
        if !valid {
            self.selected_model = self
                .models
                .iter()
                .find(|model| model.available)
                .map(|model| model.model.clone());
        }
        cx.notify();
    }

    /// 取走待发送的首条消息；驱动层创建会话后发送它。
    pub fn take_submission(&mut self) -> Option<StartRequest> {
        self.submission.take()
    }

    /// 驱动层启动失败时恢复可提交状态并显示提示。
    pub fn fail(&mut self, message: impl Into<String>, cx: &mut Context<Self>) {
        self.submitting = false;
        self.error = Some(message.into());
        cx.notify();
    }

    fn reset(&mut self) {
        self.menu = None;
        self.prompt.clear();
        self.submitting = false;
        self.error = None;
        self.submission = None;
    }

    fn selected_project(&self) -> Option<&ProjectOption> {
        let directory = self.selected_project.as_deref()?;
        self.projects
            .iter()
            .find(|project| project.directory == directory)
    }

    fn selected_model(&self) -> Option<&ModelOption> {
        self.models.iter().find(|model| {
            model.available && self.selected_model.as_ref() == Some(&model.model)
        })
    }

    fn on_key_down(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        if self.menu.is_some() {
            self.menu = None;
            cx.notify();
            if key == "escape" || matches!(key, "enter" | "return") {
                cx.stop_propagation();
                return;
            }
        }
        if self.submitting {
            return;
        }
        if matches!(key, "enter" | "return") {
            cx.stop_propagation();
            self.submit(cx);
            return;
        }
        if apply_key_edit(&mut self.prompt, event) {
            self.error = None;
            cx.stop_propagation();
            cx.notify();
        }
    }

    fn submit(&mut self, cx: &mut Context<Self>) {
        if self.submitting {
            return;
        }
        let Some(project) = self.selected_project().cloned() else {
            self.error = Some("请先选择项目".to_owned());
            cx.notify();
            return;
        };
        let Some(model) = self.selected_model().cloned() else {
            self.error = Some("请先选择模型".to_owned());
            cx.notify();
            return;
        };
        let prompt = self.prompt.trim();
        if prompt.is_empty() {
            self.error = Some("请输入你想发送的内容".to_owned());
            cx.notify();
            return;
        }
        self.submission = Some(StartRequest {
            directory: project.directory,
            model: model.model,
            prompt: prompt.to_owned(),
        });
        self.submitting = true;
        self.error = None;
        self.menu = None;
        cx.notify();
    }

    fn handle_action(&mut self, action: ScreenAction, cx: &mut Context<Self>) {
        if self.submitting {
            return;
        }
        match action {
            ScreenAction::ToggleProject => {
                self.menu = match self.menu {
                    Some(Menu::Project) => None,
                    _ => Some(Menu::Project),
                };
            }
            ScreenAction::ToggleModel => {
                self.menu = match self.menu {
                    Some(Menu::Model) => None,
                    _ => Some(Menu::Model),
                };
            }
            ScreenAction::ChooseProject(index) => {
                if let Some(project) = self.projects.get(index) {
                    self.selected_project = Some(project.directory.clone());
                    self.menu = None;
                    self.error = None;
                }
            }
            ScreenAction::ChooseModel(index) => {
                if let Some(model) = self.models.get(index).filter(|model| model.available) {
                    self.selected_model = Some(model.model.clone());
                    self.menu = None;
                    self.error = None;
                }
            }
            ScreenAction::Submit => {
                self.submit(cx);
                return;
            }
        }
        cx.notify();
    }
}

fn apply_key_edit(target: &mut String, event: &KeyDownEvent) -> bool {
    let modifiers = event.keystroke.modifiers;
    if modifiers.control || modifiers.platform {
        return false;
    }
    let key = event.keystroke.key.as_str();
    if key == "backspace" {
        return target.pop().is_some();
    }
    if key == "space" {
        target.push(' ');
        return true;
    }
    let Some(text) = event.keystroke.key_char.as_deref() else {
        return false;
    };
    if text.is_empty() || text.chars().any(char::is_control) {
        return false;
    }
    target.push_str(text);
    true
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let project_label = self
            .selected_project()
            .map(|project| project.name.clone())
            .unwrap_or_else(|| "选择项目".to_owned());
        let model_label = self
            .selected_model()
            .map(ModelOption::label)
            .unwrap_or_else(|| "选择模型".to_owned());
        let project_open = self.menu == Some(Menu::Project);
        let model_open = self.menu == Some(Menu::Model);

        let project_rows: Vec<MenuRowView<'_>> = self
            .projects
            .iter()
            .map(|project| MenuRowView {
                label: &project.name,
                selected: self.selected_project.as_deref() == Some(project.directory.as_str()),
                disabled: false,
            })
            .collect();
        let model_rows: Vec<MenuRowView<'_>> = self
            .models
            .iter()
            .map(|model| MenuRowView {
                label: &model.name,
                selected: self.selected_model.as_ref() == Some(&model.model),
                disabled: !model.available,
            })
            .collect();
        let project_menu = project_open.then(|| MenuView {
            rows: &project_rows,
            empty_label: "没有可选择的项目",
        });
        let model_menu = model_open.then(|| MenuView {
            rows: &model_rows,
            empty_label: "没有可用模型",
        });

        let view = ScreenView {
            title: TITLE,
            subtitle: SUBTITLE,
            project: TriggerView {
                label: &project_label,
                open: project_open,
            },
            project_menu,
            model: TriggerView {
                label: &model_label,
                open: model_open,
            },
            model_menu,
            prompt: &self.prompt,
            prompt_placeholder: PROMPT_PLACEHOLDER,
            focus: &self.focus_handle,
            submitting: self.submitting,
            error: self.error.as_deref(),
        };

        let weak = cx.weak_entity();
        let on_action = move |action: ScreenAction, _window: &mut Window, cx: &mut App| {
            let _ = weak.update(cx, |screen, cx| screen.handle_action(action, cx));
        };
        let on_key = cx.listener(|screen, event: &KeyDownEvent, _, cx| {
            screen.on_key_down(event, cx);
        });
        ui::new_session::render(&theme, &view, on_action, on_key)
    }
}
