//! 服务端事件流：把 SSE 字节流解码为 [`Event`]。

use std::collections::VecDeque;
use std::pin::Pin;
use std::task::{Context, Poll};

use futures_util::{Stream, StreamExt, stream};
use protocol::event::Event;

use crate::error::ClientError;
use crate::transport::SseParser;

/// `GET /api/event` 的事件流，每次产出一个已反序列化的事件。
pub struct EventStream {
    inner: Pin<Box<dyn Stream<Item = Result<Event, ClientError>> + Send>>,
}

struct StreamState<S> {
    source: Pin<Box<S>>,
    parser: SseParser,
    queue: VecDeque<Result<Event, ClientError>>,
}

impl EventStream {
    /// 包装上游字节流；传输错误与帧解析错误均以 `Err` 产出。
    pub(crate) fn new<S, B>(source: S) -> Self
    where
        S: Stream<Item = Result<B, reqwest::Error>> + Send + 'static,
        B: AsRef<[u8]> + Send + 'static,
    {
        let state = StreamState {
            source: Box::pin(source),
            parser: SseParser::default(),
            queue: VecDeque::new(),
        };
        let stream = stream::unfold(state, |mut state| async move {
            loop {
                if let Some(item) = state.queue.pop_front() {
                    return Some((item, state));
                }
                match state.source.next().await {
                    Some(Ok(chunk)) => {
                        let frames = state.parser.push(chunk.as_ref());
                        state.queue.extend(frames.into_iter().map(decode_event));
                    }
                    Some(Err(error)) => {
                        let error = ClientError::Transport(error.to_string());
                        return Some((Err(error), state));
                    }
                    None => return None,
                }
            }
        });
        Self {
            inner: Box::pin(stream),
        }
    }
}

fn decode_event(frame: Result<String, ClientError>) -> Result<Event, ClientError> {
    let payload = frame?;
    serde_json::from_str(&payload)
        .map_err(|error| ClientError::Decode(format!("invalid event JSON: {error}")))
}

impl Stream for EventStream {
    type Item = Result<Event, ClientError>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.get_mut().inner.as_mut().poll_next(cx)
    }
}

#[cfg(test)]
mod tests {
    use futures_util::{StreamExt, stream};
    use protocol::event::Event;
    use protocol::id::SessionId;
    use protocol::session::SessionInfo;

    use super::EventStream;
    use crate::error::ClientError;

    fn session_created_json() -> String {
        serde_json::to_string(&Event::SessionCreated {
            session: SessionInfo {
                id: SessionId::new("ses_test"),
                title: Some("demo".to_owned()),
                created_at: 1,
                updated_at: 2,
            },
        })
        .unwrap()
    }

    #[tokio::test]
    async fn decodes_event_split_across_chunks() {
        let payload = session_created_json();
        let frame = format!("data: {payload}\n\n");
        let bytes = frame.into_bytes();
        let split = payload.len() / 2;
        let chunks: Vec<Result<Vec<u8>, reqwest::Error>> =
            vec![Ok(bytes[..split].to_vec()), Ok(bytes[split..].to_vec())];
        let events: Vec<_> = EventStream::new(stream::iter(chunks)).collect().await;
        assert!(matches!(
            events.as_slice(),
            [Ok(Event::SessionCreated { .. })]
        ));
    }

    #[tokio::test]
    async fn yields_decode_error_and_continues() {
        let payload = session_created_json();
        let text = format!(": ping\n\ndata: not-json\n\ndata: {payload}\n\n");
        let chunks = vec![Ok::<Vec<u8>, reqwest::Error>(text.into_bytes())];
        let events: Vec<_> = EventStream::new(stream::iter(chunks)).collect().await;
        assert_eq!(events.len(), 2);
        assert!(matches!(events[0], Err(ClientError::Decode(_))));
        assert!(matches!(events[1], Ok(Event::SessionCreated { .. })));
    }
}
