//! 工作区文件树模型与可渲染组件（对应 `packages/app/src/workspaces/files/`：
//! `tree-machine.ts`、`content-cache.ts`、`types.ts` 与 `model.tsx`）。
//!
//! 文件树生命周期被建模为显式状态机：[`transition_file_tree`] 是纯函数，
//! 返回新状态与副作用列表；[`FileTree`] 是挂在 GPUI 上的可渲染实体，负责把
//! 点击转换回状态机事件，真正的文件列表 I/O 由驱动层（主 agent 接线）消费。
//!
//! 子模块按职责拆分为节点类型（`node`）、内容缓存（`cache`）、状态定义（`state`）、
//! 状态机转移（`listing`）、视图选择器（`selectors`）、可见行投影（`rows`）与渲染
//! 接线（`render`）；本模块保留原有公开路径。

mod cache;
mod listing;
mod node;
mod render;
mod rows;
mod selectors;
mod state;

#[cfg(test)]
use std::collections::HashSet;

pub use cache::{
    FileContentCache, MAX_FILE_CONTENT_BYTES, MAX_FILE_CONTENT_ENTRIES, approx_bytes,
};
pub use listing::transition_file_tree;
pub use node::{
    ChangeSide, FileContent, FileEncoding, FileKind, FileNode, FileSelection, FileState,
    SelectedLineRange, selection_from_lines,
};
pub use render::{FileTree, render_file_tree};
pub use ui::side_panel::render_file_tree_header;
pub use rows::{FileTreeRow, file_tree_rows, has_root_children};
pub use selectors::{
    can_refresh_directory, directory_key, is_directory_busy, is_directory_expanded,
    is_directory_loaded, is_directory_loading, select_directory_children,
    select_directory_error, select_tree_node,
};
pub use state::{
    DIRECTORY_LIST_TIMEOUT_MS, DirectoryState, FileTreeEffect, FileTreeEvent, FileTreeState,
    FileTreeTransition, create_file_tree_state, tree_key,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> FileNode {
        FileNode::file(path, path.rsplit('/').next().unwrap_or(path))
    }

    fn directory(path: &str) -> FileNode {
        FileNode::directory(
            format!("{path}/"),
            path.rsplit('/').next().unwrap_or(path),
        )
    }

    fn replay(
        events: Vec<FileTreeEvent>,
        state: FileTreeState,
    ) -> (FileTreeState, Vec<FileTreeEffect>) {
        let mut current = state;
        let mut effects = Vec::new();
        for event in events {
            let result = transition_file_tree(current, event);
            effects.extend(result.effects);
            current = result.state;
        }
        (current, effects)
    }

    fn dir_entry<'a>(state: &'a FileTreeState, path: &str) -> Option<&'a DirectoryState> {
        match state {
            FileTreeState::Active { dirs, .. } => dirs.get(path),
            FileTreeState::Disposed => None,
        }
    }

    fn paths(state: &FileTreeState, path: &str) -> Vec<String> {
        select_directory_children(state, path)
            .into_iter()
            .map(|node| node.path.clone())
            .collect()
    }

    fn list(path: &str, attempt: u32) -> FileTreeEffect {
        FileTreeEffect::List {
            dir: path.to_string(),
            attempt,
            timeout_ms: DIRECTORY_LIST_TIMEOUT_MS,
        }
    }

    #[test]
    fn forced_reload_during_listing_runs_one_follow_up() {
        let (started, effects) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        assert_eq!(effects, vec![list("src", 1)]);

        let (queued, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
            ],
            started,
        );
        assert!(effects.is_empty());
        assert_eq!(
            dir_entry(&queued, "src"),
            Some(&DirectoryState::Loading {
                expanded: false,
                attempt: 1,
                dirty: true
            })
        );
        let again = transition_file_tree(
            queued.clone(),
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        );
        assert!(again.effects.is_empty());

        let first = transition_file_tree(
            queued,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
        );
        assert_eq!(paths(&first.state, "src"), vec!["src/a.ts"]);
        assert!(matches!(
            dir_entry(&first.state, "src"),
            Some(DirectoryState::Refreshing {
                attempt: 2,
                dirty: false,
                ..
            })
        ));
        assert_eq!(first.effects, vec![list("src", 2)]);

        let second = transition_file_tree(
            first.state,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 2,
                nodes: vec![file("src/a.ts"), file("src/b.ts")],
            },
        );
        assert_eq!(paths(&second.state, "src"), vec!["src/a.ts", "src/b.ts"]);
        assert!(matches!(
            dir_entry(&second.state, "src"),
            Some(DirectoryState::Ready { .. })
        ));
        assert!(second.effects.is_empty());
    }

    #[test]
    fn watcher_change_during_first_listing_can_reload() {
        let (loading, _) = replay(
            vec![FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            }],
            create_file_tree_state(),
        );
        assert!(can_refresh_directory(&loading, "src"));
        assert!(!can_refresh_directory(&loading, "lib"));

        let (failed, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "lib".into(),
                    force: false,
                },
                FileTreeEvent::ListFailed {
                    dir: "lib".into(),
                    attempt: 2,
                    error: "boom".into(),
                },
            ],
            loading.clone(),
        );
        assert!(!can_refresh_directory(&failed, "lib"));

        let queued = transition_file_tree(
            loading,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        );
        let loaded = transition_file_tree(
            queued.state,
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
        );
        assert_eq!(loaded.effects, vec![list("src", 2)]);
    }

    #[test]
    fn results_from_before_reset_never_land_in_new_workspace() {
        let (before, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let reset = transition_file_tree(before, FileTreeEvent::Reset).state;
        match &reset {
            FileTreeState::Active { epoch, issued, .. } => {
                assert_eq!((*epoch, *issued), (1, 1));
            }
            _ => panic!("重置后应为 active"),
        }

        let after = transition_file_tree(
            reset,
            FileTreeEvent::ListRequested {
                dir: "".into(),
                force: false,
            },
        );
        assert_eq!(after.effects, vec![list("", 2)]);

        for event in [
            FileTreeEvent::ListLoaded {
                dir: "".into(),
                attempt: 1,
                nodes: vec![file("a.ts")],
            },
            FileTreeEvent::ListFailed {
                dir: "".into(),
                attempt: 1,
                error: "gone".into(),
            },
            FileTreeEvent::ListTimedOut {
                dir: "".into(),
                attempt: 1,
            },
        ] {
            let result = transition_file_tree(after.state.clone(), event);
            assert_eq!(result.state, after.state);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn failed_reload_keeps_entries_and_failed_first_listing_reports_error() {
        let (ready, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
            ],
            create_file_tree_state(),
        );
        let (reloaded, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
                FileTreeEvent::ListFailed {
                    dir: "src".into(),
                    attempt: 2,
                    error: "boom".into(),
                },
            ],
            ready,
        );
        let entry = dir_entry(&reloaded, "src");
        assert!(is_directory_loaded(entry));
        assert!(!is_directory_loading(entry));
        assert_eq!(select_directory_error(entry), None);
        assert_eq!(paths(&reloaded, "src"), vec!["src/a.ts"]);
        assert_eq!(effects, vec![list("src", 2)]);

        let (failed, effects) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListFailed {
                    dir: "src".into(),
                    attempt: 1,
                    error: "boom".into(),
                },
            ],
            create_file_tree_state(),
        );
        assert!(!is_directory_loaded(dir_entry(&failed, "src")));
        assert_eq!(select_directory_error(dir_entry(&failed, "src")), Some("boom"));
        assert_eq!(
            effects.last(),
            Some(&FileTreeEffect::NotifyError {
                message: "boom".into()
            })
        );

        let retry = transition_file_tree(
            failed,
            FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            },
        );
        assert_eq!(retry.effects, vec![list("src", 2)]);
    }

    #[test]
    fn subdirectory_removal_or_file_replacement_drops_entries_and_state() {
        let (loaded, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts"), directory("src/sub")],
                },
                FileTreeEvent::DirExpanded {
                    dir: "src/sub".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src/sub".into(),
                    attempt: 2,
                    nodes: vec![file("src/sub/old.ts"), directory("src/sub/deep")],
                },
                FileTreeEvent::DirExpanded {
                    dir: "src/sub/deep".into(),
                    list: true,
                },
            ],
            create_file_tree_state(),
        );
        for next in [
            vec![file("src/a.ts")],
            vec![file("src/a.ts"), file("src/sub")],
        ] {
            let (refreshed, _) = replay(
                vec![
                    FileTreeEvent::ListRequested {
                        dir: "src".into(),
                        force: true,
                    },
                    FileTreeEvent::ListLoaded {
                        dir: "src".into(),
                        attempt: 4,
                        nodes: next.clone(),
                    },
                ],
                loaded.clone(),
            );
            let dirs: Vec<String> = match &refreshed {
                FileTreeState::Active { dirs, .. } => dirs.keys().cloned().collect(),
                _ => Vec::new(),
            };
            assert_eq!(dirs, vec!["".to_string(), "src".to_string()]);
            let mut expected: Vec<String> = next.iter().map(|node| node.path.clone()).collect();
            expected.sort();
            let mut actual: Vec<String> = match &refreshed {
                FileTreeState::Active { nodes, .. } => nodes.keys().cloned().collect(),
                _ => Vec::new(),
            };
            actual.sort();
            assert_eq!(actual, expected);

            let late = transition_file_tree(
                refreshed.clone(),
                FileTreeEvent::ListLoaded {
                    dir: "src/sub/deep".into(),
                    attempt: 3,
                    nodes: vec![],
                },
            );
            assert_eq!(late.state, refreshed);
            assert!(late.effects.is_empty());

            let reopened = transition_file_tree(
                refreshed,
                FileTreeEvent::DirExpanded {
                    dir: "src/sub".into(),
                    list: true,
                },
            );
            assert_eq!(reopened.effects, vec![list("src/sub", 5)]);
        }
    }

    #[test]
    fn timeout_ends_listing_and_queued_reload_runs() {
        let (loading, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let failed = transition_file_tree(
            loading.clone(),
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 1,
            },
        );
        assert_eq!(
            dir_entry(&failed.state, "src"),
            Some(&DirectoryState::Failed {
                expanded: false,
                error: None
            })
        );
        assert_eq!(
            failed.effects,
            vec![FileTreeEffect::NotifyError {
                message: String::new()
            }]
        );

        let (refreshing, _) = replay(
            vec![
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
                FileTreeEvent::ListRequested {
                    dir: "src".into(),
                    force: true,
                },
            ],
            loading,
        );
        let kept = transition_file_tree(
            refreshing.clone(),
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 2,
            },
        );
        assert_eq!(
            dir_entry(&kept.state, "src"),
            Some(&DirectoryState::Ready {
                expanded: false,
                children: vec!["src/a.ts".into()]
            })
        );
        assert!(kept.effects.is_empty());

        let queued = transition_file_tree(
            refreshing,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
        )
        .state;
        let retried = transition_file_tree(
            queued,
            FileTreeEvent::ListTimedOut {
                dir: "src".into(),
                attempt: 2,
            },
        );
        assert!(matches!(
            dir_entry(&retried.state, "src"),
            Some(DirectoryState::Refreshing {
                attempt: 3,
                dirty: false,
                ..
            })
        ));
        assert_eq!(retried.effects, vec![list("src", 3)]);
    }

    #[test]
    fn expand_and_collapse_keep_listing_and_list_only_when_asked() {
        let initial = create_file_tree_state();

        let (filtered, effects) = replay(
            vec![FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: false,
            }],
            initial.clone(),
        );
        assert_eq!(
            dir_entry(&filtered, "src"),
            Some(&DirectoryState::Idle { expanded: true })
        );
        assert!(effects.is_empty());

        let (collapsed, _) = replay(
            vec![FileTreeEvent::DirCollapsed {
                dir: "src".into(),
            }],
            initial.clone(),
        );
        assert_eq!(
            dir_entry(&collapsed, "src"),
            Some(&DirectoryState::Idle { expanded: false })
        );

        let (ready, _) = replay(
            vec![
                FileTreeEvent::DirExpanded {
                    dir: "src".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 1,
                    nodes: vec![file("src/a.ts")],
                },
                FileTreeEvent::DirCollapsed {
                    dir: "src".into(),
                },
            ],
            initial.clone(),
        );
        assert_eq!(paths(&ready, "src"), vec!["src/a.ts"]);

        let reopened = transition_file_tree(
            ready,
            FileTreeEvent::DirExpanded {
                dir: "src".into(),
                list: true,
            },
        );
        assert!(matches!(
            dir_entry(&reopened.state, "src"),
            Some(DirectoryState::Ready { expanded: true, .. })
        ));
        assert!(reopened.effects.is_empty());
        let again = transition_file_tree(
            reopened.state,
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            },
        );
        assert!(again.effects.is_empty());
    }

    #[test]
    fn untouched_tree_ignores_reset_and_disposed_ignores_everything() {
        let initial = create_file_tree_state();
        let reset = transition_file_tree(initial.clone(), FileTreeEvent::Reset);
        assert_eq!(reset.state, initial);

        let (loading, _) = replay(
            vec![FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: false,
            }],
            create_file_tree_state(),
        );
        let disposed = transition_file_tree(loading, FileTreeEvent::Disposed).state;
        assert_eq!(disposed, FileTreeState::Disposed);
        assert!(!can_refresh_directory(&disposed, "src"));

        for event in [
            FileTreeEvent::ListLoaded {
                dir: "src".into(),
                attempt: 1,
                nodes: vec![file("src/a.ts")],
            },
            FileTreeEvent::ListFailed {
                dir: "src".into(),
                attempt: 1,
                error: "boom".into(),
            },
            FileTreeEvent::ListRequested {
                dir: "src".into(),
                force: true,
            },
            FileTreeEvent::Reset,
        ] {
            let result = transition_file_tree(disposed.clone(), event);
            assert_eq!(result.state, disposed);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn rows_follow_expanded_directories_only() {
        let (state, _) = replay(
            vec![
                FileTreeEvent::ListRequested {
                    dir: "".into(),
                    force: false,
                },
                FileTreeEvent::ListLoaded {
                    dir: "".into(),
                    attempt: 1,
                    nodes: vec![directory("src"), file("README.md")],
                },
            ],
            create_file_tree_state(),
        );
        let rows = file_tree_rows(&state);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "src");
        assert!(!rows[0].expanded);

        let (expanded, _) = replay(
            vec![
                FileTreeEvent::DirExpanded {
                    dir: "src".into(),
                    list: true,
                },
                FileTreeEvent::ListLoaded {
                    dir: "src".into(),
                    attempt: 2,
                    nodes: vec![file("src/main.rs")],
                },
            ],
            state,
        );
        let rows = file_tree_rows(&expanded);
        assert_eq!(
            rows.iter().map(|r| (r.name.as_str(), r.depth)).collect::<Vec<_>>(),
            vec![("src", 0), ("main.rs", 1), ("README.md", 0)]
        );
    }

    #[test]
    fn content_cache_evicts_by_entry_cap_in_lru_order() {
        let mut cache = FileContentCache::new();
        for n in 0..41 {
            cache.touch(&format!("f-{n}"), Some(1));
        }
        assert_eq!(cache.evict(None), vec!["f-0"]);
        assert!(cache.evict(None).is_empty());
    }

    #[test]
    fn content_cache_evicts_by_byte_cap_preserving_protected() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk));
        cache.touch("b", Some(chunk));
        cache.touch("c", Some(chunk));
        let keep: HashSet<String> = ["a".to_string()].into_iter().collect();
        assert_eq!(cache.evict(Some(&keep)), vec!["b"]);
        assert!(cache.evict(Some(&keep)).is_empty());
    }

    #[test]
    fn content_cache_evicts_past_protected_paths_it_does_not_hold() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk * 2));
        cache.touch("b", Some(chunk));
        let keep: HashSet<String> = ["a", "unloaded-1", "unloaded-2"]
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(cache.evict(Some(&keep)), vec!["b"]);
    }

    #[test]
    fn content_cache_stops_after_one_pass_when_only_protected_remain_over_budget() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk * 3));
        let keep: HashSet<String> = ["a".to_string()].into_iter().collect();
        assert!(cache.evict(Some(&keep)).is_empty());
    }

    #[test]
    fn content_cache_accounts_for_overwrites_touches_removals_and_resets() {
        let chunk = 8 * 1024 * 1024;
        let mut cache = FileContentCache::new();
        cache.touch("a", Some(chunk));
        cache.touch("b", Some(chunk));
        cache.touch("a", Some(1));
        cache.touch("c", Some(chunk));
        assert!(cache.evict(None).is_empty());

        cache.touch("b", None);
        cache.touch("d", Some(chunk));
        assert_eq!(cache.evict(None), vec!["a", "c"]);

        cache.remove("b");
        cache.touch("e", Some(chunk));
        assert!(cache.evict(None).is_empty());

        cache.reset();
        cache.touch("f", Some(chunk));
        cache.touch("g", Some(chunk));
        assert!(cache.evict(None).is_empty());
    }

    #[test]
    fn content_cache_keeps_each_provider_separate() {
        let chunk = 8 * 1024 * 1024;
        let mut first = FileContentCache::new();
        let mut second = FileContentCache::new();
        first.touch("a", Some(chunk));
        first.touch("b", Some(chunk));
        second.touch("x", Some(chunk));
        second.reset();
        first.touch("c", Some(chunk));
        assert_eq!(first.evict(None), vec!["a"]);
        assert!(second.evict(None).is_empty());
    }

    #[test]
    fn approx_bytes_matches_text_and_base64_budget() {
        let mut content = FileContent::text("hello");
        assert_eq!(approx_bytes(&content), 10);
        content.encoding = FileEncoding::Base64;
        content.diff_chars = 3;
        content.patch_chars = 2;
        assert_eq!(approx_bytes(&content), 5 + 10);
        content.bytes_len = Some(100);
        assert_eq!(approx_bytes(&content), 110);
    }

    #[test]
    fn selection_from_lines_normalizes_reverse_range() {
        let selection = selection_from_lines(SelectedLineRange {
            start: 12,
            end: 4,
            side: None,
            end_side: None,
        });
        assert_eq!(
            selection,
            FileSelection {
                start_line: 4,
                end_line: 12,
                start_char: 0,
                end_char: 0
            }
        );
    }
}
