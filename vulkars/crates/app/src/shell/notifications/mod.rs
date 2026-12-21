//! 通知相关模型（对应 `packages/app/src/shell/notifications/` 的
//! `machine.ts`、`sound.ts`、`toast.tsx` 以及 `packages/ui` 的 toast）。
//!
//! 会话已读上报与旧版未读列表迁移都按显式状态机建模：转换是纯函数，
//! 返回新状态与副作用列表，定时器和网络 I/O 交给驱动层。

mod legacy_migration;
mod sound;
mod toast;
mod unread;
mod view_report;

#[cfg(test)]
use std::collections::{BTreeMap, BTreeSet};

pub use legacy_migration::{
    INITIAL_LEGACY_MIGRATION_STATE, LEGACY_MIGRATION_DELAY, LEGACY_MIGRATION_RETRY_LIMIT,
    LEGACY_MIGRATION_RETRY_MAX_DELAY, LegacyCarry, LegacyListItem, LegacyMigrationEffect,
    LegacyMigrationEvent, LegacyMigrationState, LegacyMigrationTransition, LegacyViewReport,
    legacy_retry_delay, transition_legacy_migration,
};
pub use sound::{SOUND_OPTIONS, SOUND_SERIES, SoundOption, SoundSeries};
pub use toast::{
    Toast, ToastAction, ToastActionVariant, ToastOptions, ToastQueue, ToastVariant,
};
pub use unread::{
    SessionTime, UnreadSession, is_session_unread, select_legacy_hidden_reports,
    select_session_unread,
};
pub use view_report::{
    INITIAL_VIEW_REPORT_STATE, VIEW_RETRY_DELAY, VIEW_RETRY_LIMIT, VIEW_RETRY_MAX_DELAY,
    ViewReportEffect, ViewReportEvent, ViewReportState, ViewReportTransition,
    transition_view_report, view_retry_delay,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_report_starts_new_attempt_and_ignores_older_idle() {
        let state = INITIAL_VIEW_REPORT_STATE;
        let started = transition_view_report(state, ViewReportEvent::View { idle: 100 });
        assert_eq!(
            started.state,
            ViewReportState::Reporting {
                idle: 100,
                attempt: 1,
                failures: 0,
            }
        );
        assert_eq!(
            started.effects,
            vec![ViewReportEffect::Send {
                idle: 100,
                attempt: 1,
                delay_ms: 0,
            }]
        );

        let same_or_older = transition_view_report(
            started.state,
            ViewReportEvent::View { idle: 90 },
        );
        assert_eq!(same_or_older.state, started.state);
        assert!(same_or_older.effects.is_empty());

        let newer = transition_view_report(
            started.state,
            ViewReportEvent::View { idle: 120 },
        );
        assert_eq!(
            newer.effects,
            vec![
                ViewReportEffect::SendCancel,
                ViewReportEffect::Send {
                    idle: 120,
                    attempt: 2,
                    delay_ms: 0,
                },
            ]
        );
    }

    #[test]
    fn view_report_retries_with_backoff_then_fails_and_recovers() {
        let started = transition_view_report(
            INITIAL_VIEW_REPORT_STATE,
            ViewReportEvent::View { idle: 50 },
        );
        assert_eq!(view_retry_delay(1), 250);
        assert_eq!(view_retry_delay(2), 500);
        assert_eq!(view_retry_delay(5), 4000);
        assert_eq!(view_retry_delay(6), 5000);
        assert_eq!(view_retry_delay(20), 5000);

        let mut state = started.state;
        let mut delays = Vec::new();
        for failures in 1..=VIEW_RETRY_LIMIT {
            let next = transition_view_report(
                state,
                ViewReportEvent::ReportFailed {
                    attempt: 1,
                    not_found: false,
                },
            );
            let ViewReportState::Reporting {
                failures: actual,
                ..
            } = next.state
            else {
                panic!("未达到重试上限前应保持上报中");
            };
            assert_eq!(actual, failures);
            match next.effects.as_slice() {
                [ViewReportEffect::Send { delay_ms, .. }] => delays.push(*delay_ms),
                other => panic!("意外的副作用：{other:?}"),
            }
            state = next.state;
        }
        assert_eq!(delays, vec![250, 500, 1000, 2000, 4000, 5000]);

        let failed = transition_view_report(
            state,
            ViewReportEvent::ReportFailed {
                attempt: 1,
                not_found: false,
            },
        );
        assert_eq!(
            failed.state,
            ViewReportState::Failed {
                idle: 50,
                attempt: 1,
            }
        );
        assert!(failed.effects.is_empty());

        // 失败状态下任意再次查看都会重试，并保留更大的水位。
        let retried = transition_view_report(
            failed.state,
            ViewReportEvent::View { idle: 40 },
        );
        assert_eq!(
            retried.state,
            ViewReportState::Reporting {
                idle: 50,
                attempt: 2,
                failures: 0,
            }
        );
        assert_eq!(
            retried.effects,
            vec![ViewReportEffect::Send {
                idle: 50,
                attempt: 2,
                delay_ms: 0,
            }]
        );

        let connected = transition_view_report(
            failed.state,
            ViewReportEvent::Connected,
        );
        assert_eq!(
            connected.state,
            ViewReportState::Reporting {
                idle: 50,
                attempt: 2,
                failures: 0,
            }
        );
        assert!(matches!(
            connected.effects.as_slice(),
            [ViewReportEffect::Send { delay_ms: 0, .. }]
        ));
    }

    #[test]
    fn view_report_handles_stale_results_not_found_and_dispose() {
        let started = transition_view_report(
            INITIAL_VIEW_REPORT_STATE,
            ViewReportEvent::View { idle: 10 },
        );
        let stale = transition_view_report(
            started.state,
            ViewReportEvent::ReportSucceeded { attempt: 9 },
        );
        assert_eq!(stale.state, started.state);
        assert!(stale.effects.is_empty());

        let succeeded = transition_view_report(
            started.state,
            ViewReportEvent::ReportSucceeded { attempt: 1 },
        );
        assert_eq!(
            succeeded.state,
            ViewReportState::Reported {
                idle: 10,
                attempt: 1,
            }
        );

        let newer = transition_view_report(
            succeeded.state,
            ViewReportEvent::View { idle: 20 },
        );
        assert_eq!(
            newer.effects.len(),
            1,
            "已上报状态不需要取消旧请求"
        );

        let not_found = transition_view_report(
            newer.state,
            ViewReportEvent::ReportFailed {
                attempt: 2,
                not_found: true,
            },
        );
        assert_eq!(
            not_found.state,
            ViewReportState::Unreported { attempt: 2 }
        );
        assert_eq!(not_found.effects, vec![ViewReportEffect::Forget]);

        let disposed = transition_view_report(
            started.state,
            ViewReportEvent::Disposed,
        );
        assert_eq!(disposed.state, ViewReportState::Disposed);
        assert_eq!(disposed.effects, vec![ViewReportEffect::SendCancel]);
        let after = transition_view_report(
            disposed.state,
            ViewReportEvent::View { idle: 100 },
        );
        assert_eq!(after.state, ViewReportState::Disposed);
        assert!(after.effects.is_empty());

        let cancelled = transition_view_report(
            succeeded.state,
            ViewReportEvent::Disposed,
        );
        assert_eq!(cancelled.state, ViewReportState::Disposed);
        assert!(cancelled.effects.is_empty());
    }

    fn hydrated_state(
        list: Option<Vec<LegacyListItem>>,
        started: Option<i64>,
        now: i64,
        connected: bool,
    ) -> LegacyMigrationTransition {
        transition_legacy_migration(
            INITIAL_LEGACY_MIGRATION_STATE,
            LegacyMigrationEvent::Hydrated {
                list,
                started,
                now,
                connected,
            },
        )
    }

    #[test]
    fn legacy_hydrate_without_list_finishes_and_with_list_persists_started() {
        let done = hydrated_state(None, None, 100, true);
        assert_eq!(
            done.state,
            LegacyMigrationState::Done {
                reported: BTreeMap::new(),
            }
        );
        assert!(done.effects.is_empty());

        let idle = hydrated_state(
            Some(vec![
                LegacyListItem {
                    session: Some("a".into()),
                    viewed: false,
                },
                LegacyListItem {
                    session: Some("b".into()),
                    viewed: true,
                },
                LegacyListItem {
                    session: Some("a".into()),
                    viewed: false,
                },
                LegacyListItem {
                    session: None,
                    viewed: false,
                },
            ]),
            None,
            100,
            false,
        );
        assert_eq!(
            idle.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: ["a".into()].into_iter().collect(),
                    started: 100,
                },
                reported: BTreeMap::new(),
                attempt: 0,
            }
        );
        assert_eq!(
            idle.effects,
            vec![LegacyMigrationEffect::PersistStarted { started: 100 }]
        );

        let migrated = hydrated_state(
            Some(vec![LegacyListItem {
                session: Some("a".into()),
                viewed: false,
            }]),
            Some(10),
            100,
            true,
        );
        assert!(matches!(
            migrated.state,
            LegacyMigrationState::Migrating {
                attempt: 1,
                failures: 0,
                ..
            }
        ));
        assert_eq!(
            migrated.effects,
            vec![LegacyMigrationEffect::Run {
                attempt: 1,
                delay_ms: 5_000,
            }]
        );

        let still_loading = transition_legacy_migration(
            INITIAL_LEGACY_MIGRATION_STATE,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        );
        assert_eq!(
            still_loading.state,
            INITIAL_LEGACY_MIGRATION_STATE
        );
    }

    #[test]
    fn legacy_migration_retries_cancels_and_recovers() {
        let state = hydrated_state(
            Some(vec![]),
            Some(10),
            100,
            true,
        )
        .state;

        let cancelled = transition_legacy_migration(
            state.clone(),
            LegacyMigrationEvent::ConnectionChanged { connected: false },
        );
        assert_eq!(
            cancelled.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: BTreeSet::new(),
                    started: 10,
                },
                reported: BTreeMap::new(),
                attempt: 1,
            }
        );
        assert_eq!(
            cancelled.effects,
            vec![LegacyMigrationEffect::RunCancel]
        );

        let reconnected = transition_legacy_migration(
            cancelled.state,
            LegacyMigrationEvent::ConnectionChanged { connected: true },
        );
        assert!(matches!(
            reconnected.state,
            LegacyMigrationState::Migrating { attempt: 2, failures: 0, .. }
        ));
        assert_eq!(
            reconnected.effects,
            vec![LegacyMigrationEffect::Run {
                attempt: 2,
                delay_ms: 5_000,
            }]
        );

        // 依次检查三次退避，然后用当前 attempt 触发最终放弃并回到 idle。
        let mut state = hydrated_state(Some(vec![]), Some(10), 100, true).state;
        let expected = [(1u64, 5_000u64), (2, 10_000), (3, 20_000)];
        for (index, (attempt, delay)) in expected.into_iter().enumerate() {
            let next = transition_legacy_migration(
                state,
                LegacyMigrationEvent::RunFailed { attempt },
            );
            assert_eq!(
                next.state,
                LegacyMigrationState::Migrating {
                    carry: LegacyCarry {
                        unseen: BTreeSet::new(),
                        started: 10,
                    },
                    reported: BTreeMap::new(),
                    attempt: attempt + 1,
                    failures: index as u32 + 1,
                }
            );
            assert_eq!(
                next.effects,
                vec![LegacyMigrationEffect::Run {
                    attempt: attempt + 1,
                    delay_ms: delay,
                }]
            );
            state = next.state;
        }
        let gave_up = transition_legacy_migration(
            state,
            LegacyMigrationEvent::RunFailed { attempt: 4 },
        );
        assert_eq!(
            gave_up.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: BTreeSet::new(),
                    started: 10,
                },
                reported: BTreeMap::new(),
                attempt: 4,
            }
        );
        assert!(gave_up.effects.is_empty());

        let done = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        );
        assert_eq!(
            done.state,
            LegacyMigrationState::Done {
                reported: BTreeMap::new(),
            }
        );
        assert_eq!(done.effects, vec![LegacyMigrationEffect::PersistRemove]);

        let stale = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::RunSucceeded { attempt: 99 },
        );
        assert!(matches!(
            stale.state,
            LegacyMigrationState::Migrating { .. }
        ));

        let disposed = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::Disposed,
        );
        assert_eq!(disposed.state, LegacyMigrationState::Disposed);
        assert_eq!(disposed.effects, vec![LegacyMigrationEffect::RunCancel]);
        let disposed_idle = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, false).state,
            LegacyMigrationEvent::Disposed,
        );
        assert_eq!(disposed_idle.state, LegacyMigrationState::Disposed);
        assert!(disposed_idle.effects.is_empty());
    }

    #[test]
    fn legacy_sessions_reported_updates_even_after_done() {
        let state = hydrated_state(Some(vec![]), Some(10), 100, false).state;
        let updated = transition_legacy_migration(
            state,
            LegacyMigrationEvent::SessionsReported {
                reports: vec![
                    LegacyViewReport {
                        session_id: "a".into(),
                        idle: 50,
                    },
                    LegacyViewReport {
                        session_id: "a".into(),
                        idle: 30,
                    },
                ],
            },
        );
        assert!(matches!(
            &updated.state,
            LegacyMigrationState::Idle { reported, .. }
                if reported.get("a") == Some(&50)
        ));

        let done = LegacyMigrationState::Done {
            reported: [("a".to_string(), 50)].into_iter().collect(),
        };
        let done_update = transition_legacy_migration(
            done.clone(),
            LegacyMigrationEvent::SessionsReported {
                reports: vec![LegacyViewReport {
                    session_id: "b".into(),
                    idle: 70,
                }],
            },
        );
        assert!(matches!(
            &done_update.state,
            LegacyMigrationState::Done { reported }
                if reported.get("b") == Some(&70)
        ));
        let unchanged = transition_legacy_migration(
            done,
            LegacyMigrationEvent::ConnectionChanged { connected: true },
        );
        assert!(matches!(
            unchanged.state,
            LegacyMigrationState::Done { .. }
        ));
    }

    #[test]
    fn unread_selectors_honour_carry_and_reported_watermarks() {
        let session = |id: &str, idle: Option<i64>, viewed: Option<i64>| UnreadSession {
            id: id.into(),
            time: SessionTime { idle, viewed },
        };
        assert!(!is_session_unread(&SessionTime {
            idle: None,
            viewed: None,
        }));
        assert!(is_session_unread(&SessionTime {
            idle: Some(10),
            viewed: None,
        }));
        assert!(!is_session_unread(&SessionTime {
            idle: Some(10),
            viewed: Some(10),
        }));
        assert!(is_session_unread(&SessionTime {
            idle: Some(11),
            viewed: Some(10),
        }));

        let loading = INITIAL_LEGACY_MIGRATION_STATE;
        assert!(!select_session_unread(
            &loading,
            Some(&session("a", Some(50), None)),
        ));

        let state = hydrated_state(
            Some(vec![LegacyListItem {
                session: Some("old".into()),
                viewed: false,
            }]),
            Some(100),
            120,
            false,
        )
        .state;
        let old = session("old", Some(80), None);
        let fresh = session("new", Some(101), None);
        assert!(select_session_unread(&state, Some(&old)));
        assert!(select_session_unread(&state, Some(&fresh)));
        assert!(!select_session_unread(
            &state,
            Some(&session("seen", Some(50), Some(50))),
        ));
        assert!(!select_session_unread(
            &state,
            Some(&session("lying-idle", None, None)),
        ));
        assert!(!select_session_unread(&state, None));

        let hidden = select_legacy_hidden_reports(
            &state,
            &[old.clone(), fresh.clone(), session("seen", Some(50), Some(50))],
        );
        assert!(hidden.is_empty());

        let after_report = transition_legacy_migration(
            state,
            LegacyMigrationEvent::SessionsReported {
                reports: vec![LegacyViewReport {
                    session_id: "old".into(),
                    idle: 80,
                }],
            },
        )
        .state;
        assert!(!select_session_unread(&after_report, Some(&old)));
        let hidden = select_legacy_hidden_reports(&after_report, &[old, fresh]);
        assert_eq!(
            hidden,
            vec![LegacyViewReport {
                session_id: "old".into(),
                idle: 80,
            }]
        );

        let done = transition_legacy_migration(
            hydrated_state(Some(vec![LegacyListItem {
                session: Some("x".into()),
                viewed: false,
            }]), Some(10), 20, true)
                .state,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        )
        .state;
        assert!(select_session_unread(
            &done,
            Some(&session("any", Some(5), None)),
        ));
        assert!(!select_session_unread(
            &done,
            Some(&session("any", Some(1), Some(1))),
        ));
    }

    #[test]
    fn toast_queue_dedupes_only_at_tail_and_pulses() {
        let mut queue = ToastQueue::new();
        let first = ToastOptions::new("保存成功")
            .with_description("配置已保存")
            .with_variant(ToastVariant::Success);
        let first_id = queue.show(first.clone());
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.toasts()[0].pulses, 0);

        let repeated_id = queue.show(first.clone());
        assert_eq!(repeated_id, first_id);
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.toasts()[0].pulses, 1);

        let second = ToastOptions::new("出现错误").with_variant(ToastVariant::Error);
        let second_id = queue.show(second);
        assert_ne!(second_id, first_id);
        assert_eq!(queue.len(), 2);

        // 同一个表现不在队尾：移除旧条目并重新追加。
        let moved_id = queue.show(first);
        assert_ne!(moved_id, first_id);
        assert_eq!(queue.len(), 2);
        assert_eq!(
            queue.toasts().iter().map(|toast| toast.id).collect::<Vec<_>>(),
            vec![second_id, moved_id]
        );
        assert_eq!(
            queue.toasts()[1].options.variant,
            ToastVariant::Success
        );

        assert!(queue.dismiss(moved_id));
        assert!(!queue.dismiss(moved_id));
        assert_eq!(queue.len(), 1);
        queue.dismiss_all();
        assert!(queue.is_empty());

        let with_action = ToastOptions {
            actions: vec![ToastAction {
                label: "重试".into(),
                variant: ToastActionVariant::Primary,
                dismiss_on_click: true,
            }],
            ..ToastOptions::default()
        };
        let id = queue.show(with_action.clone());
        let again = queue.show(ToastOptions {
            duration_ms: Some(1000),
            ..with_action
        });
        assert_ne!(id, again, "时长不同视为不同的 toast");
        assert_eq!(queue.len(), 2);
    }

    #[test]
    fn sound_options_cover_all_series_in_order() {
        assert_eq!(
            SOUND_SERIES
                .iter()
                .map(|series| series.prefix)
                .collect::<Vec<_>>(),
            vec!["alert", "bip-bop", "staplebops", "nope", "yup"]
        );
        assert_eq!(SOUND_OPTIONS.len(), 45);
        assert_eq!(SOUND_OPTIONS.first().unwrap().id, "alert-01");
        assert_eq!(SOUND_OPTIONS.last().unwrap().id, "yup-06");
        for option in SOUND_OPTIONS {
            assert!(
                SOUND_SERIES
                    .iter()
                    .any(|series| option.id.starts_with(series.prefix)),
                "未知音色：{}",
                option.id
            );
            assert!(option.label.starts_with("sound.option."));
        }
        let unique: BTreeSet<&str> = SOUND_OPTIONS
            .iter()
            .map(|option| option.id)
            .collect();
        assert_eq!(unique.len(), SOUND_OPTIONS.len());
    }
}
