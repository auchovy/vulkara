//! 服务器连接状态机、配对链接解析、mixed content 判定与连接对话框
//! （对应 `packages/app/src/servers/connect/*`）。

use crate::servers::registry::{ServerHttp, ServerHttpBase};

mod dialog;
mod error;
mod link;
mod machine;
mod state;
mod view;

pub use dialog::ServerConnectDialog;
pub use error::{
    ServerConnectErrorContext, ServerConnectSurface, format_server_connect_error,
    server_connect_error_field, server_connect_error_key,
};
pub use link::{
    PairingLink, bare_server_address, is_mixed_content, legacy_pairing_link, pairing_link,
};
pub use machine::transition_server_connect;
pub use state::{
    ConnectMethod, SERVER_CONNECT_TIMEOUT_MS, ServerConnectDraft, ServerConnectEffect,
    ServerConnectError, ServerConnectEvent, ServerConnectField, ServerConnectForm,
    ServerConnectState, ServerConnectStatus, ServerConnectTarget, ServerConnectTransition,
    ServerOriginal, ServerSaveAction, create_server_connect_state,
};
pub use view::{ServerConnectView, select_server_connect_view};

/// 字段枚举到 ui 视觉字段标识的映射。
pub(crate) fn field_kind(field: ServerConnectField) -> ui::servers::connect::FieldKind {
    use ui::servers::connect::FieldKind;

    match field {
        ServerConnectField::Link => FieldKind::Link,
        ServerConnectField::Url => FieldKind::Url,
        ServerConnectField::Name => FieldKind::Name,
        ServerConnectField::Password => FieldKind::Password,
    }
}

/// ui 视觉字段标识回到字段枚举。
pub(crate) fn server_field(kind: ui::servers::connect::FieldKind) -> ServerConnectField {
    use ui::servers::connect::FieldKind;

    match kind {
        FieldKind::Link => ServerConnectField::Link,
        FieldKind::Url => ServerConnectField::Url,
        FieldKind::Name => ServerConnectField::Name,
        FieldKind::Password => ServerConnectField::Password,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::servers::registry::ServerConnection;

    fn original() -> ServerOriginal {
        ServerOriginal {
            url: "http://old:4096".to_string(),
            display_name: None,
            password: None,
            unauthorized: false,
        }
    }

    fn edit() -> ServerConnectTarget {
        ServerConnectTarget::Edit {
            original: original(),
        }
    }

    fn field(field: ServerConnectField, value: &str) -> ServerConnectEvent {
        ServerConnectEvent::FieldChanged {
            field,
            value: value.to_string(),
        }
    }

    fn password() -> ServerConnectEvent {
        ServerConnectEvent::MethodChanged {
            method: ConnectMethod::Password,
        }
    }

    fn submitted() -> ServerConnectEvent {
        ServerConnectEvent::Submitted
    }

    fn succeeded(attempt: u32, url: &str, secret: Option<&str>) -> ServerConnectEvent {
        ServerConnectEvent::SubmitSucceeded {
            attempt,
            http: ServerHttpBase {
                url: url.to_string(),
                password: secret.map(str::to_string),
            },
        }
    }

    fn context() -> ServerConnectErrorContext<'static> {
        ServerConnectErrorContext {
            surface: ServerConnectSurface::Dialog,
            page_href: None,
        }
    }

    fn replay(
        target: ServerConnectTarget,
        events: Vec<ServerConnectEvent>,
    ) -> (ServerConnectState, Vec<ServerConnectEffect>) {
        let mut state = create_server_connect_state(target);
        let mut effects = Vec::new();

        for event in events {
            let transition = transition_server_connect(&state, event);
            state = transition.state;
            effects.extend(transition.effects);
        }

        (state, effects)
    }

    fn error_key(state: &ServerConnectState) -> Option<&'static str> {
        state
            .error()
            .and_then(|error| server_connect_error_key(error, &context(), state.draft().method))
    }

    // -----------------------------------------------------------------------
    // 配对链接与地址解析
    // -----------------------------------------------------------------------

    #[test]
    fn reads_pairing_link_and_qr_payloads() {
        assert_eq!(
            pairing_link(" http://192.168.1.2:49374/auth/connect/abc_DEF-123 "),
            Some(PairingLink {
                urls: vec!["http://192.168.1.2:49374".to_string()],
                code: "abc_DEF-123".to_string(),
            })
        );
        assert_eq!(
            pairing_link(
                r#"{"code":"abc_DEF-123","urls":["http://192.168.1.2:49374","http://100.64.0.3:49374"]}"#
            ),
            Some(PairingLink {
                urls: vec![
                    "http://192.168.1.2:49374".to_string(),
                    "http://100.64.0.3:49374".to_string(),
                ],
                code: "abc_DEF-123".to_string(),
            })
        );
        assert_eq!(
            pairing_link(
                r#"{"urls":["http://192.168.1.2:49374","http://192.168.1.2:49374"],"code":"abc"}"#
            ),
            Some(PairingLink {
                urls: vec!["http://192.168.1.2:49374".to_string()],
                code: "abc".to_string(),
            })
        );
    }

    #[test]
    fn rejects_other_urls_and_malformed_payloads() {
        assert!(pairing_link("http://192.168.1.2:49374/auth/connect/").is_none());
        assert!(pairing_link("http://192.168.1.2:49374/auth/connect/abc/extra").is_none());
        assert!(pairing_link("http://192.168.1.2:49374/connect#abc").is_none());
        assert!(pairing_link("vulkara-ios://auth/connect/abc").is_none());
        assert!(pairing_link("192.168.1.2:49374").is_none());

        assert!(pairing_link(r#"{"code":"abc","urls":[]}"#).is_none());
        assert!(pairing_link(r#"{"code":"a/b","urls":["http://192.168.1.2:49374"]}"#).is_none());
        assert!(pairing_link(r#"{"code":"abc","urls":["vulkara-ios://host"]}"#).is_none());
        assert!(pairing_link(r#"{"urls":["http://192.168.1.2:49374"]}"#).is_none());
        assert!(pairing_link("{not json").is_none());
    }

    #[test]
    fn bare_server_address_requires_host_without_path() {
        assert_eq!(
            bare_server_address("192.168.1.2:4096"),
            Some("http://192.168.1.2:4096".to_string())
        );
        assert_eq!(
            bare_server_address("https://vulkara.example.com/"),
            Some("https://vulkara.example.com".to_string())
        );
        assert_eq!(
            bare_server_address("localhost"),
            Some("http://localhost".to_string())
        );
        assert_eq!(
            bare_server_address("devbox:4096"),
            Some("http://devbox:4096".to_string())
        );
        assert_eq!(
            bare_server_address("[::1]:4096"),
            Some("http://[::1]:4096".to_string())
        );
        assert!(bare_server_address("abc_DEF-123").is_none());
        assert!(bare_server_address("http://192.168.1.2:4096/auth/connect/").is_none());
        assert!(bare_server_address("http://192.168.1.2:4096/connect").is_none());
    }

    #[test]
    fn recognizes_legacy_credential_links() {
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect#eyJ1c2VybmFtZSI6Im9wZW5jb2RlIn0"
        ));
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect?data=eyJ1c2VybmFtZSI6Im9wZW5jb2RlIn0"
        ));
        assert!(!legacy_pairing_link("http://192.168.1.2:49374/connect"));
        assert!(!legacy_pairing_link(
            "http://192.168.1.2:49374/auth/connect/abc"
        ));
        assert!(legacy_pairing_link(
            "http://192.168.1.2:49374/connect?data"
        ));
    }

    #[test]
    fn detects_mixed_content_only_for_remote_http_from_https() {
        assert!(is_mixed_content("https://vulk.auchovy.com/", "http://192.168.1.2:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://127.0.0.1:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://localhost:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://dev.localhost:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "http://[::1]:4096"));
        assert!(!is_mixed_content("http://vulk.auchovy.com/", "http://192.168.1.2:4096"));
        assert!(!is_mixed_content("https://vulk.auchovy.com/", "https://192.168.1.2:4096"));
    }

    // -----------------------------------------------------------------------
    // 状态机
    // -----------------------------------------------------------------------

    #[test]
    fn invalid_addresses_keep_the_dialog_open_and_explain_the_address() {
        let cases = [
            (
                ServerConnectTarget::Add,
                vec![password(), submitted()],
            ),
            (
                edit(),
                vec![field(ServerConnectField::Url, ""), submitted()],
            ),
            (
                ServerConnectTarget::Add,
                vec![
                    password(),
                    field(ServerConnectField::Url, "ftp://host"),
                    submitted(),
                ],
            ),
            (
                ServerConnectTarget::Add,
                vec![
                    password(),
                    field(ServerConnectField::Url, "http://u:p@host"),
                    submitted(),
                ],
            ),
        ];

        for (target, events) in cases {
            let (state, effects) = replay(target, events);

            assert_eq!(state.status(), ServerConnectStatus::Editing);
            assert_eq!(state.error(), Some(&ServerConnectError::AddressInvalid));
            assert!(effects.is_empty());
            assert_eq!(error_key(&state), Some("server.connect.address.invalid"));
            assert_eq!(
                select_server_connect_view(&state, &context()).error.as_deref(),
                Some("请输入有效的 HTTP 或 HTTPS 服务器地址。")
            );
        }
    }

    #[test]
    fn saving_closes_the_dialog_once_and_emits_expected_effects() {
        let cases = [
            (
                ServerConnectTarget::Add,
                ServerSaveAction::Add {
                    connection: ServerHttp {
                        display_name: Some("Remote".to_string()),
                        label: None,
                        http: ServerHttpBase::new("http://new:4096"),
                    },
                },
            ),
            (
                edit(),
                ServerSaveAction::Replace {
                    original_url: "http://old:4096".to_string(),
                    connection: ServerHttp {
                        display_name: Some("Remote".to_string()),
                        label: None,
                        http: ServerHttpBase::new("http://new:4096"),
                    },
                },
            ),
        ];

        for (target, action) in cases {
            let connection = match &action {
                ServerSaveAction::Connect { .. } => unreachable!(),
                ServerSaveAction::Add { connection }
                | ServerSaveAction::Replace { connection, .. } => connection.clone(),
            };
            let (state, effects) = replay(
                target,
                vec![
                    password(),
                    field(ServerConnectField::Url, "new:4096"),
                    field(ServerConnectField::Name, " Remote "),
                    submitted(),
                    succeeded(1, "http://new:4096", None),
                ],
            );

            assert_eq!(state.status(), ServerConnectStatus::Closed);
            assert_eq!(
                effects[2..].to_vec(),
                vec![
                    ServerConnectEffect::TimerStop,
                    ServerConnectEffect::Save { action },
                    ServerConnectEffect::Close {
                        saved: Some(connection),
                    },
                ]
            );

            let closed = state.clone();

            for event in [
                ServerConnectEvent::OriginalSynced { original: None },
                ServerConnectEvent::Disposed,
            ] {
                let after = transition_server_connect(&state, event);
                assert_eq!(after.state, closed);
                assert!(after.effects.is_empty());
            }
        }
    }

    #[test]
    fn scan_cannot_start_or_land_while_submit_runs() {
        let (submitting, _) = replay(
            ServerConnectTarget::Add,
            vec![
                field(
                    ServerConnectField::Link,
                    "http://192.168.1.2:4096/auth/connect/abc",
                ),
                submitted(),
            ],
        );
        assert_eq!(submitting.status(), ServerConnectStatus::Submitting);

        let overlapping = [
            ServerConnectEvent::ScanStarted,
            ServerConnectEvent::ScanCompleted {
                link: "http://10.0.0.2:4096/auth/connect/xyz".to_string(),
            },
            submitted(),
            field(ServerConnectField::Link, "other"),
        ];

        for event in overlapping {
            let result = transition_server_connect(&submitting, event);
            assert_eq!(result.state, submitting);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn scanned_link_submits_once() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                ServerConnectEvent::ScanStarted,
                ServerConnectEvent::ScanCompleted {
                    link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
                },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Submitting);
        assert_eq!(state.attempt(), 1);
        assert_eq!(
            effects,
            vec![
                ServerConnectEffect::ConnectLink {
                    attempt: 1,
                    link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
                    preferred_url: None,
                    fallback_url: "http://192.168.1.2:4096".to_string(),
                },
                ServerConnectEffect::TimerStart {
                    attempt: 1,
                    timeout_ms: SERVER_CONNECT_TIMEOUT_MS,
                },
            ]
        );

        let again = transition_server_connect(
            &state,
            ServerConnectEvent::ScanCompleted {
                link: "http://192.168.1.2:4096/auth/connect/abc".to_string(),
            },
        );
        assert_eq!(again.state, state);
        assert!(again.effects.is_empty());
    }

    #[test]
    fn cancelled_scan_returns_to_form_with_values() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                field(ServerConnectField::Name, "Remote"),
                ServerConnectEvent::ScanStarted,
                ServerConnectEvent::ScanCancelled,
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(state.draft().name, "Remote");
        assert!(effects.is_empty());
    }

    #[test]
    fn result_after_dispose_saves_nothing() {
        let (disposed, effects) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::Disposed,
            ],
        );

        assert_eq!(disposed.status(), ServerConnectStatus::Closed);
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));

        let late = transition_server_connect(&disposed, succeeded(1, "http://new:4096", None));
        assert_eq!(late.state, disposed);
        assert!(late.effects.is_empty());
    }

    #[test]
    fn server_address_in_link_field_moves_to_password_form() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                field(ServerConnectField::Link, "192.168.1.2:4096"),
                submitted(),
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(state.error(), None);
        assert_eq!(state.draft().method, ConnectMethod::Password);
        assert_eq!(state.draft().link, "");
        assert_eq!(state.draft().url, "http://192.168.1.2:4096");
        assert!(effects.is_empty());
    }

    #[test]
    fn pairing_link_in_address_field_still_pairs_at_edited_address_first() {
        let (state, effects) = replay(
            edit(),
            vec![
                field(
                    ServerConnectField::Url,
                    "http://192.168.1.2:4096/auth/connect/abc_123",
                ),
                submitted(),
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Submitting);
        assert_eq!(
            effects.first(),
            Some(&ServerConnectEffect::ConnectLink {
                attempt: 1,
                link: "http://192.168.1.2:4096/auth/connect/abc_123".to_string(),
                preferred_url: Some("http://old:4096".to_string()),
                fallback_url: "http://old:4096".to_string(),
            })
        );
    }

    #[test]
    fn legacy_link_in_either_field_asks_for_a_new_one() {
        for events in [
            vec![
                field(
                    ServerConnectField::Link,
                    "http://host:4096/connect#secret",
                ),
                submitted(),
            ],
            vec![
                password(),
                field(
                    ServerConnectField::Url,
                    "http://host:4096/connect#secret",
                ),
                submitted(),
            ],
        ] {
            let (state, effects) = replay(ServerConnectTarget::Add, events);

            assert_eq!(state.status(), ServerConnectStatus::Editing);
            assert_eq!(state.error(), Some(&ServerConnectError::LinkLegacy));
            assert!(effects.is_empty());
        }
    }

    #[test]
    fn invalid_link_explains_itself_and_editing_clears_the_error() {
        let (invalid, _) = replay(
            ServerConnectTarget::Add,
            vec![field(ServerConnectField::Link, "not a link"), submitted()],
        );
        assert_eq!(invalid.error(), Some(&ServerConnectError::LinkInvalid));

        let retyped = transition_server_connect(
            &invalid,
            field(ServerConnectField::Link, "not a link"),
        );
        assert_eq!(retyped.state.status(), ServerConnectStatus::Editing);
        assert_eq!(retyped.state.error(), None);

        let switched = transition_server_connect(&invalid, password());
        assert_eq!(switched.state.error(), None);

        let (clean, _) = replay(
            ServerConnectTarget::Add,
            vec![field(ServerConnectField::Link, "x")],
        );
        let unchanged = transition_server_connect(
            &clean,
            field(ServerConnectField::Link, "x"),
        );
        assert_eq!(unchanged.state, clean);
        assert!(unchanged.effects.is_empty());
    }

    #[test]
    fn unchanged_edit_closes_without_saving() {
        let target = ServerConnectTarget::Edit {
            original: ServerOriginal {
                display_name: Some("Remote".to_string()),
                password: Some("secret".to_string()),
                ..original()
            },
        };
        let (state, effects) = replay(
            target,
            vec![field(ServerConnectField::Name, " Remote "), submitted()],
        );

        assert_eq!(state.status(), ServerConnectStatus::Closed);
        assert_eq!(
            effects,
            vec![ServerConnectEffect::Close { saved: None }]
        );
    }

    #[test]
    fn unchanged_edit_of_signed_out_server_checks_credentials_again() {
        let target = ServerConnectTarget::Edit {
            original: ServerOriginal {
                password: Some("secret".to_string()),
                unauthorized: true,
                ..original()
            },
        };
        let (state, effects) = replay(target, vec![password(), submitted()]);

        assert_eq!(
            effects.first(),
            Some(&ServerConnectEffect::ConnectHttp {
                attempt: 1,
                http: ServerHttpBase::new("http://old:4096").with_password("secret"),
            })
        );

        let saved = transition_server_connect(
            &state,
            succeeded(1, "http://old:4096", Some("secret")),
        );
        let connection = ServerHttp {
            display_name: None,
            label: None,
            http: ServerHttpBase::new("http://old:4096").with_password("secret"),
        };

        assert_eq!(
            saved.effects,
            vec![
                ServerConnectEffect::TimerStop,
                ServerConnectEffect::Save {
                    action: ServerSaveAction::Add {
                        connection: connection.clone(),
                    },
                },
                ServerConnectEffect::Close {
                    saved: Some(connection),
                },
            ]
        );
    }

    #[test]
    fn retry_ignores_every_result_of_the_attempt_before_it() {
        let (failed, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::SubmitFailed {
                    attempt: 1,
                    error: ServerConnectError::ConnectionFailed {
                        url: "http://new:4096".to_string(),
                    },
                },
            ],
        );

        assert_eq!(failed.status(), ServerConnectStatus::Editing);
        assert!(matches!(
            failed.error(),
            Some(ServerConnectError::ConnectionFailed { .. })
        ));
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));

        let retried = transition_server_connect(&failed, submitted()).state;
        assert_eq!(retried.status(), ServerConnectStatus::Submitting);
        assert_eq!(retried.attempt(), 2);

        let stale_events = [
            succeeded(1, "http://new:4096", None),
            ServerConnectEvent::SubmitFailed {
                attempt: 1,
                error: ServerConnectError::LinkInvalid,
            },
            ServerConnectEvent::SubmitTimedOut { attempt: 1 },
        ];

        for event in stale_events {
            let result = transition_server_connect(&retried, event);
            assert_eq!(result.state, retried);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn timed_out_submit_fails_with_connection_failed() {
        let (state, effects) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::SubmitTimedOut { attempt: 1 },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(
            state.error(),
            Some(&ServerConnectError::ConnectionFailed {
                url: "http://new:4096".to_string(),
            })
        );
        assert_eq!(effects.last(), Some(&ServerConnectEffect::TimerStop));
    }

    #[test]
    fn edited_server_removed_while_saving_closes_the_dialog() {
        let (state, effects) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
                ServerConnectEvent::OriginalSynced { original: None },
            ],
        );

        assert_eq!(state.status(), ServerConnectStatus::Closed);
        assert_eq!(
            effects[effects.len() - 2..].to_vec(),
            vec![
                ServerConnectEffect::TimerStop,
                ServerConnectEffect::Close { saved: None },
            ]
        );
        assert!(transition_server_connect(&state, succeeded(1, "http://new:4096", None))
            .effects
            .is_empty());
    }

    #[test]
    fn signed_out_original_syncs_without_losing_typed_values() {
        let (typing, _) = replay(
            edit(),
            vec![
                password(),
                field(ServerConnectField::Url, "new:4096"),
                submitted(),
            ],
        );
        let synced_original = ServerOriginal {
            unauthorized: true,
            ..original()
        };
        let signed_out = transition_server_connect(
            &typing,
            ServerConnectEvent::OriginalSynced {
                original: Some(synced_original.clone()),
            },
        );

        assert!(signed_out.effects.is_empty());
        assert_eq!(signed_out.state.status(), ServerConnectStatus::Submitting);
        assert_eq!(signed_out.state.attempt(), 1);
        assert_eq!(signed_out.state.draft().url, "new:4096");
        assert!(select_server_connect_view(&signed_out.state, &context()).signed_out);

        let repeat = transition_server_connect(
            &signed_out.state,
            ServerConnectEvent::OriginalSynced {
                original: Some(synced_original),
            },
        );
        assert_eq!(repeat.state, signed_out.state);
    }

    #[test]
    fn signing_in_on_connect_screen_saves_and_stays_on_form() {
        let (state, effects) = replay(
            ServerConnectTarget::Connect {
                url: Some("http://localhost:4096".to_string()),
            },
            vec![
                field(
                    ServerConnectField::Link,
                    "http://127.0.0.1:4096/auth/connect/abc",
                ),
                submitted(),
            ],
        );

        assert!(matches!(
            effects.first(),
            Some(ServerConnectEffect::ConnectLink {
                preferred_url: Some(url),
                ..
            }) if url == "http://localhost:4096"
        ));

        let saved = transition_server_connect(
            &state,
            succeeded(1, "http://localhost:4096", Some("token")),
        );
        assert_eq!(saved.state.status(), ServerConnectStatus::Editing);
        assert!(!saved
            .effects
            .iter()
            .any(|effect| matches!(effect, ServerConnectEffect::Close { .. })));
        assert!(saved.effects.contains(&ServerConnectEffect::Save {
            action: ServerSaveAction::Connect {
                http: ServerHttpBase::new("http://localhost:4096").with_password("token"),
            },
        }));
    }

    #[test]
    fn edit_starts_from_server_and_uses_link_when_signed_out() {
        let view = |target| select_server_connect_view(&create_server_connect_state(target), &context());

        let editing = view(ServerConnectTarget::Edit {
            original: ServerOriginal {
                display_name: Some("Remote".to_string()),
                password: Some("secret".to_string()),
                ..original()
            },
        });
        assert_eq!(editing.draft.method, ConnectMethod::Password);
        assert_eq!(editing.draft.link, "");
        assert_eq!(editing.draft.url, "http://old:4096");
        assert_eq!(editing.draft.name, "Remote");
        assert_eq!(editing.draft.password, "secret");

        let signed_out = view(ServerConnectTarget::Edit {
            original: ServerOriginal {
                unauthorized: true,
                ..original()
            },
        });
        assert_eq!(signed_out.draft.method, ConnectMethod::Link);

        let connect = view(ServerConnectTarget::Connect {
            url: Some("http://localhost:4096".to_string()),
        });
        assert_eq!(connect.draft.url, "http://localhost:4096");
    }

    #[test]
    fn failed_connection_explains_mixed_content_only_on_https_pages() {
        let mixed = ServerConnectError::ConnectionFailed {
            url: "http://192.168.1.2:4096".to_string(),
        };
        let page = ServerConnectErrorContext {
            surface: ServerConnectSurface::Dialog,
            page_href: Some("https://vulk.auchovy.com/"),
        };

        assert_eq!(
            server_connect_error_key(&mixed, &page, ConnectMethod::Link),
            Some("server.connect.mixedContent")
        );

        let loopback = ServerConnectError::ConnectionFailed {
            url: "http://127.0.0.1:4096".to_string(),
        };
        assert_eq!(
            server_connect_error_key(&loopback, &page, ConnectMethod::Link),
            Some("dialog.server.add.error")
        );
        assert_eq!(
            server_connect_error_key(
                &loopback,
                &ServerConnectErrorContext {
                    surface: ServerConnectSurface::Screen,
                    page_href: Some("https://vulk.auchovy.com/"),
                },
                ConnectMethod::Link,
            ),
            Some("server.connect.failed")
        );
        assert_eq!(
            format_server_connect_error(&mixed, &context(), ConnectMethod::Link),
            "无法连接。请检查服务器地址后重试。"
        );
        assert_eq!(
            format_server_connect_error(&loopback, &page, ConnectMethod::Link),
            "无法连接。请检查服务器地址后重试。"
        );
    }

    #[test]
    fn view_reports_can_submit_and_error_field() {
        let initial = create_server_connect_state(ServerConnectTarget::Add);
        let view = select_server_connect_view(&initial, &context());
        assert!(!view.can_submit);
        assert!(!view.disabled);
        assert!(!view.busy);
        assert!(!view.scanning);
        assert_eq!(view.error_field, None);

        let (state, _) = replay(
            ServerConnectTarget::Add,
            vec![
                password(),
                field(ServerConnectField::Url, "ftp://host"),
                submitted(),
            ],
        );
        let view = select_server_connect_view(&state, &context());
        assert_eq!(view.error_field, Some(ServerConnectField::Url));
        assert!(view.can_submit);
    }

    #[test]
    fn registry_connection_key_is_used_for_editing_original_url() {
        let conn = ServerConnection::http_server("http://old:4096");

        assert_eq!(conn.key(), original().url);
    }
}
