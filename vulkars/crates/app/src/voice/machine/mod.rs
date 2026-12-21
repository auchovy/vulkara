//! 语音的三个纯状态机：通话、委派与回复播报。
//! 对应 Electron `packages/app/src/voice/{call-machine,machine,reply-machine}.ts`。

mod call;
mod delegation;
mod reply;

pub use self::call::*;
pub use self::delegation::*;
pub use self::reply::*;

pub use super::model::{HeardReply, ToolCall, VoiceEvent, VoiceFailureReason, VoiceSpeaker};
use super::model::VoiceReply;

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, title: &str) -> VoiceViewedSession {
        VoiceViewedSession {
            id: id.to_string(),
            title: Some(title.to_string()),
        }
    }

    fn reply(session_id: &str, message_id: &str, text: &str) -> VoiceReply {
        VoiceReply {
            session_id: session_id.to_string(),
            prompt_id: format!("prompt-{message_id}"),
            title: "会话".to_string(),
            instruction: "查一下".to_string(),
            message_id: message_id.to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn call_starts_connects_and_syncs_navigation() {
        let state = create_voice_call_state::<&'static str>();
        let start = transition_voice_call(
            state,
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: "ctx",
                session: session("s1", "甲"),
            },
        );
        assert!(matches!(
            &start.state,
            VoiceCallState::Connecting { attempt: 1, .. }
        ));
        assert_eq!(
            start.effects,
            vec![VoiceCallEffect::Connect {
                attempt: 1,
                server: "local".to_string(),
                ctx: "ctx",
                viewing: session("s1", "甲"),
                muted: false,
                timeout: CONNECT_TIMEOUT,
            }]
        );

        // 连接中不能再次 Start。
        let again = transition_voice_call(
            start.state.clone(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: "ctx",
                session: session("s2", "乙"),
            },
        );
        assert!(again.effects.is_empty());

        // 连接中切换会话只更新 viewing，连接成功后同步过去。
        let viewed = transition_voice_call(
            start.state.clone(),
            VoiceCallEvent::SessionViewed {
                server: "local".to_string(),
                session: session("s2", "乙"),
            },
        );
        assert!(viewed.effects.is_empty());
        let connected = transition_voice_call(
            viewed.state,
            VoiceCallEvent::ConnectSucceeded { attempt: 1 },
        );
        assert_eq!(
            connected.effects,
            vec![VoiceCallEffect::Activate {
                attempt: 1,
                sync: Some(session("s2", "乙")),
            }]
        );
        assert!(is_connected(&connected.state));

        let moved = transition_voice_call(
            connected.state,
            VoiceCallEvent::SessionViewed {
                server: "local".to_string(),
                session: session("s3", "丙"),
            },
        );
        assert_eq!(
            moved.effects,
            vec![VoiceCallEffect::Instructions {
                attempt: 1,
                viewing: session("s3", "丙"),
            }]
        );
        assert_eq!(voice_call_view(&moved.state).title, "丙");
    }

    #[test]
    fn call_end_waits_for_teardown_and_ignores_stale_attempts() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let ending = transition_voice_call(started.state, VoiceCallEvent::End);
        assert!(matches!(
            &ending.state,
            VoiceCallState::Ending { attempt: 2 }
        ));
        assert_eq!(
            ending.effects,
            vec![VoiceCallEffect::Teardown {
                attempt: 2,
                timeout: END_TIMEOUT,
            }]
        );

        let stale = transition_voice_call(
            ending.state.clone(),
            VoiceCallEvent::EndSettled { attempt: 1 },
        );
        assert!(matches!(stale.state, VoiceCallState::Ending { attempt: 2 }));
        let settled = transition_voice_call(stale.state, VoiceCallEvent::EndTimeout { attempt: 2 });
        assert!(matches!(
            settled.state,
            VoiceCallState::Idle { attempt: 2 }
        ));
        assert!(settled.effects.is_empty());

        // 结束态直接销毁不再重复拆除。
        let disposed = transition_voice_call(ending.state, VoiceCallEvent::Disposed);
        assert!(matches!(
            disposed.state,
            VoiceCallState::Idle { attempt: 3 }
        ));
        assert!(disposed.effects.is_empty());
    }

    #[test]
    fn call_drop_keeps_first_failure_and_rejoin_bumps_attempt() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let failed = transition_voice_call(
            started.state,
            VoiceCallEvent::ConnectFailed {
                attempt: 1,
                failure: VoiceFailureReason::Microphone,
            },
        );
        assert!(matches!(
            &failed.state,
            VoiceCallState::Dropped {
                attempt: 1,
                failure: VoiceFailureReason::Microphone,
                ..
            }
        ));
        assert_eq!(failed.effects, vec![VoiceCallEffect::Disconnect { attempt: 1 }]);

        let late = transition_voice_call(
            failed.state.clone(),
            VoiceCallEvent::CallDropped {
                attempt: 1,
                failure: VoiceFailureReason::Connection,
            },
        );
        assert_eq!(voice_call_view(&late.state).failure, Some(VoiceFailureReason::Microphone));

        let rejoined = transition_voice_call(late.state, VoiceCallEvent::Rejoin);
        assert!(matches!(
            &rejoined.state,
            VoiceCallState::Connecting { attempt: 2, .. }
        ));
        let view = voice_call_view(&rejoined.state);
        assert!(view.panel_open && view.connecting && !view.can_mute && !view.can_rejoin);
    }

    #[test]
    fn call_captions_grow_in_place_and_keep_last_four() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let connected = transition_voice_call(started.state, VoiceCallEvent::ConnectSucceeded { attempt: 1 });
        let mut state = connected.state;

        let first = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 7,
                speaker: VoiceSpeaker::User,
                text: "你好".to_string(),
            },
        );
        state = first.state;
        let grown = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 7,
                speaker: VoiceSpeaker::User,
                text: "你好呀".to_string(),
            },
        );
        state = grown.state;
        let view = voice_call_view(&state);
        assert_eq!(view.captions.len(), 1);
        assert_eq!(view.latest_caption.unwrap().text, "你好呀");

        for utterance in 8..12 {
            state = transition_voice_call(
                state,
                VoiceCallEvent::CaptionUpdated {
                    attempt: 1,
                    utterance,
                    speaker: VoiceSpeaker::Assistant,
                    text: format!("第{utterance}句"),
                },
            )
            .state;
        }
        let view = voice_call_view(&state);
        assert_eq!(view.captions.len(), MAX_CAPTIONS);
        assert_eq!(view.captions[0].utterance, 8);

        // 过期 attempt 与空文本都不会改动状态。
        let stale = transition_voice_call(
            state.clone(),
            VoiceCallEvent::CaptionUpdated {
                attempt: 0,
                utterance: 99,
                speaker: VoiceSpeaker::User,
                text: "过期".to_string(),
            },
        );
        assert_eq!(voice_call_view(&stale.state).captions, view.captions);
        let empty = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 12,
                speaker: VoiceSpeaker::User,
                text: String::new(),
            },
        );
        assert!(empty.effects.is_empty());
        assert_eq!(voice_call_view(&empty.state).captions, view.captions);
    }

    #[test]
    fn call_level_respects_mute_and_toggles_only_when_connected() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let connected = transition_voice_call(started.state, VoiceCallEvent::ConnectSucceeded { attempt: 1 });
        let level = transition_voice_call(
            connected.state.clone(),
            VoiceCallEvent::LevelUpdated {
                attempt: 1,
                mic: 0.1,
                speaker: 0.05,
            },
        );
        assert_eq!(voice_call_view(&level.state).level, 0.5);

        let muted = transition_voice_call(level.state, VoiceCallEvent::MuteToggled);
        assert_eq!(muted.effects, vec![VoiceCallEffect::Mute { attempt: 1, muted: true }]);
        let quiet = transition_voice_call(
            muted.state,
            VoiceCallEvent::LevelUpdated {
                attempt: 1,
                mic: 0.9,
                speaker: 0.02,
            },
        );
        assert_eq!(voice_call_view(&quiet.state).level, 0.1);

        let disconnected = transition_voice_call(
            connected.state,
            VoiceCallEvent::ConnectFailed {
                attempt: 1,
                failure: VoiceFailureReason::Connection,
            },
        );
        let ignored = transition_voice_call(disconnected.state, VoiceCallEvent::MuteToggled);
        assert!(ignored.effects.is_empty());
        assert!(voice_call_view(&ignored.state).failure.is_some());
    }

    #[test]
    fn call_dispose_active_emits_teardown() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let disposed = transition_voice_call(started.state, VoiceCallEvent::Disposed);
        assert!(matches!(disposed.state, VoiceCallState::Idle { attempt: 2 }));
        assert_eq!(
            disposed.effects,
            vec![VoiceCallEffect::Teardown {
                attempt: 2,
                timeout: END_TIMEOUT,
            }]
        );
    }

    fn create_delegation() -> VoiceDelegationTransition {
        transition_voice_delegation(
            create_voice_delegation_state(),
            VoiceDelegationEvent::DelegationCreated {
                id: "d1".to_string(),
                session_id: "s1".to_string(),
                transcript: vec!["user: 帮我看日志".to_string()],
            },
        )
    }

    #[test]
    fn delegation_runs_rounds_and_resumes_with_outputs() {
        let created = create_delegation();
        assert_eq!(
            created.effects,
            vec![VoiceDelegationEffect::Deadline {
                id: "d1".to_string(),
                attempt: 1,
                ms: RESPONSE_TIMEOUT,
            }]
        );
        assert!(has_delegation(&created.state, "d1"));
        assert!(delegating(&created.state));

        let created_response = transition_voice_delegation(
            created.state,
            VoiceDelegationEvent::ResponseCreated {
                delegation_id: None,
                response_id: Some("r1".to_string()),
            },
        );
        let called = transition_voice_delegation(
            created_response.state,
            VoiceDelegationEvent::ResponseCall {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "read_session".to_string(),
                    arguments: "{}".to_string(),
                },
            },
        );
        let duplicate = transition_voice_delegation(
            called.state.clone(),
            VoiceDelegationEvent::ResponseCall {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "read_session".to_string(),
                    arguments: "{}".to_string(),
                },
            },
        );
        assert_eq!(duplicate.state.delegations[0].phase.attempt(), 1);

        let finished = transition_voice_delegation(
            duplicate.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert!(matches!(
            &finished.state.delegations[0].phase,
            DelegationPhase::Running { attempt: 2, pending, .. } if pending == &vec!["c1".to_string()]
        ));
        assert_eq!(
            finished.effects,
            vec![
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 2,
                    ms: TOOL_TIMEOUT,
                },
                VoiceDelegationEffect::Round {
                    id: "d1".to_string(),
                    attempt: 2,
                    request: DelegationRequest {
                        id: "d1".to_string(),
                        session_id: "s1".to_string(),
                        transcript: vec!["user: 帮我看日志".to_string()],
                    },
                    calls: vec![ToolCall {
                        call_id: "c1".to_string(),
                        name: "read_session".to_string(),
                        arguments: "{}".to_string(),
                    }],
                },
            ]
        );
        assert_eq!(finished.state.finished, vec!["r1".to_string()]);

        let stale_tool = transition_voice_delegation(
            finished.state.clone(),
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 1,
                session_id: "s2".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "迟到的输出".to_string(),
                },
            },
        );
        assert!(stale_tool.effects.is_empty());

        let completed = transition_voice_delegation(
            finished.state,
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 2,
                session_id: "s2".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "日志正常".to_string(),
                },
            },
        );
        assert_eq!(
            completed.effects,
            vec![
                VoiceDelegationEffect::Outputs {
                    outputs: vec![ToolOutput {
                        call_id: "c1".to_string(),
                        output: "日志正常".to_string(),
                    }],
                },
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 3,
                    ms: RESPONSE_TIMEOUT,
                },
            ]
        );
        assert_eq!(completed.state.delegations[0].session_id, "s2");
        assert!(matches!(
            &completed.state.delegations[0].phase,
            DelegationPhase::Responding { attempt: 3, response_id: None, calls } if calls.is_empty()
        ));

        let answered = transition_voice_delegation(
            completed.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r2".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert_eq!(
            answered.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Answered,
            }]
        );
        assert!(!delegating(&answered.state));

        // 重复终态事件不会再次结束。
        let repeated = transition_voice_delegation(
            answered.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r2".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert!(repeated.effects.is_empty());
    }

    #[test]
    fn delegation_timeout_keeps_finished_outputs_and_resets() {
        let created = create_delegation();
        let running = transition_voice_delegation(
            transition_voice_delegation(
                transition_voice_delegation(
                    transition_voice_delegation(
                        created.state,
                        VoiceDelegationEvent::ResponseCreated {
                            delegation_id: None,
                            response_id: Some("r1".to_string()),
                        },
                    )
                    .state,
                    VoiceDelegationEvent::ResponseCall {
                        delegation_id: None,
                        response_id: Some("r1".to_string()),
                        call: ToolCall {
                            call_id: "c1".to_string(),
                            name: "a".to_string(),
                            arguments: "{}".to_string(),
                        },
                    },
                )
                .state,
                VoiceDelegationEvent::ResponseCall {
                    delegation_id: None,
                    response_id: Some("r1".to_string()),
                    call: ToolCall {
                        call_id: "c2".to_string(),
                        name: "b".to_string(),
                        arguments: "{}".to_string(),
                    },
                },
            )
            .state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        let partial = transition_voice_delegation(
            running.state.clone(),
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 2,
                session_id: "s1".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "已确认".to_string(),
                },
            },
        );
        assert!(partial.effects.is_empty());

        // 通道仍开着：已完成的输出与超时占位一起送回，并中止仍在运行的工具。
        let timed_out = transition_voice_delegation(
            partial.state.clone(),
            VoiceDelegationEvent::DelegationTimeout {
                id: "d1".to_string(),
                attempt: 2,
                channel_open: true,
            },
        );
        assert_eq!(
            timed_out.effects,
            vec![
                VoiceDelegationEffect::Abort { id: "d1".to_string() },
                VoiceDelegationEffect::Outputs {
                    outputs: vec![
                        ToolOutput {
                            call_id: "c1".to_string(),
                            output: "已确认".to_string(),
                        },
                        ToolOutput {
                            call_id: "c2".to_string(),
                            output: TIMED_OUT.to_string(),
                        },
                    ],
                },
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 3,
                    ms: RESPONSE_TIMEOUT,
                },
            ]
        );

        // 通道已关：丢弃并记录已绑定的响应 ID，防止它绑定到新委派。
        let closed = transition_voice_delegation(
            running.state,
            VoiceDelegationEvent::DelegationTimeout {
                id: "d1".to_string(),
                attempt: 2,
                channel_open: false,
            },
        );
        assert_eq!(
            closed.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(closed.state.finished.contains(&"r1".to_string()));

        let reset = transition_voice_delegation(
            partial.state.clone(),
            VoiceDelegationEvent::CallReset,
        );
        assert_eq!(
            reset.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(reset.state.finished.contains(&"r1".to_string()));
        assert!(!delegating(&reset.state));
    }

    #[test]
    fn delegation_failed_outcome_discards_and_respects_max_rounds() {
        let created = create_delegation();
        let failed = transition_voice_delegation(
            created.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Failed,
            },
        );
        assert_eq!(
            failed.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(failed.state.finished.contains(&"r1".to_string()));

        // 达到 50 轮上限后，即使响应完成且带调用也丢弃。
        let mut state = create_voice_delegation_state();
        state.seq = 1;
        state.delegations.push(Delegation {
            id: "d1".to_string(),
            session_id: "s1".to_string(),
            transcript: Vec::new(),
            rounds: MAX_ROUNDS,
            call_ids: vec!["c1".to_string()],
            phase: DelegationPhase::Responding {
                attempt: 2,
                response_id: Some("r1".to_string()),
                calls: vec![ToolCall {
                    call_id: "c1".to_string(),
                    name: "a".to_string(),
                    arguments: "{}".to_string(),
                }],
            },
        });
        let capped = transition_voice_delegation(
            state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: None,
                outcome: ResponseOutcome::Completed,
            },
        );
        assert_eq!(
            capped.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
    }

    #[test]
    fn response_event_decodes_function_calls_and_outcomes() {
        let event = switch_decode(
            r#"{"type":"response.event","event_id":"e1","delegation_id":"d1","event":{"type":"response.output_item.done","response_id":"r1","item":{"type":"function_call","call_id":"c1","name":"open_session","arguments":"{\"session_id\":\"s2\"}"}}}"#,
        );
        assert_eq!(
            response_event(&event),
            Some(VoiceDelegationEvent::ResponseCall {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "open_session".to_string(),
                    arguments: "{\"session_id\":\"s2\"}".to_string(),
                },
            })
        );

        let message = switch_decode(
            r#"{"type":"response.event","event":{"type":"response.output_item.done","response_id":"r1","item":{"type":"message"}}}"#,
        );
        assert_eq!(response_event(&message), None);

        let completed = switch_decode(
            r#"{"type":"response.event","event":{"type":"response.completed","response":{"id":"r1","status":"completed"}}}"#,
        );
        assert_eq!(
            response_event(&completed),
            Some(VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            })
        );

        let other = switch_decode(r#"{"type":"transcript.delta","delta":"你好"}"#);
        assert_eq!(response_event(&other), None);
    }

    fn switch_decode(raw: &str) -> VoiceEvent {
        super::super::model::decode_event(raw).expect("事件应能解码")
    }

    #[test]
    fn reply_announces_fetched_result_and_handles_heard() {
        let initial = create_voice_reply_state(0);
        let connected = transition_voice_reply(
            initial,
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["s1".to_string()],
            },
        );
        assert_eq!(
            connected.effects,
            vec![VoiceReplyEffect::Fetch {
                attempt: 1,
                session_id: "s1".to_string(),
                timeout: FETCH_TIMEOUT,
            }]
        );
        assert_eq!(
            connected.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "s1".to_string()
            }
        );

        // 旧 attempt 的读取结果被忽略。
        let stale = transition_voice_reply(
            connected.state.clone(),
            VoiceReplyEvent::FetchSucceeded {
                attempt: 0,
                session_id: "s1".to_string(),
                replies: vec![reply("s1", "m-old", "旧")],
            },
        );
        assert!(stale.state.announcements.is_empty());

        let fetched = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::FetchSucceeded {
                attempt: 1,
                session_id: "s1".to_string(),
                replies: vec![reply("s1", "m1", "答案")],
            },
        );
        assert_eq!(
            fetched.effects,
            vec![VoiceReplyEffect::Hold { attempt: 2 }]
        );
        assert_eq!(fetched.state.status, VoiceReplyStatus::Holding);

        let opened = transition_voice_reply(
            fetched.state.clone(),
            VoiceReplyEvent::GateOpened { attempt: 1 },
        );
        assert!(opened.effects.is_empty());

        let announced = transition_voice_reply(
            fetched.state,
            VoiceReplyEvent::GateOpened { attempt: 2 },
        );
        assert_eq!(
            announced.effects,
            vec![VoiceReplyEffect::Announce {
                attempt: 2,
                reply: reply("s1", "m1", "答案"),
            }]
        );
        assert_eq!(announced.state.status, VoiceReplyStatus::Announcing);

        let done = transition_voice_reply(
            announced.state,
            VoiceReplyEvent::AnnounceSucceeded {
                attempt: 2,
                reply: reply("s1", "m1", "答案"),
            },
        );
        assert!(done.state.announcements.is_empty());
        assert_eq!(done.state.status, VoiceReplyStatus::Idle);

        // 等待播报期间被委派听到：清掉等待并进入下一轮。
        let holding = transition_voice_reply(
            transition_voice_reply(
                transition_voice_reply(
                    create_voice_reply_state(0),
                    VoiceReplyEvent::CallConnected {
                        session_ids: vec!["s1".to_string()],
                    },
                )
                .state,
                VoiceReplyEvent::FetchSucceeded {
                    attempt: 1,
                    session_id: "s1".to_string(),
                    replies: vec![reply("s1", "m1", "答案")],
                },
            )
            .state,
            VoiceReplyEvent::RepliesHeard {
                heard: vec![HeardReply {
                    session_id: "s1".to_string(),
                    message_id: "m1".to_string(),
                }],
            },
        );
        assert_eq!(holding.effects, vec![VoiceReplyEffect::WaitClear]);
        assert!(holding.state.announcements.is_empty());
        assert_eq!(holding.state.status, VoiceReplyStatus::Idle);
    }

    #[test]
    fn reply_retries_with_backoff_and_clears_on_dirty() {
        let initial = create_voice_reply_state(0);
        let connected = transition_voice_reply(
            initial,
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["bad".to_string()],
            },
        );
        let failed = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::FetchFailed {
                attempt: 1,
                session_id: "bad".to_string(),
            },
        );
        assert_eq!(failed.state.status, VoiceReplyStatus::Backoff);
        assert_eq!(
            failed.effects,
            vec![VoiceReplyEffect::Retry {
                attempt: 2,
                ms: RETRY_DELAY,
            }]
        );

        let retried = transition_voice_reply(
            failed.state,
            VoiceReplyEvent::RetryDue { attempt: 2 },
        );
        assert_eq!(
            retried.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "bad".to_string(),
            }
        );
        assert_eq!(retried.state.attempt, 3);

        let failed_again = transition_voice_reply(
            retried.state,
            VoiceReplyEvent::FetchFailed {
                attempt: 3,
                session_id: "bad".to_string(),
            },
        );
        assert_eq!(failed_again.state.status, VoiceReplyStatus::Backoff);
        assert_eq!(
            failed_again.effects,
            vec![VoiceReplyEffect::Retry {
                attempt: 4,
                ms: RETRY_DELAY * 2,
            }]
        );

        // 新的空闲事件清除失败记录并恢复立即读取。
        let dirty = transition_voice_reply(
            failed_again.state,
            VoiceReplyEvent::SessionsDirty {
                session_ids: vec!["bad".to_string()],
            },
        );
        assert_eq!(
            dirty.effects,
            vec![
                VoiceReplyEffect::WaitClear,
                VoiceReplyEffect::Fetch {
                    attempt: 5,
                    session_id: "bad".to_string(),
                    timeout: FETCH_TIMEOUT,
                },
            ]
        );
        assert_eq!(
            dirty.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "bad".to_string(),
            }
        );
        assert!(dirty.state.failures.is_empty());
        assert!(dirty.state.retry.is_empty());
    }

    #[test]
    fn reply_pauses_while_delegating_and_resumes_after() {
        let connected = transition_voice_reply(
            create_voice_reply_state(0),
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["s1".to_string()],
            },
        );
        let paused = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::DelegationsChanged { delegating: true },
        );
        assert_eq!(paused.effects, vec![VoiceReplyEffect::FetchAbort]);
        assert_eq!(paused.state.status, VoiceReplyStatus::Idle);
        assert_eq!(paused.state.sessions, vec!["s1".to_string()]);

        let resumed = transition_voice_reply(
            paused.state,
            VoiceReplyEvent::DelegationsChanged { delegating: false },
        );
        assert_eq!(
            resumed.effects,
            vec![VoiceReplyEffect::Fetch {
                attempt: 3,
                session_id: "s1".to_string(),
                timeout: FETCH_TIMEOUT,
            }]
        );
    }

    #[test]
    fn reply_commentary_replaces_code_and_truncates() {
        let reply = VoiceReply {
            session_id: "s1".to_string(),
            prompt_id: "p1".to_string(),
            title: "标题".to_string(),
            instruction: "指令".to_string(),
            message_id: "m1".to_string(),
            text: format!("前文```rust\nfn main() {{}}\n```后文{}", "长".repeat(900)),
        };
        let commentary = reply_commentary(&reply);
        assert!(commentary.starts_with("Result from session \"标题\", request \"指令\": 前文[code in session]后文"));
        let body = commentary
            .split(": 前文[code in session]后文")
            .nth(1)
            .expect("应包含正文");
        assert_eq!(body.chars().count(), 800 - "前文[code in session]后文".chars().count());
        assert!(!commentary.contains("```"));
    }
}
