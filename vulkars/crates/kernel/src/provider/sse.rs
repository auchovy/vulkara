//! 增量 SSE 帧解码：按行拆分，在空行处汇总 `event` 与 `data` 负载。

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SseFrame {
    pub(crate) event: Option<String>,
    pub(crate) data: String,
}

#[derive(Default)]
pub(crate) struct SseDecoder {
    pending: Vec<u8>,
    event: Option<String>,
    data: Vec<String>,
}

impl SseDecoder {
    /// 喂入一段字节，返回本次新完成的帧；注释与空 data 帧被丢弃。
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Vec<SseFrame> {
        self.pending.extend_from_slice(chunk);
        let mut frames = Vec::new();
        while let Some(index) = self.pending.iter().position(|&byte| byte == b'\n') {
            let mut line: Vec<u8> = self.pending.drain(..=index).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            self.process_line(&line, &mut frames);
        }
        frames
    }

    fn process_line(&mut self, line: &[u8], frames: &mut Vec<SseFrame>) {
        if line.is_empty() {
            self.flush(frames);
            return;
        }
        let Ok(line) = std::str::from_utf8(line) else {
            return;
        };
        if let Some(rest) = line.strip_prefix("event:") {
            self.event = Some(rest.trim().to_owned());
            return;
        }
        if let Some(rest) = line.strip_prefix("data:") {
            let payload = rest.strip_prefix(' ').unwrap_or(rest);
            self.data.push(payload.to_owned());
        }
    }

    fn flush(&mut self, frames: &mut Vec<SseFrame>) {
        if self.data.is_empty() {
            self.event = None;
            return;
        }
        let data = self.data.join("\n");
        self.data.clear();
        // Anthropic 在 `event:` 行声明事件名；OpenAI 只给 `data:` 行。
        let event = self.event.take().filter(|event| !event.is_empty());
        frames.push(SseFrame { event, data });
    }
}

#[cfg(test)]
mod tests {
    use super::SseDecoder;

    #[test]
    fn decodes_split_frames_and_event_names() {
        let mut decoder = SseDecoder::default();
        assert!(decoder.push(b"event: content_block_delta\ndata: {\"a\":").is_empty());
        let frames = decoder.push(b"1}\n\n: ping\n\ndata: [DONE]\n\n");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].event.as_deref(), Some("content_block_delta"));
        assert_eq!(frames[0].data, r#"{"a":1}"#);
        assert_eq!(frames[1].event, None);
        assert_eq!(frames[1].data, "[DONE]");
    }
}
