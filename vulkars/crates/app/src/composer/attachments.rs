//! 附件条：文件 chip、图片与文档占位、移除按钮和上传进度样式。
//!
//! 对应 Electron 侧 `packages/app/src/composer/attachments/attachments.ts`
//! 与 `attachments/uploads.tsx` 的呈现部分。

use gpui::{
    App, ClickEvent, Div, Rgba, Stateful, Window, div, prelude::*, px,
};

use ui::theme::Theme;

use super::model::{Attachment, AttachmentKind, UploadState};

/// 点击回调；由宿主通过 `Context::listener` 生成。
pub type ClickHandler =
    Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

/// 渲染附件条；`on_remove` 为每条附件生成移除按钮的点击回调。
pub fn render(
    theme: &Theme,
    attachments: &[Attachment],
    on_remove: impl Fn(u64) -> ClickHandler,
) -> Stateful<Div> {
    div()
        .id("composer-attachments")
        .w_full()
        .flex()
        .flex_wrap()
        .items_center()
        .gap_2()
        .children(attachments.iter().map(|attachment| {
            chip(theme, attachment, on_remove(attachment.id))
        }))
}

fn chip(
    theme: &Theme,
    attachment: &Attachment,
    on_remove: ClickHandler,
) -> Stateful<Div> {
    div()
        .id(format!("composer-attachment-{}", attachment.id))
        .h(px(30.))
        .pl(px(4.))
        .pr(px(4.))
        .flex()
        .items_center()
        .gap_2()
        .rounded_lg()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.active_bg)
        .child(kind_badge(theme, attachment.kind))
        .child(
            div()
                .max_w(px(150.))
                .truncate()
                .text_size(px(12.))
                .line_height(px(16.))
                .text_color(theme.colors.text_base)
                .child(attachment.name.clone()),
        )
        .child(detail(theme, attachment))
        .child(remove_button(theme, attachment.id, on_remove))
}

fn kind_badge(theme: &Theme, kind: AttachmentKind) -> Div {
    let (glyph, color) = match kind {
        AttachmentKind::Image => ("◫", theme.colors.accent),
        AttachmentKind::Document => ("▤", theme.colors.text_secondary),
        AttachmentKind::File => ("▧", theme.colors.text_secondary),
    };
    div()
        .size(px(22.))
        .flex_shrink_0()
        .rounded_md()
        .flex()
        .items_center()
        .justify_center()
        .bg(theme.colors.raised_bg)
        .text_size(px(12.))
        .line_height(px(16.))
        .text_color(color)
        .child(glyph)
}

fn detail(theme: &Theme, attachment: &Attachment) -> Div {
    match attachment.upload {
        UploadState::Ready => {
            small_text(format_size(attachment.size), theme.colors.text_muted)
        }
        UploadState::Failed => {
            small_text("上传失败".to_string(), theme.colors.text_secondary)
        }
        UploadState::Uploading(percent) => div()
            .flex()
            .items_center()
            .gap_1()
            .child(
                div()
                    .w(px(44.))
                    .h(px(3.))
                    .rounded_full()
                    .bg(theme.colors.hairline)
                    .child(
                        div()
                            .w(px(44. * f32::from(percent) / 100.))
                            .h(px(3.))
                            .rounded_full()
                            .bg(theme.colors.accent),
                    ),
            )
            .child(small_text(
                format!("{percent}%"),
                theme.colors.accent,
            )),
    }
}

fn small_text(text: String, color: Rgba) -> Div {
    div()
        .flex_shrink_0()
        .text_size(px(11.))
        .line_height(px(16.))
        .text_color(color)
        .child(text)
}

fn remove_button(
    theme: &Theme,
    id: u64,
    on_click: ClickHandler,
) -> Stateful<Div> {
    div()
        .id(format!("composer-attachment-remove-{id}"))
        .size(px(20.))
        .flex_shrink_0()
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(12.))
        .line_height(px(16.))
        .text_color(theme.colors.text_muted)
        .cursor_pointer()
        .hover(|style| {
            style
                .bg(theme.colors.hover_bg)
                .text_color(theme.colors.text_base)
        })
        .on_click(on_click)
        .child("×")
}

fn format_size(size: u64) -> String {
    const KB: f64 = 1024.;
    const MB: f64 = KB * 1024.;
    let bytes = size as f64;
    if bytes >= MB {
        format!("{:.1} MB", bytes / MB)
    } else if bytes >= KB {
        format!("{:.0} KB", bytes / KB)
    } else {
        format!("{size} B")
    }
}

#[cfg(test)]
mod tests {
    use super::format_size;

    #[test]
    fn formats_byte_sizes() {
        assert_eq!(format_size(512), "512 B");
        assert_eq!(format_size(2048), "2 KB");
        assert_eq!(format_size(1_572_864), "1.5 MB");
    }
}
