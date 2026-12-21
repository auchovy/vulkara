//! 标签页模型（对应 `packages/app/src/shell/tabs/` 与
//! `state/session-tabs.ts`）。
//!
//! 这里只保留可单测的纯逻辑：会话内的标签条与分栏、预览/提升状态机、
//! 最近关闭标签页栈，以及标签的持久化与路由换算。

mod closed;
mod pane;
mod preview;
mod promotion;
mod tab;

pub use closed::{
    CLOSED_TAB_LIMIT, ClosedTab, NextTab, TabInfo, TakenClosedTab, list_closed_tabs,
    next_tab_after_close, push_closed_tab, remove_closed_tabs, take_closed_tab,
};
pub use pane::{
    SessionPane, SessionTabState, SessionTabs, close_session_tab, move_session_tab,
    open_session_tab, open_session_tab_with_launchers, place_session_tabs, preview_session_tab,
    preview_session_tab_with_launchers, session_pane_tab, session_tab_pane,
};
pub use preview::{
    INITIAL_PREVIEW_STATE, PreviewEvent, PreviewState, current_preview, matches_preview,
    transition_preview,
};
pub use promotion::{
    ComposerSnapshot, PendingSession, PromotionEntry, PromotionPhase, TabPromotionEffect,
    TabPromotionEvent, TabPromotionState, TabPromotionTransition, pending_promotion,
    promotion_holds_draft, runs_after_commit, transition_tab_promotion,
};
pub use tab::{
    DraftTab, McpSelection, SessionTab, Tab, draft_href, find_draft_tab, find_session_tab,
    session_has_open_tab, session_href, session_id_has_open_tab, session_tab_key, tab_href,
    tab_key, tab_matches_route,
};

#[allow(unused_imports)]
use std::collections::BTreeSet;
#[allow(unused_imports)]
use crate::navigation::Route;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn side_tabs(all: &[&str], active: Option<&str>) -> SessionTabs {
        SessionTabs {
            all: all.iter().map(|tab| (*tab).to_string()).collect(),
            active: active.map(str::to_string),
            panes: None,
            selected: None,
        }
    }

    #[test]
    fn place_tabs_keeps_existing_panes_and_routes_new_tabs() {
        let previous = SessionTabs {
            all: vec!["file:1".into(), "a".into()],
            active: Some("file:1".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: Some([(SessionPane::Split, "file:1".into())].into()),
        };
        let next = side_tabs(&["file:1", "a", "b"], Some("b"));
        let placed = place_session_tabs(&previous, &next, None);

        assert_eq!(placed.all, next.all);
        assert_eq!(session_tab_pane(&placed, "file:1"), SessionPane::Split);
        assert_eq!(session_tab_pane(&placed, "b"), SessionPane::Side);
        let selected = placed.selected.unwrap();
        assert_eq!(selected.get(&SessionPane::Split).map(String::as_str), Some("file:1"));
        assert_eq!(selected.get(&SessionPane::Side).map(String::as_str), Some("b"));

        let targeted = place_session_tabs(&previous, &next, Some(SessionPane::Bottom));
        assert_eq!(session_tab_pane(&targeted, "b"), SessionPane::Bottom);
        assert_eq!(
            targeted
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side))
                .map(String::as_str),
            Some("a")
        );
    }

    #[test]
    fn place_tabs_replaces_in_place_and_follows_plugin_sibling() {
        let previous = SessionTabs {
            all: vec!["file:1".into()],
            active: None,
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let replaced = place_session_tabs(&previous, &side_tabs(&["file:2"], None), None);
        assert_eq!(session_tab_pane(&replaced, "file:2"), SessionPane::Split);

        let with_two = SessionTabs {
            all: vec!["file:1".into(), "x".into()],
            active: None,
            panes: Some([("file:1".to_string(), SessionPane::Bottom)].into()),
            selected: None,
        };
        let sibling = place_session_tabs(&with_two, &side_tabs(&["file:1", "x", "file:2"], None), None);
        assert_eq!(session_tab_pane(&sibling, "file:2"), SessionPane::Bottom);
    }

    #[test]
    fn place_tabs_falls_back_to_nearest_neighbour_for_remaining_pane() {
        let previous = SessionTabs {
            all: vec!["a".into(), "b".into()],
            active: Some("a".into()),
            panes: None,
            selected: Some([
                (SessionPane::Side, "a".into()),
                (SessionPane::Split, "b".into()),
            ].into()),
        };
        let next = side_tabs(&["b"], Some("b"));
        let placed = place_session_tabs(&previous, &next, None);
        assert_eq!(session_pane_tab(&placed, SessionPane::Side), None);
        assert_eq!(
            placed
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side)),
            None
        );
    }

    #[test]
    fn move_tab_between_panes_and_back_to_side() {
        let current = SessionTabs {
            all: vec!["a".into(), "file:1".into(), "b".into()],
            active: Some("a".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let moved = move_session_tab(&current, "a", SessionPane::Split, Some("file:1"));
        assert_eq!(moved.all, vec!["a", "file:1", "b"]);
        assert_eq!(moved.active.as_deref(), Some("a"));
        assert_eq!(session_tab_pane(&moved, "a"), SessionPane::Split);
        assert_eq!(session_tab_pane(&moved, "file:1"), SessionPane::Split);
        assert_eq!(
            moved
                .selected
                .as_ref()
                .and_then(|selected| selected.get(&SessionPane::Side))
                .map(String::as_str),
            Some("b")
        );

        let from_split = SessionTabs {
            all: vec!["file:1".into(), "x".into()],
            active: Some("file:1".into()),
            panes: Some([("file:1".to_string(), SessionPane::Split)].into()),
            selected: None,
        };
        let moved_side = move_session_tab(&from_split, "file:1", SessionPane::Side, None);
        assert_eq!(moved_side.all, vec!["x", "file:1"]);
        assert_eq!(session_tab_pane(&moved_side, "file:1"), SessionPane::Side);
        assert_eq!(moved_side.panes, None);
    }

    #[test]
    fn preview_replaces_current_preview_and_honours_launchers() {
        let current = SessionTabState {
            tabs: side_tabs(&["launcher", "old"], Some("old")),
            preview: Some("old".into()),
        };
        let next = preview_session_tab(&current, "new");
        assert_eq!(next.tabs.all, vec!["launcher", "new"]);
        assert_eq!(next.tabs.active.as_deref(), Some("new"));
        assert_eq!(next.preview.as_deref(), Some("new"));

        let launchers: BTreeSet<String> = ["launcher".to_string()].into();
        let reopened = preview_session_tab_with_launchers(
            &SessionTabState {
                tabs: side_tabs(&["launcher", "old"], Some("old")),
                preview: Some("old".into()),
            },
            "launcher",
            &launchers,
        );
        assert!(reopened.tabs.all.contains(&"launcher".to_string()));
        assert!(!reopened.tabs.all.contains(&"old".to_string()));
        assert_eq!(reopened.preview, None);

        let launcher_active = SessionTabState {
            tabs: side_tabs(&["launcher"], Some("launcher")),
            preview: None,
        };
        let replaced = preview_session_tab_with_launchers(&launcher_active, "next", &launchers);
        assert_eq!(replaced.tabs.all, vec!["next"]);
        assert_eq!(replaced.preview.as_deref(), Some("next"));
    }

    #[test]
    fn open_tab_first_and_preview_semantics() {
        let current = SessionTabState {
            tabs: side_tabs(&["a", "b"], Some("a")),
            preview: Some("b".into()),
        };
        let first = open_session_tab(&current, "c", true);
        assert_eq!(first.tabs.all, vec!["c", "a", "b"]);
        assert_eq!(first.preview.as_deref(), Some("b"));

        let existing = open_session_tab(&current, "b", false);
        assert_eq!(existing.tabs.all, vec!["a", "b"]);
        assert_eq!(existing.tabs.active.as_deref(), Some("b"));
        assert_eq!(existing.preview, None);

        let appended = open_session_tab(&SessionTabState {
            tabs: side_tabs(&["a"], Some("a")),
            preview: Some("a".into()),
        }, "b", false);
        assert_eq!(appended.tabs.all, vec!["a", "b"]);
        assert_eq!(appended.preview, None);
    }

    #[test]
    fn close_tab_picks_previous_then_next_then_other_pane() {
        let state = SessionTabState {
            tabs: side_tabs(&["a", "b", "c"], Some("b")),
            preview: Some("c".into()),
        };
        let closed = close_session_tab(&state, "b");
        assert_eq!(closed.tabs.all, vec!["a", "c"]);
        assert_eq!(closed.tabs.active.as_deref(), Some("a"));
        assert_eq!(closed.preview.as_deref(), Some("c"));

        let first = close_session_tab(
            &SessionTabState {
                tabs: side_tabs(&["a", "b"], Some("a")),
                preview: None,
            },
            "a",
        );
        assert_eq!(first.tabs.active.as_deref(), Some("b"));

        let panned = SessionTabState {
            tabs: SessionTabs {
                all: vec!["a".into(), "b".into()],
                active: Some("b".into()),
                panes: Some([("b".to_string(), SessionPane::Split)].into()),
                selected: Some([(SessionPane::Side, "a".into())].into()),
            },
            preview: None,
        };
        let closed_panned = close_session_tab(&panned, "b");
        assert_eq!(closed_panned.tabs.active.as_deref(), Some("a"));

        let last = close_session_tab(
            &SessionTabState {
                tabs: side_tabs(&["only"], Some("only")),
                preview: None,
            },
            "only",
        );
        assert_eq!(last.tabs.active, None);
    }

    #[test]
    fn session_tab_routes_and_round_trip() {
        let raw = json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
            "routeSessionId": "s1",
            "routeParentId": "p1",
        });
        let tab = SessionTab::from_json(&raw).unwrap();
        assert_eq!(tab.route_session_id, None);
        assert_eq!(tab.route_parent_id, None);
        assert_eq!(tab.to_json(), json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
        }));

        let child = json!({
            "type": "session",
            "server": "local",
            "sessionId": "s1",
            "routeSessionId": "child",
            "routeParentId": "p1",
        });
        let decoded = Tab::from_json(&child).unwrap();
        assert_eq!(decoded.to_json(), child);
        assert_eq!(
            tab_href(&decoded),
            "/server/bG9jYWw/session/child"
        );
        assert_eq!(
            tab_key(&decoded),
            "local\n/server/bG9jYWw/session/s1"
        );

        let draft = json!({
            "type": "draft",
            "draftID": "d 中",
            "server": "local",
            "directory": "D:/work",
            "worktree": "wt",
            "mcp": { "target": "local", "states": { "a": true } },
        });
        let decoded_draft = Tab::from_json(&draft).unwrap();
        assert_eq!(decoded_draft.to_json(), draft);
        assert_eq!(
            tab_href(&decoded_draft),
            "/new-session?draftId=d%20%E4%B8%AD"
        );
        assert_eq!(tab_key(&decoded_draft), "draft:d 中");
    }

    #[test]
    fn find_helpers_match_session_and_draft() {
        let tabs = vec![
            Tab::Session(SessionTab {
                server: "local".into(),
                session_id: "s1".into(),
                route_session_id: Some("child".into()),
                route_parent_id: None,
            }),
            Tab::draft("d1", "local", "D:/a"),
            Tab::draft("d2", "local", "D:/a"),
        ];
        assert!(session_id_has_open_tab(&tabs, "local", "s1"));
        assert!(session_id_has_open_tab(&tabs, "local", "child"));
        assert!(session_has_open_tab(&tabs, "local", "child"));
        assert!(!session_id_has_open_tab(&tabs, "other", "s1"));
        assert_eq!(find_draft_tab(&tabs, "local", "D:/a").unwrap().draft_id, "d2");
        assert!(find_draft_tab(&tabs, "local", "D:/b").is_none());
        assert!(!tab_matches_route(&tabs[0], &Route::Home));
        assert!(tab_matches_route(
            &tabs[0],
            &Route::Session {
                server: "local".into(),
                session_id: "child".into(),
            }
        ));
        assert!(tab_matches_route(
            &tabs[1],
            &Route::NewSession {
                draft_id: Some("d1".into()),
            }
        ));
    }

    #[test]
    fn preview_machine_transitions() {
        let s1 = SessionTab::new("local", "s1");
        let s2 = SessionTab::new("local", "s2");
        let mut state = INITIAL_PREVIEW_STATE;
        assert_eq!(current_preview(&state), None);

        state = transition_preview(state, PreviewEvent::Open(s1.clone()));
        assert!(matches!(state, PreviewState::Previewing(_)));
        let same = transition_preview(state.clone(), PreviewEvent::Open(s1.clone()));
        assert_eq!(same, state);

        let routed = transition_preview(
            state.clone(),
            PreviewEvent::Route {
                session_id: "child".into(),
                parent_id: Some("parent".into()),
            },
        );
        assert_eq!(
            current_preview(&routed).and_then(|tab| tab.route_session_id.as_deref()),
            Some("child")
        );
        assert_eq!(
            transition_preview(
                routed.clone(),
                PreviewEvent::Route {
                    session_id: "child".into(),
                    parent_id: Some("parent".into()),
                },
            ),
            routed
        );
        assert_eq!(
            current_preview(&transition_preview(
                routed,
                PreviewEvent::Route {
                    session_id: "s1".into(),
                    parent_id: Some("parent".into()),
                },
            ))
            .map(|tab| (&tab.route_session_id, &tab.route_parent_id)),
            Some((&None, &None))
        );

        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Keep(s1.clone())),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Keep(s2.clone())),
            state
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Activate(Tab::Session(s1.clone()))),
            state
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Activate(Tab::Session(s2.clone()))),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(
                state.clone(),
                PreviewEvent::Activate(Tab::draft("d1", "local", "D:/a")),
            ),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(state.clone(), PreviewEvent::Release),
            PreviewState::Idle
        );
        assert_eq!(
            transition_preview(
                PreviewState::Idle,
                PreviewEvent::Route {
                    session_id: "x".into(),
                    parent_id: None,
                },
            ),
            PreviewState::Idle
        );
    }

    #[test]
    fn closed_tab_stack_dedupes_limits_and_filters_open_tabs() {
        let s1 = Tab::session("local", "s1");
        let s2 = Tab::session("local", "s2");
        let draft = Tab::draft("d1", "local", "D:/a");
        let mut stack = Vec::new();
        stack = push_closed_tab(&stack, &draft, 0, None);
        assert!(stack.is_empty());

        stack = push_closed_tab(
            &stack,
            &s1,
            2,
            Some(TabInfo {
                title: Some("一".into()),
                ..Default::default()
            }),
        );
        stack = push_closed_tab(&stack, &s2, 1, None);
        stack = push_closed_tab(&stack, &s1, 0, None);
        assert_eq!(stack.len(), 2);
        assert_eq!(stack[0].tab.session_id, "s2");
        assert_eq!(stack[1].tab.session_id, "s1");
        assert_eq!(stack[1].index, 0);

        let listed = list_closed_tabs(&stack, &[s2.clone()]);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].tab.session_id, "s1");

        let taken = take_closed_tab(&stack, &[s2.clone()], None);
        assert!(taken.entry.is_some());
        assert_eq!(taken.entry.unwrap().tab.session_id, "s1");
        assert_eq!(taken.stack.len(), 1);
        assert_eq!(taken.stack[0].tab.session_id, "s2");

        let stale = take_closed_tab(&stack, &[s1.clone()], None);
        assert!(stale.entry.unwrap().tab.session_id == "s2");
        assert_eq!(stale.stack.len(), 1);

        let targeted = take_closed_tab(&stack, &[], Some(&s2.session_tab().unwrap().clone()));
        assert_eq!(targeted.entry.unwrap().tab.session_id, "s2");
        assert_eq!(targeted.stack.len(), 1);

        let opened_target = take_closed_tab(&stack, &[s2.clone()], Some(&s2.session_tab().unwrap().clone()));
        assert!(opened_target.entry.is_none());
        assert_eq!(opened_target.stack.len(), 2);

        let removed = remove_closed_tabs(&stack, "local", &["s1".to_string()]);
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].tab.session_id, "s2");

        let mut many = Vec::new();
        for index in 0..120 {
            many = push_closed_tab(&many, &Tab::session("local", format!("s{index}")), index, None);
        }
        assert_eq!(many.len(), CLOSED_TAB_LIMIT);
        assert_eq!(many.first().unwrap().tab.session_id, "s20");
        assert_eq!(many.last().unwrap().tab.session_id, "s119");
    }

    #[test]
    fn next_tab_after_close_prefers_next_then_previous() {
        let tabs = vec![Tab::session("local", "a"), Tab::session("local", "b")];
        assert_eq!(next_tab_after_close(&tabs, 0, false), NextTab::Stay);
        assert_eq!(
            next_tab_after_close(&tabs, 0, true),
            NextTab::Select(&tabs[1])
        );
        assert_eq!(
            next_tab_after_close(&tabs, 1, true),
            NextTab::Select(&tabs[0])
        );
        assert_eq!(
            next_tab_after_close(&tabs[..1], 0, true),
            NextTab::Clear
        );
        assert_eq!(next_tab_after_close(&[], 0, true), NextTab::Clear);
    }

    fn pending(session_id: &str, directory: &str) -> PendingSession {
        PendingSession {
            draft: DraftTab::new(format!("draft-{session_id}"), "local", directory),
            composer: json!({ "text": session_id }),
        }
    }

    fn prepare(state: TabPromotionState, key: &str) -> TabPromotionState {
        transition_tab_promotion(
            state,
            TabPromotionEvent::Prepare {
                key: key.into(),
                session: SessionTab::new("local", key),
                pending: pending(key, "D:/work"),
            },
        )
        .state
    }

    #[test]
    fn promotion_prepare_replaces_previous_entry_and_tracks_draft() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("准备后应处于活动状态");
        };
        assert_eq!(*attempt, 1);
        assert_eq!(
            pending_promotion(&state, "s1").map(|item| item.draft.draft_id.as_str()),
            Some("draft-s1")
        );
        assert!(promotion_holds_draft(&state, "draft-s1"));
        assert!(!promotion_holds_draft(&state, "draft-other"));

        let replaced = transition_tab_promotion(
            state,
            TabPromotionEvent::Prepare {
                key: "s1".into(),
                session: SessionTab::new("local", "s1"),
                pending: pending("s1-next", "D:/next"),
            },
        );
        assert_eq!(
            replaced.effects,
            vec![TabPromotionEffect::DraftDispose {
                draft: DraftTab::new("draft-s1", "local", "D:/work"),
            }]
        );
        let TabPromotionState::Active { attempt, .. } = &replaced.state else {
            panic!("应仍处于活动状态");
        };
        assert_eq!(*attempt, 2);
    }

    #[test]
    fn promotion_complete_settles_only_from_completing_with_current_attempt() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("应处于活动状态");
        };
        let attempt = *attempt;

        let stale = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::CompleteSettled {
                key: "s1".into(),
                attempt: attempt + 1,
            },
        );
        assert_eq!(stale.state, state);
        assert!(stale.effects.is_empty());

        let started = transition_tab_promotion(
            state,
            TabPromotionEvent::CompleteStart {
                key: "s1".into(),
                attempt,
                target: json!({ "selection": "a" }),
            },
        );
        assert!(started.effects.is_empty());
        let TabPromotionState::Active { entries, .. } = &started.state else {
            panic!("应处于活动状态");
        };
        assert!(matches!(
            entries.get("s1").map(|entry| &entry.phase),
            Some(PromotionPhase::Completing { .. })
        ));

        let settled = transition_tab_promotion(
            started.state,
            TabPromotionEvent::CompleteSettled {
                key: "s1".into(),
                attempt,
            },
        );
        assert_eq!(settled.effects.len(), 2);
        assert!(matches!(
            &settled.effects[0],
            TabPromotionEffect::ComposerTransfer { .. }
        ));
        assert!(matches!(
            &settled.effects[1],
            TabPromotionEffect::DraftDispose { .. }
        ));
        assert!(runs_after_commit(&settled.effects[0]) == false);
        assert!(runs_after_commit(&settled.effects[1]));
        let TabPromotionState::Active { entries, .. } = &settled.state else {
            panic!("应处于活动状态");
        };
        assert!(entries.is_empty());
    }

    #[test]
    fn promotion_rollback_restores_or_disposes_according_to_open() {
        let state = prepare(TabPromotionState::default(), "s1");
        let TabPromotionState::Active { attempt, .. } = &state else {
            panic!("应处于活动状态");
        };
        let attempt = *attempt;

        let started = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::RollbackStart {
                key: "s1".into(),
                attempt,
                worktree: Some("wt".into()),
            },
        );
        let TabPromotionState::Active { entries, .. } = &started.state else {
            panic!("应处于活动状态");
        };
        assert!(matches!(
            entries.get("s1").map(|entry| &entry.phase),
            Some(PromotionPhase::RollingBack { worktree: Some(worktree) }) if worktree == "wt"
        ));

        // 已进入完成阶段后不能再回滚。
        let complete_started = transition_tab_promotion(
            prepare(TabPromotionState::default(), "s1"),
            TabPromotionEvent::CompleteStart {
                key: "s1".into(),
                attempt: 1,
                target: json!({}),
            },
        );
        let blocked = transition_tab_promotion(
            complete_started.state,
            TabPromotionEvent::RollbackStart {
                key: "s1".into(),
                attempt: 1,
                worktree: None,
            },
        );
        assert!(matches!(
            &blocked.state,
            TabPromotionState::Active { entries, .. }
                if matches!(
                    entries.get("s1").map(|entry| &entry.phase),
                    Some(PromotionPhase::Completing { .. })
                )
        ));

        let restored = transition_tab_promotion(
            started.state.clone(),
            TabPromotionEvent::RollbackSettled {
                key: "s1".into(),
                attempt,
                open: true,
            },
        );
        assert_eq!(restored.effects.len(), 3);
        assert!(matches!(
            &restored.effects[0],
            TabPromotionEffect::ComposerRecover { .. }
        ));
        let TabPromotionEffect::TabRestore { draft, .. } = &restored.effects[1] else {
            panic!("应恢复草稿标签");
        };
        assert_eq!(draft.worktree.as_deref(), Some("wt"));
        assert_eq!(draft.branch, None);
        assert!(matches!(
            &restored.effects[2],
            TabPromotionEffect::SessionCleanup { .. }
        ));

        let closed = transition_tab_promotion(
            started.state,
            TabPromotionEvent::RollbackSettled {
                key: "s1".into(),
                attempt,
                open: false,
            },
        );
        assert_eq!(closed.effects.len(), 2);
        assert!(matches!(
            &closed.effects[0],
            TabPromotionEffect::SessionCleanup { .. }
        ));
        assert!(matches!(
            &closed.effects[1],
            TabPromotionEffect::DraftDispose { .. }
        ));
    }

    #[test]
    fn promotion_abandon_keep_servers_and_dispose() {
        let state = prepare(prepare(TabPromotionState::default(), "s1"), "s2");
        let abandoned = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::Abandon {
                keys: vec!["s1".into()],
            },
        );
        assert_eq!(abandoned.effects.len(), 2);
        assert!(pending_promotion(&abandoned.state, "s1").is_none());
        assert!(pending_promotion(&abandoned.state, "s2").is_some());

        let kept = transition_tab_promotion(
            state.clone(),
            TabPromotionEvent::KeepServers {
                servers: BTreeSet::new(),
            },
        );
        assert_eq!(kept.effects.len(), 4);
        assert!(matches!(
            &kept.state,
            TabPromotionState::Active { entries, .. } if entries.is_empty()
        ));

        let mut other = prepare(TabPromotionState::default(), "s3");
        let TabPromotionState::Active { entries, .. } = &mut other else {
            panic!("应处于活动状态");
        };
        let entry = entries.get_mut("s3").unwrap();
        entry.session.server = "remote".into();
        let server_abandon = transition_tab_promotion(
            other,
            TabPromotionEvent::AbandonServer {
                server: "remote".into(),
            },
        );
        assert_eq!(server_abandon.effects.len(), 2);
        assert!(matches!(
            &server_abandon.state,
            TabPromotionState::Active { entries, .. } if entries.is_empty()
        ));

        let disposed = transition_tab_promotion(state.clone(), TabPromotionEvent::Dispose);
        assert_eq!(disposed.state, TabPromotionState::Disposed);
        let after = transition_tab_promotion(
            disposed.state,
            TabPromotionEvent::Prepare {
                key: "s9".into(),
                session: SessionTab::new("local", "s9"),
                pending: pending("s9", "D:/work"),
            },
        );
        assert_eq!(after.state, TabPromotionState::Disposed);
        assert!(after.effects.is_empty());
    }
}
