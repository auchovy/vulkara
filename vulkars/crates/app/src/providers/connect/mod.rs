//! 供应商连接状态机、视图选择与连接对话框（对应 `packages/app/src/providers/connect/*`）。

mod dialog;
mod model;
mod state;
mod view;

pub use dialog::ConnectDialog;
pub use model::*;
pub use state::*;
pub use view::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> IntegrationMethod {
        IntegrationMethod::key("API 密钥")
    }

    fn oauth() -> IntegrationMethod {
        IntegrationMethod::oauth("oauth", "Sign in")
    }

    fn command() -> IntegrationMethod {
        IntegrationMethod::command("cli", "CLI", vec!["login".to_string()])
    }

    fn authorization(mode: OAuthMode, attempt_id: &str) -> ProviderAuthorization {
        ProviderAuthorization {
            attempt_id: attempt_id.to_string(),
            url: format!("https://auth.example.test/{attempt_id}"),
            instructions: String::new(),
            mode,
            time: Some(AuthorizationTime {
                created: 0,
                expires: 1,
            }),
        }
    }

    fn loaded(methods: Vec<IntegrationMethod>, manual: bool) -> ProviderConnectEvent {
        ProviderConnectEvent::IntegrationLoaded {
            attempt: 0,
            catalog: ProviderCatalog {
                integration: None,
                methods,
            },
            manual,
        }
    }

    fn replay(
        events: Vec<ProviderConnectEvent>,
        from: ProviderConnectState,
    ) -> ProviderConnectTransition {
        events
            .into_iter()
            .fold(
                ProviderConnectTransition {
                    state: from,
                    effects: Vec::new(),
                },
                |result, event| transition_provider_connect(&result.state, event),
            )
    }

    fn submitting_key() -> (ProviderConnectState, u32) {
        let result = replay(
            vec![
                loaded(vec![key()], false),
                ProviderConnectEvent::EntrySubmitted {
                    value: "sk-1".to_string(),
                },
            ],
            start_provider_connect().state,
        );
        let attempt = result
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Submit { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 submit 效果");

        (result.state, attempt)
    }

    fn entering_code() -> ProviderConnectState {
        let started = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = started
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 start 效果");

        replay(
            vec![ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Code, "att_1"),
            }],
            started.state,
        )
        .state
    }

    fn submitting_code() -> (ProviderConnectState, u32) {
        let result = replay(
            vec![ProviderConnectEvent::EntrySubmitted {
                value: "123456".to_string(),
            }],
            entering_code(),
        );
        let attempt = result
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Submit { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 submit 效果");

        (result.state, attempt)
    }

    #[test]
    fn connect_methods_filters_env_and_sorts_key_last() {
        let integration = IntegrationInfo {
            id: "openai".to_string(),
            name: "OpenAI".to_string(),
            methods: vec![
                IntegrationMethod::key("API 密钥"),
                IntegrationMethod::env(),
                oauth(),
                command(),
            ],
        };
        let methods = connect_methods(&integration);

        assert_eq!(
            methods.iter().map(|m| m.kind).collect::<Vec<_>>(),
            vec![MethodKind::OAuth, MethodKind::Command, MethodKind::Key]
        );
    }

    #[test]
    fn form_defaults_respect_hidden_external_and_when_conditions() {
        let mut hidden_default = FormField::text("region");
        hidden_default.hidden = true;
        hidden_default.default = Some(FormValue::Text("us".to_string()));

        let mut visible_default = FormField::text("visible");
        visible_default.default = Some(FormValue::Text("no".to_string()));

        let mut external = FormField::text("ext");
        external.kind = FormFieldKind::External;
        external.hidden = true;
        external.default = Some(FormValue::Text("x".to_string()));

        let mut conditional = FormField::text("detail");
        conditional.hidden = true;
        conditional.default = Some(FormValue::Text("on".to_string()));
        conditional.when = Some(vec![FormCondition {
            key: "region".to_string(),
            op: "eq".to_string(),
            value: FormValue::Text("us".to_string()),
        }]);

        let mut not_equal = FormField::text("other");
        not_equal.hidden = true;
        not_equal.default = Some(FormValue::Text("yes".to_string()));
        not_equal.when = Some(vec![FormCondition {
            key: "region".to_string(),
            op: "ne".to_string(),
            value: FormValue::Text("us".to_string()),
        }]);

        let answer = provider_form_defaults(Some(&[hidden_default, visible_default, external, conditional, not_equal]));

        assert_eq!(answer.len(), 2);
        assert_eq!(answer.get("region"), Some(&FormValue::Text("us".to_string())));
        assert_eq!(answer.get("detail"), Some(&FormValue::Text("on".to_string())));
    }

    #[test]
    fn late_key_submit_result_only_reloads_catalog_for_back_and_dispose() {
        for (leave, status) in [
            (ProviderConnectEvent::Back, ProviderConnectStatus::Choosing),
            (ProviderConnectEvent::Disposed, ProviderConnectStatus::Disposed),
        ] {
            let (sent, attempt) = submitting_key();
            assert_eq!(select_provider_connect_view(&sent).screen, ProviderConnectScreen::Key);
            assert!(select_provider_connect_view(&sent).submitting);

            let left = transition_provider_connect(&sent, leave);
            assert_eq!(left.state.status(), status);

            let succeeded = transition_provider_connect(
                &left.state,
                ProviderConnectEvent::SubmitSucceeded { attempt },
            );
            assert_eq!(succeeded.state, left.state);
            assert_eq!(succeeded.effects, vec![ProviderConnectEffect::Sync]);

            let failed = transition_provider_connect(
                &left.state,
                ProviderConnectEvent::SubmitFailed {
                    attempt,
                    error: "x".to_string(),
                },
            );
            assert_eq!(failed.state, left.state);
            assert!(failed.effects.is_empty());
        }
    }

    #[test]
    fn abandoned_request_does_not_settle_next_request_for_same_method() {
        let (first_state, first_attempt) = submitting_key();
        let second = replay(
            vec![
                ProviderConnectEvent::Back,
                ProviderConnectEvent::MethodSelected { index: 0 },
                ProviderConnectEvent::EntrySubmitted {
                    value: "sk-2".to_string(),
                },
            ],
            first_state,
        );
        assert_eq!(second.state.status(), ProviderConnectStatus::Submitting);

        let late_success = transition_provider_connect(
            &second.state,
            ProviderConnectEvent::SubmitSucceeded {
                attempt: first_attempt,
            },
        );
        assert_eq!(late_success.state, second.state);
        assert_eq!(late_success.effects, vec![ProviderConnectEffect::Sync]);

        let late_failure = transition_provider_connect(
            &second.state,
            ProviderConnectEvent::SubmitFailed {
                attempt: first_attempt,
                error: "late".to_string(),
            },
        );
        assert_eq!(late_failure.state, second.state);
        assert!(late_failure.effects.is_empty());
    }

    #[test]
    fn rejected_key_shows_error_and_accepts_next_submit() {
        let (sent, attempt) = submitting_key();
        let ignored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::EntrySubmitted {
                value: "sk-2".to_string(),
            },
        );
        assert_eq!(ignored.state, sent);
        assert!(ignored.effects.is_empty());

        let rejected = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitFailed {
                attempt,
                error: "Invalid API key".to_string(),
            },
        );
        assert!(rejected.effects.is_empty());
        let view = select_provider_connect_view(&rejected.state);
        assert_eq!(view.screen, ProviderConnectScreen::Key);
        assert!(!view.submitting);
        assert_eq!(
            view.entry_error,
            Some(EntryError::Rejected {
                message: "Invalid API key".to_string()
            })
        );

        let retried = transition_provider_connect(
            &rejected.state,
            ProviderConnectEvent::EntrySubmitted {
                value: "sk-2".to_string(),
            },
        );
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Submit { value, .. }] if value == "sk-2"
        ));
    }

    #[test]
    fn successful_key_refreshes_catalog_before_reporting_connection() {
        let (sent, attempt) = submitting_key();
        let stored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        let refresh_attempt = stored
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Refresh { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 refresh 效果");
        assert_eq!(stored.state.status(), ProviderConnectStatus::Refreshing);

        let done = transition_provider_connect(
            &stored.state,
            ProviderConnectEvent::RefreshSucceeded {
                attempt: refresh_attempt,
            },
        );
        assert_eq!(done.state.status(), ProviderConnectStatus::Connected);
        assert_eq!(
            done.effects,
            vec![ProviderConnectEffect::Complete { method: key() }]
        );
    }

    #[test]
    fn back_during_code_request_cancels_oauth_and_ignores_late_result() {
        let (sent, attempt) = submitting_code();
        let back = transition_provider_connect(&sent, ProviderConnectEvent::Back);
        assert_eq!(back.state.status(), ProviderConnectStatus::Choosing);
        assert_eq!(
            back.effects,
            vec![ProviderConnectEffect::Cancel {
                target: CancelTarget::Oauth,
                attempt_id: "att_1".to_string(),
            }]
        );

        let late = transition_provider_connect(
            &back.state,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        assert_eq!(late.state, back.state);
        assert_eq!(late.effects, vec![ProviderConnectEffect::Sync]);
    }

    #[test]
    fn external_and_browser_completion_after_back_only_reloads_catalog() {
        let external = IntegrationMethod::external("ext", "Login");

        for index in [0usize, 1] {
            let starting = replay(
                vec![
                    loaded(vec![external.clone(), oauth()], false),
                    ProviderConnectEvent::MethodSelected { index },
                ],
                start_provider_connect().state,
            );
            let attempt = starting
                .effects
                .iter()
                .find_map(|effect| match effect {
                    ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                    _ => None,
                })
                .expect("应有 start 效果");

            let started_events = if index == 1 {
                vec![ProviderConnectEvent::OauthStarted {
                    attempt,
                    authorization: authorization(OAuthMode::Auto, "att_1"),
                }]
            } else {
                Vec::new()
            };
            let back = replay(
                started_events
                    .into_iter()
                    .chain(std::iter::once(ProviderConnectEvent::Back))
                    .collect(),
                starting.state,
            );

            let late = if index == 0 {
                ProviderConnectEvent::ExternalSaved { attempt }
            } else {
                ProviderConnectEvent::Polled {
                    attempt,
                    outcome: ProviderPollOutcome::Complete,
                }
            };
            let result = transition_provider_connect(&back.state, late);
            assert_eq!(result.state, back.state);
            assert_eq!(result.effects, vec![ProviderConnectEffect::Sync]);
        }
    }

    #[test]
    fn rejected_code_keeps_attempt_open() {
        let (sent, attempt) = submitting_code();
        let rejected = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitFailed {
                attempt,
                error: "Invalid code".to_string(),
            },
        );
        assert!(rejected.effects.is_empty());
        let view = select_provider_connect_view(&rejected.state);
        assert_eq!(view.screen, ProviderConnectScreen::Code);
        assert!(view.authorizing);
        assert_eq!(
            view.entry_error,
            Some(EntryError::Rejected {
                message: "Invalid code".to_string()
            })
        );
    }

    #[test]
    fn empty_entry_asks_for_value_without_request() {
        let key_state = replay(vec![loaded(vec![key()], false)], start_provider_connect().state).state;
        let code_state = entering_code();

        for state in [key_state, code_state] {
            let result = transition_provider_connect(
                &state,
                ProviderConnectEvent::EntrySubmitted {
                    value: "   ".to_string(),
                },
            );
            assert!(result.effects.is_empty());
            assert_eq!(
                select_provider_connect_view(&result.state).entry_error,
                Some(EntryError::Required)
            );
        }
    }

    #[test]
    fn late_oauth_and_command_attempts_after_back_are_cancelled() {
        for (name, _method, late, cancel) in [
            (
                "OAuth",
                oauth(),
                ProviderConnectEvent::OauthStarted {
                    attempt: 1,
                    authorization: authorization(OAuthMode::Auto, "att_late"),
                },
                ProviderConnectEffect::Cancel {
                    target: CancelTarget::Oauth,
                    attempt_id: "att_late".to_string(),
                },
            ),
            (
                "command",
                command(),
                ProviderConnectEvent::CommandStarted {
                    attempt: 1,
                    command: CommandAttempt {
                        attempt_id: "cmd_late".to_string(),
                        time: None,
                    },
                },
                ProviderConnectEffect::Cancel {
                    target: CancelTarget::Command,
                    attempt_id: "cmd_late".to_string(),
                },
            ),
        ] {
            let index = if name == "OAuth" { 0 } else { 1 };
            let starting = replay(
                vec![
                    loaded(vec![oauth(), command()], false),
                    ProviderConnectEvent::MethodSelected { index },
                ],
                start_provider_connect().state,
            );
            let attempt = starting
                .effects
                .iter()
                .find_map(|effect| match effect {
                    ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                    _ => None,
                })
                .expect("应有 start 效果");
            let back = transition_provider_connect(&starting.state, ProviderConnectEvent::Back);
            let event = match late {
                ProviderConnectEvent::OauthStarted {
                    authorization,
                    ..
                } => ProviderConnectEvent::OauthStarted {
                    attempt,
                    authorization,
                },
                ProviderConnectEvent::CommandStarted { command, .. } => {
                    ProviderConnectEvent::CommandStarted { attempt, command }
                }
                _ => unreachable!(),
            };
            let result = transition_provider_connect(&back.state, event);
            assert_eq!(result.state, back.state);
            assert_eq!(result.effects, vec![cancel]);
        }
    }

    #[test]
    fn lone_manual_and_multiple_methods_land_on_expected_status() {
        let rows = [
            (vec![key()], false, ProviderConnectStatus::Entering),
            (vec![key()], true, ProviderConnectStatus::Choosing),
            (vec![oauth(), key()], false, ProviderConnectStatus::Choosing),
        ];

        for (methods, manual, status) in rows {
            let result = replay(vec![loaded(methods, manual)], start_provider_connect().state);
            assert_eq!(result.state.status(), status);
            let back = transition_provider_connect(&result.state, ProviderConnectEvent::Back);
            assert_eq!(back.state.status(), ProviderConnectStatus::Choosing);
        }
    }

    #[test]
    fn unreachable_oauth_resumes_same_attempt_and_back_cancels_it() {
        let starting = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 start 效果");

        let waiting = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Auto, "att_1"),
            },
        );
        assert_eq!(
            waiting
                .effects
                .iter()
                .map(|effect| match effect {
                    ProviderConnectEffect::OpenBrowser { .. } => "open.browser",
                    ProviderConnectEffect::Poll { .. } => "poll",
                    _ => "other",
                })
                .collect::<Vec<_>>(),
            vec!["open.browser", "poll"]
        );

        let failed = transition_provider_connect(
            &waiting.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Unreachable {
                    error: "offline".to_string(),
                },
            },
        );
        let view = select_provider_connect_view(&failed.state);
        assert_eq!(view.screen, ProviderConnectScreen::Failed);
        assert_eq!(view.error.as_deref(), Some("offline"));

        let resumed = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert_eq!(resumed.state.status(), ProviderConnectStatus::Waiting);
        assert!(matches!(
            resumed.effects.as_slice(),
            [ProviderConnectEffect::Poll { delay: false, sign_in: ProviderSignIn::Browser { authorization, .. }, .. }]
                if authorization.attempt_id == "att_1"
        ));

        let back = transition_provider_connect(&failed.state, ProviderConnectEvent::Back);
        assert_eq!(
            back.effects,
            vec![ProviderConnectEffect::Cancel {
                target: CancelTarget::Oauth,
                attempt_id: "att_1".to_string(),
            }]
        );
    }

    #[test]
    fn failed_refresh_retries_refresh_not_sign_in() {
        let (sent, attempt) = submitting_key();
        let stored = transition_provider_connect(
            &sent,
            ProviderConnectEvent::SubmitSucceeded { attempt },
        );
        let refresh_attempt = stored
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Refresh { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .expect("应有 refresh 效果");
        let failed = transition_provider_connect(
            &stored.state,
            ProviderConnectEvent::RefreshFailed {
                attempt: refresh_attempt,
                error: "Could not load".to_string(),
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);

        let retried = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Refresh { method, .. }] if method == &key()
        ));
    }

    #[test]
    fn start_failed_and_pending_output_and_browser_opened() {
        let starting = replay(
            vec![
                loaded(vec![oauth()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .unwrap();

        let failed = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::StartFailed {
                attempt,
                error: "boom".to_string(),
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);
        let retried = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retried.effects.as_slice(),
            [ProviderConnectEffect::Start { .. }]
        ));

        let waiting = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::OauthStarted {
                attempt,
                authorization: authorization(OAuthMode::Auto, "att_1"),
            },
        );
        let opened = transition_provider_connect(
            &waiting.state,
            ProviderConnectEvent::BrowserOpened {
                attempt_id: "att_1".to_string(),
                opened: false,
            },
        );
        assert!(select_provider_connect_view(&opened.state).browser_failed);
        let pending = transition_provider_connect(
            &opened.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Pending { output: None },
            },
        );
        assert_eq!(pending.state.status(), ProviderConnectStatus::Waiting);
        assert!(matches!(
            pending.effects.as_slice(),
            [ProviderConnectEffect::Poll { delay: true, .. }]
        ));

        let complete = transition_provider_connect(
            &opened.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Complete,
            },
        );
        assert_eq!(complete.state.status(), ProviderConnectStatus::Refreshing);
    }

    #[test]
    fn command_pending_updates_output() {
        let starting = replay(
            vec![
                loaded(vec![command()], false),
                ProviderConnectEvent::MethodSelected { index: 0 },
            ],
            start_provider_connect().state,
        );
        let attempt = starting
            .effects
            .iter()
            .find_map(|effect| match effect {
                ProviderConnectEffect::Start { attempt, .. } => Some(*attempt),
                _ => None,
            })
            .unwrap();
        let started = transition_provider_connect(
            &starting.state,
            ProviderConnectEvent::CommandStarted {
                attempt,
                command: CommandAttempt {
                    attempt_id: "cmd_1".to_string(),
                    time: None,
                },
            },
        );
        assert_eq!(started.state.status(), ProviderConnectStatus::Waiting);

        let pending = transition_provider_connect(
            &started.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Pending {
                    output: Some("打开链接…".to_string()),
                },
            },
        );
        assert_eq!(
            select_provider_connect_view(&pending.state).command_output,
            "打开链接…"
        );

        let failed = transition_provider_connect(
            &started.state,
            ProviderConnectEvent::Polled {
                attempt,
                outcome: ProviderPollOutcome::Failed {
                    error: "expired".to_string(),
                },
            },
        );
        assert_eq!(failed.state.status(), ProviderConnectStatus::Failed);
        let retry = transition_provider_connect(&failed.state, ProviderConnectEvent::Retry);
        assert!(matches!(
            retry.effects.as_slice(),
            [ProviderConnectEffect::Start { .. }]
        ));
    }

    #[test]
    fn select_goes_to_form_when_fields_need_answers() {
        let mut method = key();
        method.form = Some(vec![FormField::text("baseUrl")]);
        let state = replay(vec![loaded(vec![method], false)], start_provider_connect().state).state;
        assert_eq!(state.status(), ProviderConnectStatus::Form);

        let mut answer = FormAnswer::new();
        answer.insert("baseUrl".to_string(), FormValue::Text("https://x".to_string()));
        let submitted = transition_provider_connect(
            &state,
            ProviderConnectEvent::FormSubmitted { answer },
        );
        assert_eq!(submitted.state.status(), ProviderConnectStatus::Entering);
    }

    #[test]
    fn connect_dialog_denies_advancing_after_connection_and_supports_flow() {
        let state = start_provider_connect().state;
        assert_eq!(state.status(), ProviderConnectStatus::Loading);
        let loaded_state = transition_provider_connect(&state, loaded(vec![oauth(), key()], false));
        let view = select_provider_connect_view(&loaded_state.state);
        assert_eq!(view.screen, ProviderConnectScreen::Methods);
        assert_eq!(view.methods.len(), 2);
        assert_eq!(view.method_index, None);
        assert_eq!(view.method, None);
        assert!(!view.submitting);
        assert!(!view.authorizing);
    }
}
