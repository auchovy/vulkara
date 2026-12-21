//! 定时任务屏幕：左侧列表与筛选，右侧任务详情或新建任务表单。
//! 对应 Electron `packages/app/src/scheduled/{route,new-dialog}.tsx`。

use std::collections::BTreeMap;

use gpui::{
    App, ClickEvent, Context, Div, Entity, FontWeight, Render, Stateful, Subscription, Window, div,
    prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::Navigation;

use super::describe::{ScheduleOutcome, ScheduleStatus, format_time};
use super::machine::{TaskEvent, TaskState, tasks_of, transition};
use super::model::{
    NewTaskEvent, NewTaskForm, NewTaskInput, NewTaskStep, PermissionScope, ProjectOption,
    RunLogs, ScheduleInfo, ScheduleTone, ScheduledFilter, default_folder_name, output_preview,
    prompt_of, tone_of, visible,
};
use super::recurrence::FrequencyKind;

/// 定时任务屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    _navigation_sub: Subscription,
    pub state: TaskState,
    pub filter: ScheduledFilter,
    pub query: String,
    pub selected: Option<String>,
    pub expanded: Option<String>,
    pub logs: RunLogs,
    pub projects: Vec<ProjectOption>,
    /// sessionID → 会话所在目录，用于把任务关联到项目名。
    pub session_directories: BTreeMap<String, String>,
    pub new_task: Option<NewTaskForm>,
    /// 等待驱动层处理的创建请求；处理完成后调用 [`Screen::finish_create`]。
    pub pending_create: Option<NewTaskInput>,
    pub busy: Option<String>,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            _navigation_sub: subscription,
            state: TaskState::Loading,
            filter: ScheduledFilter::All,
            query: String::new(),
            selected: None,
            expanded: None,
            logs: RunLogs::Idle,
            projects: Vec::new(),
            session_directories: BTreeMap::new(),
            new_task: None,
            pending_create: None,
            busy: None,
        }
    }

    /// 把列表事件交给状态机，并在可见集合变化后修正选中项。
    pub fn dispatch(&mut self, event: TaskEvent, cx: &mut Context<Self>) {
        let current = std::mem::replace(&mut self.state, TaskState::Loading);
        self.state = transition(current, event);
        self.sync_selection();
        cx.notify();
    }

    pub fn set_tasks(&mut self, tasks: Vec<ScheduleInfo>, cx: &mut Context<Self>) {
        self.dispatch(TaskEvent::LoadSucceeded(tasks), cx);
    }

    pub fn set_projects(&mut self, projects: Vec<ProjectOption>) {
        self.projects = projects;
    }

    pub fn set_session_directories(&mut self, directories: BTreeMap<String, String>) {
        self.session_directories = directories;
    }

    pub fn set_logs(&mut self, logs: RunLogs, cx: &mut Context<Self>) {
        self.logs = logs;
        cx.notify();
    }

    pub fn set_busy(&mut self, busy: Option<String>, cx: &mut Context<Self>) {
        self.busy = busy;
        cx.notify();
    }

    /// 驱动层拿到创建结果后调用：成功时替换列表并关闭对话框，失败时保留表单供修改重试。
    pub fn finish_create(&mut self, saved: Option<ScheduleInfo>, cx: &mut Context<Self>) {
        self.pending_create = None;
        if let Some(form) = self.new_task.as_mut() {
            form.apply(NewTaskEvent::SubmitDone);
        }
        if let Some(task) = saved {
            self.new_task = None;
            self.filter = ScheduledFilter::All;
            self.query.clear();
            self.selected = Some(task.id.clone());
            self.expanded = Some(task.id.clone());
            self.dispatch(TaskEvent::TaskUpserted(task), cx);
            return;
        }
        cx.notify();
    }

    pub fn open_new_task(&mut self, cx: &mut Context<Self>) {
        let directory = self
            .projects
            .first()
            .map(|project| project.directory.clone())
            .unwrap_or_default();
        self.new_task = Some(NewTaskForm::new(&directory));
        cx.notify();
    }

    pub fn close_new_task(&mut self, cx: &mut Context<Self>) {
        self.new_task = None;
        self.pending_create = None;
        cx.notify();
    }

    pub fn form_mut(&mut self) -> Option<&mut NewTaskForm> {
        self.new_task.as_mut()
    }

    fn submit_new_task(&mut self, cx: &mut Context<Self>) {
        let Some(form) = self.new_task.as_mut() else {
            return;
        };
        if !form.valid() || form.submitting {
            return;
        }
        form.apply(NewTaskEvent::SubmitStart);
        self.pending_create = form.input();
        cx.notify();
    }

    fn sync_selection(&mut self) {
        let rows = visible(tasks_of(&self.state), self.filter, &self.query);
        let still_visible = self
            .selected
            .as_deref()
            .is_some_and(|id| rows.iter().any(|task| task.id == id));
        if !still_visible {
            self.selected = rows.first().map(|task| task.id.clone());
        }
        let expanded_visible = self
            .expanded
            .as_deref()
            .is_some_and(|id| rows.iter().any(|task| task.id == id));
        if !expanded_visible {
            self.expanded = self.selected.clone();
        }
    }

    fn select(&mut self, id: &str) {
        let id = id.to_string();
        if self.expanded.as_deref() == Some(id.as_str()) {
            self.expanded = None;
        } else {
            self.expanded = Some(id.clone());
        }
        self.selected = Some(id);
    }

    fn set_status(&mut self, task: &ScheduleInfo, cx: &mut Context<Self>) {
        // 占位：真实接线时在此调用 schedule.pause / schedule.resume，再派发 task.upserted。
        let mut updated = task.clone();
        updated.status = if task.status == ScheduleStatus::Paused {
            ScheduleStatus::Active
        } else {
            ScheduleStatus::Paused
        };
        self.dispatch(TaskEvent::TaskUpserted(updated), cx);
    }

    fn remove(&mut self, task: &ScheduleInfo, cx: &mut Context<Self>) {
        // 占位：真实接线时在此调用 schedule.delete 与 session.remove。
        if self.selected.as_deref() == Some(task.id.as_str()) {
            self.selected = None;
        }
        if self.expanded.as_deref() == Some(task.id.as_str()) {
            self.expanded = None;
        }
        self.dispatch(TaskEvent::TaskRemoved(task.id.clone()), cx);
    }

    fn project_of(&self, task: &ScheduleInfo) -> Option<String> {
        let directory = task
            .session_id
            .as_ref()
            .and_then(|id| self.session_directories.get(id))?;
        if let Some(option) = self
            .projects
            .iter()
            .find(|project| project.directory == *directory)
        {
            return Some(option.name.clone());
        }
        Some(default_folder_name(directory))
    }

    fn render_list(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let tasks = tasks_of(&self.state);
        let rows = visible(tasks, self.filter, &self.query);

        let mut list = div()
            .w(px(380.))
            .flex_shrink_0()
            .h_full()
            .min_h(px(0.))
            .flex()
            .flex_col()
            .border_r_1()
            .border_color(theme.colors.hairline);

        list = list.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap_2()
                .p_4()
                .border_b_1()
                .border_color(theme.colors.hairline)
                .child(self.filter_row(theme, cx))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .h(px(30.))
                        .px_3()
                        .rounded_md()
                        .bg(theme.colors.raised_bg)
                        .border_1()
                        .border_color(theme.colors.hairline)
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(if self.query.is_empty() {
                            "搜索定时任务".to_string()
                        } else {
                            format!("搜索：{}", self.query)
                        }),
                ),
        );

        if self.state.is_loading() && tasks.is_empty() {
            list = list.child(
                div()
                    .p_6()
                    .child(empty_state(theme, "正在加载定时任务…", "连接服务端后显示全部任务。")),
            );
            return list;
        }

        if tasks.is_empty() {
            list = list.child(
                div()
                    .p_6()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(empty_state(
                        theme,
                        "还没有定时任务",
                        "新建任务，指定它做什么、什么时候跑、在哪个项目里跑。",
                    ))
                    .child(self.new_task_button(theme, cx)),
            );
            return list;
        }

        if rows.is_empty() {
            list = list.child(
                div()
                    .p_6()
                    .child(empty_state(
                        theme,
                        "没有符合当前筛选的任务",
                        "换个筛选或搜索词，查看其他任务。",
                    )),
            );
            return list;
        }

        let cards: Vec<Stateful<Div>> = rows
            .iter()
            .map(|task| self.task_row(theme, task, cx))
            .collect();
        list.child(
            div()
                .id("scheduled-list-scroll")
                .flex_1()
                .min_h(px(0.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap_1()
                .p_3()
                .children(cards),
        )
    }

    fn filter_row(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let tasks = tasks_of(&self.state);
        let current = self.filter;
        let chips = super::model::SCHEDULED_FILTERS.into_iter().map(|filter| {
            let selected = filter == current;
            let count = tasks.iter().filter(|task| super::model::matches(task, filter)).count();
            let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.filter = filter;
                this.sync_selection();
                cx.notify();
            });
            div()
                .id(format!("scheduled-filter-{}", filter.label()))
                .h(px(24.))
                .px_2()
                .flex()
                .items_center()
                .gap_1()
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
                .child(filter.label())
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(theme.colors.text_muted)
                        .child(format!("{count}")),
                )
        });
        div().flex().items_center().gap_1().children(chips)
    }

    fn new_task_button(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let on_new = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.open_new_task(cx);
        });
        button(theme, "scheduled-new-empty", "新建定时任务", true, on_new)
    }

    fn task_row(&self, theme: &Theme, task: &ScheduleInfo, cx: &mut Context<Self>) -> Stateful<Div> {
        let selected = self.selected.as_deref() == Some(task.id.as_str());
        let expanded = self.expanded.as_deref() == Some(task.id.as_str());
        let id = task.id.clone();
        let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.select(&id);
            cx.notify();
        });
        let tone = match tone_of(task) {
            Some(ScheduleTone::Critical) => Some(theme.colors.accent),
            Some(ScheduleTone::Success) => Some(theme.colors.success),
            None => None,
        };
        let mut meta = div()
            .flex()
            .items_center()
            .gap_2()
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(task.when.describe()),
            )
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(
                        tone.unwrap_or(theme.colors.text_secondary),
                    )
                    .child(task.status.label()),
            );
        if task.last_outcome == Some(ScheduleOutcome::Failed) {
            meta = meta.child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.accent)
                    .child("失败"),
            );
        }
        if let Some(due) = task.next_due_at {
            meta = meta.child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(format_time(Some(due))),
            );
        }

        div()
            .id(format!("scheduled-task-{}", task.id))
            .flex()
            .flex_col()
            .gap_1()
            .p_3()
            .rounded_lg()
            .border_1()
            .border_color(if selected || expanded {
                theme.colors.accent
            } else {
                theme.colors.hairline
            })
            .when(selected || expanded, |el| el.bg(theme.colors.active_bg))
            .when(!(selected || expanded), |el| el.bg(theme.colors.raised_bg))
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.hover_bg))
            .on_click(on_click)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .size(px(26.))
                            .flex_shrink_0()
                            .rounded_md()
                            .flex()
                            .items_center()
                            .justify_center()
                            .bg(theme.colors.hover_bg)
                            .text_size(px(12.))
                            .text_color(tone.unwrap_or(theme.colors.text_secondary))
                            .child("↻"),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .truncate()
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(task.display_name()),
                    ),
            )
            .child(meta)
    }

    fn render_detail(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let pane = div()
            .flex_1()
            .min_w(px(0.))
            .min_h(px(0.))
            .h_full()
            .flex()
            .flex_col();

        let rows = visible(tasks_of(&self.state), self.filter, &self.query);
        let task = self
            .selected
            .as_deref()
            .and_then(|id| rows.iter().find(|task| task.id == id));
        let Some(task) = task else {
            return pane.child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(empty_state(
                        theme,
                        "选择一个定时任务",
                        "选择任务以查看它的计划和最近结果。",
                    )),
            );
        };

        let mut body = div()
            .id("scheduled-detail-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .p_6()
            .flex()
            .flex_col()
            .gap_5();

        body = body.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .text_size(px(18.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(task.display_name()),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(format!(
                            "{} · {} · 时区 {}",
                            task.when.describe(),
                            task.status.label(),
                            task.tz
                        )),
                ),
        );

        body = body.child(
            div()
                .flex()
                .flex_wrap()
                .gap_2()
                .children(vec![
                    stat(theme, "下次运行", format_time(task.next_due_at)),
                    stat(
                        theme,
                        "工作目录",
                        self.project_of(task).unwrap_or_else(|| "—".to_string()),
                    ),
                    stat(theme, "运行次数", task.run_count.to_string()),
                    stat(
                        theme,
                        "最近结果",
                        task.last_outcome
                            .map(ScheduleOutcome::label)
                            .unwrap_or("—")
                            .to_string(),
                    ),
                ]),
        );

        body = body.child(section(
            theme,
            "最近记录",
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .size(px(8.))
                        .rounded_full()
                        .bg(match tone_of(task) {
                            Some(ScheduleTone::Critical) => theme.colors.accent,
                            Some(ScheduleTone::Success) => theme.colors.success,
                            None => theme.colors.text_muted,
                        }),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(format_time(task.last_fired_at)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .truncate()
                        .text_size(px(13.))
                        .text_color(theme.colors.text_base)
                        .child(match output_preview(task) {
                            Some(line) => line.to_string(),
                            None => match task.last_fired_at {
                                Some(_) => task
                                    .last_outcome
                                    .map(ScheduleOutcome::label)
                                    .unwrap_or("—")
                                    .to_string(),
                                None => "还没有运行记录。".to_string(),
                            },
                        }),
                ),
        ));

        body = body.child(section(
            theme,
            "提示词",
            div()
                .p_3()
                .rounded_md()
                .bg(theme.colors.raised_bg)
                .border_1()
                .border_color(theme.colors.hairline)
                .text_size(px(13.))
                .line_height(px(22.))
                .text_color(theme.colors.text_base)
                .child(prompt_of(task).to_string()),
        ));

        body = body.child(section(theme, "执行日志", self.logs_view(theme)));

        if let Some(output) = task.last_output.as_deref().filter(|text| !text.trim().is_empty()) {
            body = body.child(section(
                theme,
                "最近输出",
                div()
                    .p_3()
                    .rounded_md()
                    .bg(theme.colors.raised_bg)
                    .border_1()
                    .border_color(theme.colors.hairline)
                    .text_size(px(12.))
                    .line_height(px(20.))
                    .text_color(theme.colors.text_secondary)
                    .child(output.to_string()),
            ));
        }

        let mut actions = div().flex().items_center().gap_2();
        if task.status != ScheduleStatus::Done {
            let target = task.clone();
            let label = if task.status == ScheduleStatus::Paused {
                "恢复"
            } else {
                "暂停"
            };
            let id = if task.status == ScheduleStatus::Paused {
                "scheduled-resume"
            } else {
                "scheduled-pause"
            };
            let on_status = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.set_status(&target, cx);
            });
            actions = actions.child(button(theme, id, label, false, on_status));
        }
        let target = task.clone();
        let on_delete = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.remove(&target, cx);
        });
        actions = actions.child(button(theme, "scheduled-delete", "删除", false, on_delete));
        body = body.child(actions);

        pane.child(body)
    }

    fn logs_view(&self, theme: &Theme) -> Div {
        match &self.logs {
            RunLogs::Idle => div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child("还没有执行记录。"),
            RunLogs::Loading => div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child("正在加载执行日志…"),
            RunLogs::Failed => div()
                .text_size(px(12.))
                .text_color(theme.colors.accent)
                .child("无法加载执行日志。"),
            RunLogs::Ready(entries) if entries.is_empty() => div()
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child("还没有执行记录。"),
            RunLogs::Ready(entries) => {
                let rows = entries.iter().map(|entry| {
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .p_3()
                        .rounded_md()
                        .bg(theme.colors.raised_bg)
                        .border_1()
                        .border_color(theme.colors.hairline)
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child(format_time(Some(entry.at))),
                        )
                        .child(
                            div()
                                .text_size(px(12.))
                                .line_height(px(20.))
                                .text_color(theme.colors.text_base)
                                .child(entry.text.clone()),
                        )
                });
                div().flex().flex_col().gap_2().children(rows)
            }
        }
    }

    fn render_new_task(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let Some(form) = self.new_task.as_ref() else {
            return div();
        };
        let mut body = div()
            .id("scheduled-new-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .p_6()
            .flex()
            .flex_col()
            .gap_4();

        body = body.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .text_size(px(18.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("新建定时任务"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child("设置任务做什么、什么时候跑、在哪个项目里跑。"),
                ),
        );

        body = body.child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(step_chip(
                    theme,
                    1,
                    "任务",
                    form.step == NewTaskStep::Task,
                ))
                .child(step_chip(
                    theme,
                    2,
                    "项目与权限",
                    form.step == NewTaskStep::Place,
                )),
        );

        match form.step {
            NewTaskStep::Task => {
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(field_label(theme, "名称"))
                        .child(input_box(
                            theme,
                            if form.name.is_empty() {
                                "未命名定时任务".to_string()
                            } else {
                                form.name.clone()
                            },
                        ))
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child("显示在任务列表中，默认取提示词第一行。"),
                        ),
                );
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(field_label(theme, "你想让我定期做什么？"))
                        .child(
                            div()
                                .p_3()
                                .min_h(px(88.))
                                .rounded_md()
                                .bg(theme.colors.raised_bg)
                                .border_1()
                                .border_color(theme.colors.hairline)
                                .text_size(px(13.))
                                .line_height(px(22.))
                                .text_color(if form.prompt.is_empty() {
                                    theme.colors.text_muted
                                } else {
                                    theme.colors.text_base
                                })
                                .child(if form.prompt.is_empty() {
                                    "总结昨天的提交和待办事项。".to_string()
                                } else {
                                    form.prompt.clone()
                                }),
                        ),
                );
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(field_label(theme, "执行计划"))
                        .child(self.frequency_row(theme, form, cx)),
                );
                if let super::recurrence::Recurrence::Cron { cron } = &form.recurrence {
                    let valid = form.valid_cron();
                    body = body.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(field_label(theme, "Cron 表达式"))
                            .child(input_box(theme, cron.clone()))
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(if valid {
                                        theme.colors.text_muted
                                    } else {
                                        theme.colors.accent
                                    })
                                    .child(if valid {
                                        "五个字段：分、时、日、月、星期。"
                                    } else {
                                        "请输入有效的五字段 Cron 表达式，例如 0 9 * * 1-5。"
                                    }),
                            ),
                    );
                }
                body = body.child(
                    div()
                        .text_size(px(11.))
                        .text_color(theme.colors.text_muted)
                        .child("选择重复频率，具体时间在保存时从提示词中解析。"),
                );
            }
            NewTaskStep::Place => {
                let mut project_section = div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(field_label(theme, "项目"))
                    .child(input_box(theme, form.directory.clone()));
                for (index, project) in self.projects.iter().enumerate() {
                    let directory = project.directory.clone();
                    let on_pick = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                        if let Some(form) = this.new_task.as_mut() {
                            form.apply(NewTaskEvent::SetDirectory(directory.clone()));
                        }
                        cx.notify();
                    });
                    let active = form.directory == project.directory;
                    project_section = project_section.child(
                        div()
                            .id(format!("scheduled-project-{index}"))
                            .flex()
                            .items_center()
                            .gap_2()
                            .p_2()
                            .rounded_md()
                            .border_1()
                            .border_color(if active {
                                theme.colors.accent
                            } else {
                                theme.colors.hairline
                            })
                            .when(active, |el| el.bg(theme.colors.active_bg))
                            .cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_pick)
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(theme.colors.text_base)
                                    .child(project.name.clone()),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w(px(0.))
                                    .truncate()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(project.directory.clone()),
                            )
                            .when(active, |el| {
                                el.child(
                                    div()
                                        .text_size(px(12.))
                                        .text_color(theme.colors.success)
                                        .child("✓"),
                                )
                            }),
                    );
                }
                body = body.child(project_section).child(
                    div()
                        .text_size(px(11.))
                        .text_color(theme.colors.text_muted)
                        .child("任务将在此项目的工作目录中运行。"),
                );

                let current_scope = form.permission;
                let mut permission_section =
                    div().flex().flex_col().gap_2().child(field_label(theme, "权限范围"));
                for scope in [PermissionScope::Default, PermissionScope::ReadOnly] {
                    let active = scope == current_scope;
                    let on_pick = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                        if let Some(form) = this.new_task.as_mut() {
                            form.apply(NewTaskEvent::SetPermission(scope));
                        }
                        cx.notify();
                    });
                    permission_section = permission_section.child(
                        div()
                            .id(format!("scheduled-permission-{}", scope.label()))
                            .flex()
                            .flex_col()
                            .gap_0p5()
                            .p_3()
                            .rounded_md()
                            .border_1()
                            .border_color(if active {
                                theme.colors.accent
                            } else {
                                theme.colors.hairline
                            })
                            .when(active, |el| el.bg(theme.colors.active_bg))
                            .cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_pick)
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(theme.colors.text_base)
                                    .child(scope.label()),
                            )
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(scope.description()),
                            ),
                    );
                }
                body = body.child(permission_section);
            }
        }

        let mut footer = div()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap_2()
            .px_6()
            .py_4()
            .border_t_1()
            .border_color(theme.colors.hairline);
        footer = footer.child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(if form.submitting {
                    "正在根据提示词确定执行时间…"
                } else {
                    "新任务会先暂停，确认无误后在「定时任务」里启用。"
                }),
        );

        let cancel = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.close_new_task(cx);
        });
        let mut buttons = div().flex().items_center().gap_2().child(button(
            theme,
            "scheduled-new-cancel",
            "取消",
            false,
            cancel,
        ));
        match form.step {
            NewTaskStep::Task => {
                let can_next = form.valid_task();
                let on_next = cx.listener(|this, _: &ClickEvent, _window, cx| {
                    if let Some(form) = this.new_task.as_mut() {
                        form.apply(NewTaskEvent::Next);
                    }
                    cx.notify();
                });
                buttons = buttons.child(button(
                    theme,
                    "scheduled-new-next",
                    "下一步",
                    can_next,
                    on_next,
                ));
            }
            NewTaskStep::Place => {
                let on_back = cx.listener(|this, _: &ClickEvent, _window, cx| {
                    if let Some(form) = this.new_task.as_mut() {
                        form.apply(NewTaskEvent::Back);
                    }
                    cx.notify();
                });
                let can_submit = form.valid() && !form.submitting;
                let on_submit = cx.listener(|this, _: &ClickEvent, _window, cx| {
                    this.submit_new_task(cx);
                });
                buttons = buttons
                    .child(button(theme, "scheduled-new-back", "上一步", false, on_back))
                    .child(button(
                        theme,
                        "scheduled-new-submit",
                        "创建",
                        can_submit,
                        on_submit,
                    ));
            }
        }
        footer = footer.child(buttons);

        div()
            .flex_1()
            .min_w(px(0.))
            .min_h(px(0.))
            .h_full()
            .flex()
            .flex_col()
            .child(body)
            .child(footer)
    }

    fn frequency_row(&self, theme: &Theme, form: &NewTaskForm, cx: &mut Context<Self>) -> Div {
        let current = form.recurrence.kind();
        let chips = [
            FrequencyKind::Hourly,
            FrequencyKind::Daily,
            FrequencyKind::Weekly,
            FrequencyKind::Monthly,
            FrequencyKind::Cron,
        ]
        .into_iter()
        .map(|kind| {
            let selected = kind == current;
            let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                if let Some(form) = this.new_task.as_mut() {
                    form.apply(NewTaskEvent::ChooseKind(kind));
                }
                cx.notify();
            });
            div()
                .id(format!("scheduled-frequency-{}", kind.label()))
                .h(px(28.))
                .px_3()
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
                .child(kind.label())
        });
        div()
            .flex()
            .flex_wrap()
            .gap_1()
            .p_1()
            .rounded_md()
            .bg(theme.colors.raised_bg)
            .border_1()
            .border_color(theme.colors.hairline)
            .children(chips)
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());

        let new_task = cx.listener(|this, _: &ClickEvent, _window, cx| {
            this.open_new_task(cx);
        });
        let retry = cx.listener(|this, _: &ClickEvent, _window, cx| {
            // 驱动层观察 state 回到加载态后重新拉取列表。
            this.dispatch(TaskEvent::LoadStarted, cx);
        });

        let mut header = div()
            .flex_shrink_0()
            .h(theme.layout.titlebar_height)
            .px_5()
            .flex()
            .items_center()
            .gap_3()
            .border_b_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.titlebar_bg)
            .child(
                div()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("定时任务"),
            );

        if let Some(error) = self.state.error_message() {
            header = header.child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .truncate()
                    .text_size(px(12.))
                    .text_color(theme.colors.accent)
                    .child(format!("无法加载定时任务 · {error}")),
            );
            header = header.child(button(&theme, "scheduled-retry", "重试", false, retry));
        } else {
            header = header.child(div().flex_1());
        }

        if self.new_task.is_none() {
            header = header.child(button(
                &theme,
                "scheduled-new",
                "新建定时任务",
                true,
                new_task,
            ));
        }

        let list = self.render_list(&theme, cx);
        let detail = if self.new_task.is_some() {
            self.render_new_task(&theme, cx)
        } else {
            self.render_detail(&theme, cx)
        };

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(header)
            .child(
                div()
                    .flex_1()
                    .min_h(px(0.))
                    .flex()
                    .flex_row()
                    .child(list)
                    .child(detail),
            )
    }
}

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
                .child("↻"),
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

fn stat(theme: &Theme, label: &str, value: String) -> Div {
    div()
        .w(px(180.))
        .flex()
        .flex_col()
        .gap_1()
        .p_3()
        .rounded_md()
        .bg(theme.colors.raised_bg)
        .border_1()
        .border_color(theme.colors.hairline)
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .child(
            div()
                .text_size(px(13.))
                .text_color(theme.colors.text_base)
                .child(value),
        )
}

fn section(theme: &Theme, title: &str, content: Div) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_secondary)
                .child(title.to_string()),
        )
        .child(content)
}

fn field_label(theme: &Theme, label: &str) -> Div {
    div()
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(theme.colors.text_secondary)
        .child(label.to_string())
}

fn input_box(theme: &Theme, value: String) -> Div {
    div()
        .h(px(32.))
        .px_3()
        .flex()
        .items_center()
        .rounded_md()
        .bg(theme.colors.raised_bg)
        .border_1()
        .border_color(theme.colors.hairline)
        .text_size(px(13.))
        .text_color(theme.colors.text_base)
        .child(value)
}

fn step_chip(theme: &Theme, index: u32, label: &str, current: bool) -> Div {
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(
            div()
                .size(px(22.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .bg(if current {
                    theme.colors.send_bg
                } else {
                    theme.colors.raised_bg
                })
                .text_size(px(11.))
                .text_color(if current {
                    theme.colors.text_base
                } else {
                    theme.colors.text_muted
                })
                .child(index.to_string()),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(if current {
                    theme.colors.text_base
                } else {
                    theme.colors.text_muted
                })
                .child(label.to_string()),
        )
}
