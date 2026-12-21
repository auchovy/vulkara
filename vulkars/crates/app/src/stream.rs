use std::ops::Range;
use std::time::Duration;

use gpui::{ScrollHandle, point, px};

pub const INTRO_TEXT: &str = "GPUI 是 Zed 团队开源的 GPU 加速界面框架，用 Rust 直接描绘窗口里的每一个像素。这里演示的是一个最简的流式输出界面：文本按字符陆续到达，视图随之增量更新，并自动滚动跟随最新的内容。在真实场景里，这段文本可以换成大模型的 token 流、持续写入的日志，或者子进程的 stdout。实现只需要三步：后台任务不断产生数据，更新视图状态，再通知界面重绘。GPUI 会根据新的状态重建元素树，只提交有变化的部分，每帧的开销都很小。点击标题栏右侧的「重新输出」，可以再看一遍。";

pub const CURSOR: &str = "▍";

/// 一段流式输出的状态：累积的文本、是否仍在输出，以及跟随底部的滚动句柄。
pub struct Stream {
    output: String,
    active: bool,
    scroll: ScrollHandle,
}

impl Stream {
    pub fn new() -> Self {
        Self {
            output: String::new(),
            active: false,
            scroll: ScrollHandle::new(),
        }
    }

    pub fn start(&mut self) {
        self.output.clear();
        self.active = true;
        self.scroll.set_offset(point(px(0.), px(0.)));
    }

    pub fn push(&mut self, ch: char) {
        self.output.push(ch);
    }

    pub fn finish(&mut self) {
        self.active = false;
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn scroll_handle(&self) -> &ScrollHandle {
        &self.scroll
    }

    pub fn scroll_to_bottom(&self) {
        self.scroll.scroll_to_bottom();
    }

    pub fn produced_chars(&self) -> usize {
        self.output.chars().count()
    }

    pub fn total_chars(&self) -> usize {
        INTRO_TEXT.chars().count()
    }

    /// 展示文本与光标高亮范围；只有输出中才附带光标。
    pub fn display(&self) -> (String, Option<Range<usize>>) {
        if !self.active {
            return (self.output.clone(), None);
        }

        let start = self.output.len();
        let text = format!("{}{CURSOR}", self.output);
        (text, Some(start..start + CURSOR.len()))
    }
}

/// 标点后停顿更久，让输出节奏接近真实模型。
pub fn pause_after(ch: char) -> Duration {
    let millis = if matches!(ch, '，' | '。' | '：' | '、' | '；') {
        110
    } else {
        22
    };
    Duration::from_millis(millis)
}
