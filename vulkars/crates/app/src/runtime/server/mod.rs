//! 服务器连接、列表解析、健康检查状态机与插件服务器状态机。
//!
//! 对应 Electron 侧：
//! - `packages/app/src/runtime/server/registry.tsx`
//! - `packages/app/src/runtime/server/persistence.ts`
//! - `packages/app/src/runtime/server/health-machine.ts`
//! - `packages/app/src/runtime/server/plugin-machine.ts`
//!
//! 状态机保持纯函数：不读写时钟、不发请求，只返回下一状态与效果列表。
//! 真正的 HTTP 探测由 [`check_server_health`] 驱动。

mod connection;
mod health;
mod key;
pub mod launch;
mod plugin;
mod registry;

#[allow(unused_imports)]
pub(crate) use std::collections::BTreeMap;

pub use connection::{
    builtin, can_remove_server, local, loopback_origin, normalize_server_url,
    resolve_server_list, resolve_visible_servers, server_label, server_name,
    PluginServerStatus, PluginStage, ServerConnection, ServerHttpBase,
    ServerLabelCurrent,
};
pub use health::{
    can_use_server, check_server_health, create_server_health_state,
    endpoint_credentials, is_server_failed, is_server_healthy,
    is_server_incompatible, is_server_unauthorized,
    select_server_health, select_server_health_rank,
    select_server_health_record, select_server_hostname,
    select_server_indicator, select_server_version, transition_server_health,
    RetryWaiter, ServerEndpoint, ServerHealth, ServerHealthEffect,
    ServerHealthEvent, ServerHealthInput, ServerHealthSlot, ServerHealthState,
    ServerHealthTransition, ServerIndicator, ServerProbe, ServerProbeResult,
    SERVER_HEALTH_POLL_MS,
};
#[allow(unused_imports)]
pub(crate) use health::unchanged;
pub use key::ServerKey;
pub use plugin::{
    can_authenticate_plugin_server, create_plugin_server_state,
    select_plugin_status, transition_plugin_server, PluginEntrySnapshot,
    PluginEntryState, PluginServerEffect, PluginServerEvent, PluginServerState,
    PluginServerTransition, ReportedStage, PLUGIN_CONNECT_TIMEOUT_MS,
};
pub use registry::{ServerRegistry, ServerState, StoredProject};

#[cfg(test)]
mod tests {
    use super::*;

    fn key(name: &str) -> ServerKey {
        ServerKey::new(format!("http://{name}"))
    }

    fn endpoint_input(
        name: &str,
        password: Option<&str>,
        managed: bool,
    ) -> ServerHealthInput {
        ServerHealthInput::Endpoint {
            key: key(name),
            http: ServerHttpBase::with_password(
                format!("http://{name}"),
                password.map(str::to_owned),
            ),
            managed,
        }
    }

    fn staged_input(
        name: &str,
        stage: PluginStage,
    ) -> ServerHealthInput {
        ServerHealthInput::Staged {
            key: key(name),
            stage,
        }
    }

    fn synced_inputs(
        inputs: Vec<ServerHealthInput>,
    ) -> ServerHealthEvent {
        ServerHealthEvent::ServersSynced { servers: inputs }
    }

    fn probes(effects: &[ServerHealthEffect]) -> Vec<String> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                ServerHealthEffect::Probe { key, attempt, .. } => {
                    Some(format!("{key} #{attempt}"))
                }
                _ => None,
            })
            .collect()
    }

    fn health_of<'a>(
        record: &'a BTreeMap<ServerKey, ServerHealth>,
        name: &str,
    ) -> &'a ServerHealth {
        record.get(&key(name)).expect("server health")
    }

    fn http_conn(url: &str, password: Option<&str>) -> ServerConnection {
        ServerConnection::Http {
            http: ServerHttpBase::with_password(
                url,
                password.map(str::to_owned),
            ),
            auth_token: None,
            display_name: None,
            label: None,
        }
    }

    fn sidecar_conn() -> ServerConnection {
        ServerConnection::Sidecar {
            variant: "base".to_owned(),
            http: ServerHttpBase::new("http://127.0.0.1:4096"),
            display_name: None,
            label: None,
        }
    }

    #[test]
    fn normalize_url_trims_and_adds_protocol() {
        assert_eq!(normalize_server_url("  "), None);
        assert_eq!(
            normalize_server_url(" localhost:4096/ "),
            Some("http://localhost:4096".to_owned())
        );
        assert_eq!(
            normalize_server_url("https://example.test///"),
            Some("https://example.test".to_owned())
        );
    }

    #[test]
    fn loopback_origin_matches_local_servers() {
        let own = "http://127.0.0.1:28894";
        let http_local = http_conn("http://localhost:28894", None);
        assert!(local(Some(&http_local), Some(own)));
        let ipv6 = http_conn("http://[::1]:28894", None);
        assert!(local(Some(&ipv6), Some(own)));
        let other_port = http_conn("http://localhost:4096", None);
        assert!(!local(Some(&other_port), Some(own)));
        assert!(!local(Some(&other_port), None));
        let remote = http_conn("https://server.example.test", None);
        assert!(!local(Some(&remote), Some(own)));
        let sidecar = sidecar_conn();
        assert!(local(Some(&sidecar), None));
        assert_eq!(
            loopback_origin("https://localhost"),
            Some("https://127.0.0.1:443".to_owned())
        );
        assert_eq!(loopback_origin("not a url"), None);
    }

    #[test]
    fn labels_prefer_display_name_then_hostname_or_address() {
        let sidecar = sidecar_conn();
        let remote = http_conn("https://apollo.example.test:4096/", None);
        let current = ServerLabelCurrent {
            hostname: Some("hailmary".to_owned()),
            fallback: "本机".to_owned(),
        };
        assert_eq!(server_label(&sidecar, Some(&current)), "hailmary");
        let fallback = ServerLabelCurrent {
            hostname: None,
            fallback: "本机".to_owned(),
        };
        assert_eq!(server_label(&sidecar, Some(&fallback)), "本机");
        assert_eq!(
            server_label(&remote, None),
            "apollo.example.test:4096"
        );
    }

    #[test]
    fn server_list_merging_preserves_password_and_overrides_with_props() {
        let url = "https://server.example.test";
        let stored = vec![http_conn(url, None)];
        let props = vec![ServerConnection::Http {
            http: ServerHttpBase::with_password(
                url,
                Some("secret".to_owned()),
            ),
            auth_token: Some(true),
            display_name: None,
            label: None,
        }];
        let merged = resolve_server_list(&props, &stored);
        assert_eq!(merged.len(), 1);
        match &merged[0] {
            ServerConnection::Http {
                http, auth_token, ..
            } => {
                assert_eq!(http.password.as_deref(), Some("secret"));
                assert_eq!(*auth_token, Some(true));
            }
            _ => panic!("expected http server"),
        }
        assert_eq!(merged[0].key().as_str(), url);

        let stored_pw = vec![http_conn(url, Some("saved"))];
        let bare = vec![http_conn(url, None)];
        let kept = resolve_server_list(&bare, &stored_pw);
        assert_eq!(
            kept[0].http().and_then(|http| http.password.as_deref()),
            Some("saved")
        );
    }

    #[test]
    fn removed_and_hidden_servers_keep_one_visible() {
        let sidecar = sidecar_conn();
        let remote = http_conn("https://apollo.example.test", None);
        let other = http_conn("https://zeus.example.test", None);
        let mut hidden = BTreeMap::new();
        hidden.insert(remote.key().into_string(), true);
        hidden.insert(other.key().into_string(), true);

        let servers = vec![remote.clone(), other.clone()];
        let visible = resolve_visible_servers(&servers, &hidden);
        assert_eq!(visible, vec![remote.clone()]);

        let with_sidecar = vec![other.clone(), sidecar.clone()];
        let mut hidden_all = BTreeMap::new();
        hidden_all.insert(other.key().into_string(), true);
        hidden_all.insert(sidecar.key().into_string(), true);
        let visible =
            resolve_visible_servers(&with_sidecar, &hidden_all);
        assert_eq!(visible, vec![sidecar.clone()]);

        let stored = vec![remote.clone(), other.clone()];
        let provided = vec![remote.clone()];
        assert!(!can_remove_server(
            &remote.key(),
            &provided,
            &stored
        ));
        assert!(can_remove_server(&other.key(), &provided, &stored));
        assert!(provided.iter().all(|conn| {
            can_remove_server(&conn.key(), &provided, &stored) == false
        }));
    }

    #[test]
    fn registry_adds_normalized_url_and_removes_server() {
        let mut registry =
            ServerRegistry::from_state(ServerState::default());
        let added = registry
            .add_http(http_conn(" localhost:4096/ ", None))
            .expect("added server");
        assert_eq!(
            added.http().map(|http| http.url.as_str()),
            Some("http://localhost:4096")
        );
        assert_eq!(registry.state.list.len(), 1);
        let key = ServerKey::new("http://localhost:4096");
        registry.remove(&key, &[]);
        assert!(registry.state.list.is_empty());
    }

    #[test]
    fn sidecar_key_is_stable_and_sole_server_cannot_hide() {
        let sidecar = sidecar_conn();
        assert_eq!(sidecar.key().as_str(), "sidecar");
        let mut registry = ServerRegistry::default();
        let key = sidecar.key();
        registry.set_hidden(&key, true, &[sidecar.clone()]);
        assert!(!registry
            .state
            .hidden
            .get("sidecar")
            .copied()
            .unwrap_or(false));
        let remote = http_conn("https://apollo.example.test", None);
        let servers = vec![sidecar.clone(), remote.clone()];
        registry.set_hidden(&sidecar.key(), true, &servers);
        assert_eq!(registry.visible_servers(&servers), vec![remote.clone()]);
        registry.set_hidden(&remote.key(), true, &servers);
        assert_eq!(registry.visible_servers(&servers), vec![sidecar]);
    }

    #[test]
    fn slow_server_answer_never_reverts_a_newer_one() {
        let transition = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![
                endpoint_input("fast", None, false),
                endpoint_input("slow", None, false),
            ]),
        );
        assert_eq!(
            probes(&transition.effects),
            vec!["http://fast #1", "http://slow #1"]
        );
        let answered = transition_server_health(
            transition.state,
            ServerHealthEvent::ProbeSettled {
                key: key("fast"),
                attempt: 1,
                result: ServerProbeResult::Unreachable,
            },
        );
        let polled = transition_server_health(
            answered.state,
            ServerHealthEvent::PollDue,
        );
        assert_eq!(probes(&polled.effects), vec!["http://fast #2"]);
        let fast = transition_server_health(
            polled.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("fast"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        let end = transition_server_health(
            fast.state,
            ServerHealthEvent::ProbeSettled {
                key: key("slow"),
                attempt: 1,
                result: ServerProbeResult::Unreachable,
            },
        );
        let record = select_server_health_record(&end.state);
        assert_eq!(
            health_of(&record, "fast"),
            &ServerHealth::Healthy {
                version: None,
                hostname: None,
            }
        );
        assert_eq!(
            health_of(&record, "slow"),
            &ServerHealth::Unreachable
        );
    }

    #[test]
    fn stale_attempt_never_reaches_listeners() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![endpoint_input(
                "s",
                Some("pw1"),
                false,
            )]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 1 },
        );
        assert_eq!(probes(&retried.effects), vec!["http://s #2"]);
        let current = transition_server_health(
            retried.state,
            ServerHealthEvent::ProbeSettled {
                key: key("s"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert_eq!(
            current.effects,
            vec![
                ServerHealthEffect::NotifyProbe {
                    probe: ServerProbe {
                        key: key("s"),
                        auth: "http://s\npw1".to_owned(),
                        result: ServerProbeResult::Healthy {
                            version: None,
                            hostname: None,
                        },
                    },
                },
                ServerHealthEffect::WaitersResolve { waiter_ids: vec![1] },
            ]
        );
        let late = transition_server_health(
            current.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("s"),
                attempt: 1,
                result: ServerProbeResult::Unauthorized,
            },
        );
        assert_eq!(late, unchanged(current.state));
    }

    #[test]
    fn staged_servers_map_stage_to_health_and_skip_probing() {
        let stages = [
            (PluginStage::Stopped, ServerHealth::Stopped),
            (PluginStage::Starting, ServerHealth::Starting),
            (PluginStage::Auth, ServerHealth::Auth),
            (PluginStage::Failed, ServerHealth::Unreachable),
            (PluginStage::Incompatible, ServerHealth::Incompatible),
        ];
        for (stage, expected) in stages {
            let transition = transition_server_health(
                create_server_health_state(),
                synced_inputs(vec![staged_input("ssh", stage)]),
            );
            assert!(probes(&transition.effects).is_empty());
            let record = select_server_health_record(&transition.state);
            assert_eq!(health_of(&record, "ssh"), &expected);
            assert!(!can_use_server(Some(&expected)));
        }
    }

    #[test]
    fn poll_runs_only_while_a_server_has_an_endpoint() {
        let listed = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![staged_input("ssh", PluginStage::Auth)]),
        );
        assert!(listed.effects.is_empty());
        let ready = transition_server_health(
            listed.state,
            synced_inputs(vec![endpoint_input("ssh", None, false)]),
        );
        assert!(ready.effects.contains(&ServerHealthEffect::TimerStart {
            interval_ms: SERVER_HEALTH_POLL_MS,
        }));
        let stopped = transition_server_health(
            ready.state,
            synced_inputs(Vec::new()),
        );
        assert_eq!(stopped.effects, vec![ServerHealthEffect::TimerStop]);
    }

    #[test]
    fn retry_resolves_after_every_target_answers_or_leaves() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![
                endpoint_input("a", None, false),
                endpoint_input("b", None, false),
                staged_input("ssh", PluginStage::Auth),
            ]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 7 },
        );
        assert_eq!(
            probes(&retried.effects),
            vec!["http://a #2", "http://b #2"]
        );
        let stale = transition_server_health(
            retried.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("b"),
                attempt: 1,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert_eq!(stale.state, retried.state);
        let partial = transition_server_health(
            retried.state,
            ServerHealthEvent::ProbeSettled {
                key: key("a"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert!(!partial.effects.iter().any(|effect| matches!(
            effect,
            ServerHealthEffect::WaitersResolve { .. }
        )));
        let done = transition_server_health(
            partial.state,
            ServerHealthEvent::ProbeSettled {
                key: key("b"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert!(done.effects.contains(
            &ServerHealthEffect::WaitersResolve { waiter_ids: vec![7] }
        ));
        assert!(done.state.waiters.is_empty());
    }

    #[test]
    fn retry_without_probeable_server_resolves_at_once() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![staged_input("ssh", PluginStage::Auth)]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 3 },
        );
        assert_eq!(
            retried.effects,
            vec![ServerHealthEffect::WaitersResolve { waiter_ids: vec![3] }]
        );
    }

    #[test]
    fn dispose_stops_poll_and_releases_waiters() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![endpoint_input("a", None, false)]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 9 },
        );
        let disposed = transition_server_health(
            retried.state,
            ServerHealthEvent::Disposed,
        );
        assert_eq!(
            disposed.effects,
            vec![
                ServerHealthEffect::TimerStop,
                ServerHealthEffect::WaitersResolve { waiter_ids: vec![9] },
            ]
        );
        assert_eq!(disposed.state, create_server_health_state());
    }

    #[test]
    fn health_selectors_classify_states() {
        let checking = ServerHealth::Checking { managed: true };
        assert!(can_use_server(Some(&checking)));
        assert!(!is_server_failed(Some(&checking)));
        assert_eq!(
            select_server_indicator(Some(&checking)),
            ServerIndicator::Connecting
        );
        assert_eq!(
            select_server_indicator(Some(&ServerHealth::Checking {
                managed: false,
            })),
            ServerIndicator::Unknown
        );
        assert_eq!(
            select_server_indicator(Some(&ServerHealth::Unauthorized)),
            ServerIndicator::Auth
        );
        let healthy = ServerHealth::Healthy {
            version: Some("2.0.0".to_owned()),
            hostname: Some("box".to_owned()),
        };
        assert_eq!(select_server_health_rank(Some(&healthy)), 0);
        assert_eq!(
            select_server_version(Some(&healthy)),
            Some("2.0.0")
        );
        assert_eq!(
            select_server_hostname(Some(&healthy)),
            Some("box")
        );
        assert_eq!(
            select_server_health_rank(Some(&ServerHealth::Unreachable)),
            2
        );
        assert_eq!(select_server_health_rank(None), 1);
    }

    fn snapshot(
        state: PluginEntryState,
        url: Option<&str>,
    ) -> PluginEntrySnapshot {
        PluginEntrySnapshot {
            state,
            http: url.map(|url| ServerHttpBase::new(url)),
        }
    }

    #[test]
    fn plugin_ready_without_http_reads_as_failed() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Ready,
            None,
        ));
        assert_eq!(
            state,
            PluginServerState::Stage {
                status: PluginStage::Failed,
                attempt: 0,
            }
        );
        assert_eq!(
            select_plugin_status(&state),
            PluginServerStatus::Failed
        );
    }

    #[test]
    fn plugin_authenticate_waits_for_ready_and_notifies_back() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        assert!(can_authenticate_plugin_server(&state));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: Some(11),
            },
        );
        assert_eq!(
            started.effects,
            vec![PluginServerEffect::Connect {
                attempt: 1,
                timeout_ms: PLUGIN_CONNECT_TIMEOUT_MS,
            }]
        );
        let joined = transition_plugin_server(
            started.state.clone(),
            PluginServerEvent::Authenticate {
                on_connected: Some(12),
            },
        );
        assert!(joined.effects.is_empty());

        let failed = transition_plugin_server(
            joined.state,
            PluginServerEvent::ConnectSettled {
                attempt: 1,
                ready: false,
            },
        );
        assert_eq!(
            failed.state,
            PluginServerState::Stage {
                status: PluginStage::Auth,
                attempt: 1,
            }
        );
        assert_eq!(failed.effects, vec![PluginServerEffect::TimeoutCancel]);

        let ready = transition_plugin_server(
            started.state,
            PluginServerEvent::EntryUpdated {
                entry: snapshot(
                    PluginEntryState::Ready,
                    Some("http://127.0.0.1:4096"),
                ),
            },
        );
        assert_eq!(
            ready.effects,
            vec![
                PluginServerEffect::TimeoutCancel,
                PluginServerEffect::NotifyConnected { callbacks: vec![11] },
            ]
        );
        assert_eq!(
            select_plugin_status(&ready.state),
            PluginServerStatus::Ready {
                http: ServerHttpBase::new("http://127.0.0.1:4096"),
            }
        );
    }

    #[test]
    fn plugin_timeout_returns_to_reported_stage() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: None,
            },
        );
        let timed_out = transition_plugin_server(
            started.state,
            PluginServerEvent::ConnectTimedOut { attempt: 1 },
        );
        assert_eq!(
            timed_out.state,
            PluginServerState::Stage {
                status: PluginStage::Auth,
                attempt: 1,
            }
        );
        assert!(timed_out.effects.is_empty());
    }

    #[test]
    fn plugin_dispose_stops_and_cancels_sign_in() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: None,
            },
        );
        let disposed = transition_plugin_server(
            started.state,
            PluginServerEvent::Disposed,
        );
        assert_eq!(
            disposed.state,
            PluginServerState::Stage {
                status: PluginStage::Stopped,
                attempt: 1,
            }
        );
        assert_eq!(
            disposed.effects,
            vec![PluginServerEffect::TimeoutCancel]
        );
    }
}
