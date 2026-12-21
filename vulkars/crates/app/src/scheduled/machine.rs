//! 定时任务列表的加载状态机。
//! 对应 Electron `packages/app/src/scheduled/machine.ts`。

use super::model::ScheduleInfo;

/// 页面已知的任务列表；列表独占这份状态，不用旁边的布尔量重复阶段。
#[derive(Clone, Debug, PartialEq)]
pub enum TaskState {
    Loading,
    Refreshing(Vec<ScheduleInfo>),
    Ready(Vec<ScheduleInfo>),
    /// 加载失败保留已显示的内容，重试时不会变成空白页。
    Error { message: String, tasks: Vec<ScheduleInfo> },
}

impl TaskState {
    pub fn is_loading(&self) -> bool {
        matches!(self, Self::Loading)
    }

    pub fn error_message(&self) -> Option<&str> {
        match self {
            Self::Error { message, .. } => Some(message),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum TaskEvent {
    LoadStarted,
    LoadSucceeded(Vec<ScheduleInfo>),
    LoadFailed(String),
    TaskUpserted(ScheduleInfo),
    TaskRemoved(String),
}

/// 页面应当渲染的行：无论新鲜、刷新中还是错误后保留的旧列表。
pub fn tasks_of(state: &TaskState) -> &[ScheduleInfo] {
    match state {
        TaskState::Loading => &[],
        TaskState::Refreshing(tasks)
        | TaskState::Ready(tasks)
        | TaskState::Error { tasks, .. } => tasks,
    }
}

/// 任务变更只在已有列表后才有意义；加载途中到达的事件保持原状态，由驱动重新加载。
pub fn transition(state: TaskState, event: TaskEvent) -> TaskState {
    match event {
        TaskEvent::LoadStarted => match state {
            // 只有首次加载会清空页面；重新加载保留行并显示头部进度。
            TaskState::Loading => TaskState::Loading,
            other => TaskState::Refreshing(tasks_of(&other).to_vec()),
        },
        TaskEvent::LoadSucceeded(tasks) => TaskState::Ready(tasks),
        TaskEvent::LoadFailed(message) => TaskState::Error {
            message,
            tasks: tasks_of(&state).to_vec(),
        },
        TaskEvent::TaskUpserted(task) => match state {
            TaskState::Loading => TaskState::Loading,
            TaskState::Refreshing(mut tasks) => {
                upsert(&mut tasks, task);
                TaskState::Refreshing(tasks)
            }
            TaskState::Ready(mut tasks) => {
                upsert(&mut tasks, task);
                TaskState::Ready(tasks)
            }
            TaskState::Error { tasks: mut list, .. } => {
                upsert(&mut list, task);
                TaskState::Ready(list)
            }
        },
        TaskEvent::TaskRemoved(id) => match state {
            TaskState::Loading => TaskState::Loading,
            TaskState::Refreshing(mut tasks) => {
                tasks.retain(|task| task.id != id);
                TaskState::Refreshing(tasks)
            }
            TaskState::Ready(mut tasks) => {
                tasks.retain(|task| task.id != id);
                TaskState::Ready(tasks)
            }
            TaskState::Error { tasks: mut list, .. } => {
                list.retain(|task| task.id != id);
                TaskState::Ready(list)
            }
        },
    }
}

fn upsert(tasks: &mut Vec<ScheduleInfo>, task: ScheduleInfo) {
    match tasks.iter_mut().find(|candidate| candidate.id == task.id) {
        Some(existing) => *existing = task,
        None => tasks.push(task),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scheduled::describe::{ScheduleStatus, ScheduleWhen};

    fn task(id: &str, status: ScheduleStatus) -> ScheduleInfo {
        ScheduleInfo {
            id: id.to_string(),
            session_id: Some("ses".into()),
            name: Some(format!("任务 {id}")),
            when: ScheduleWhen::Cron("0 9 * * *".into()),
            tz: "UTC".into(),
            prompt: "总结昨天的提交".into(),
            status,
            next_due_at: Some(100),
            run_count: 0,
            last_fired_at: None,
            last_outcome: None,
            last_output: None,
            updated_at: 1,
        }
    }

    #[test]
    fn first_load_blanks_and_reload_keeps_rows() {
        let state = TaskState::Loading;
        assert!(tasks_of(&state).is_empty());
        let same = transition(state.clone(), TaskEvent::LoadStarted);
        assert_eq!(same, TaskState::Loading);

        let ready = transition(
            state,
            TaskEvent::LoadSucceeded(vec![task("a", ScheduleStatus::Active)]),
        );
        assert_eq!(tasks_of(&ready).len(), 1);

        let refreshing = transition(ready, TaskEvent::LoadStarted);
        assert_eq!(
            refreshing,
            TaskState::Refreshing(vec![task("a", ScheduleStatus::Active)])
        );

        let failed = transition(refreshing, TaskEvent::LoadFailed("网络错误".into()));
        assert_eq!(failed.error_message(), Some("网络错误"));
        assert_eq!(tasks_of(&failed).len(), 1);

        let recovered = transition(
            failed,
            TaskEvent::LoadSucceeded(vec![task("b", ScheduleStatus::Paused)]),
        );
        assert_eq!(recovered, TaskState::Ready(vec![task("b", ScheduleStatus::Paused)]));
    }

    #[test]
    fn upserts_and_removals_are_ignored_while_loading() {
        let loading = TaskState::Loading;
        assert_eq!(
            transition(
                loading.clone(),
                TaskEvent::TaskUpserted(task("a", ScheduleStatus::Active))
            ),
            TaskState::Loading
        );
        assert_eq!(
            transition(loading.clone(), TaskEvent::TaskRemoved("a".into())),
            TaskState::Loading
        );

        let state = TaskState::Ready(vec![
            task("a", ScheduleStatus::Active),
            task("b", ScheduleStatus::Paused),
        ]);
        let updated = transition(
            state.clone(),
            TaskEvent::TaskUpserted(task("a", ScheduleStatus::Paused)),
        );
        let rows = tasks_of(&updated);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].status, ScheduleStatus::Paused);

        let added = transition(
            state.clone(),
            TaskEvent::TaskUpserted(task("c", ScheduleStatus::Active)),
        );
        assert_eq!(tasks_of(&added).len(), 3);

        let removed = transition(state.clone(), TaskEvent::TaskRemoved("a".into()));
        assert_eq!(tasks_of(&removed).len(), 1);
        assert_eq!(tasks_of(&removed)[0].id, "b");

        // 错误状态收到变更后回到可用的 ready 状态。
        let error = transition(state, TaskEvent::LoadFailed("超时".into()));
        let fixed = transition(
            error,
            TaskEvent::TaskUpserted(task("b", ScheduleStatus::Active)),
        );
        assert_eq!(tasks_of(&fixed).len(), 2);
        assert_eq!(fixed.error_message(), None);
    }
}
