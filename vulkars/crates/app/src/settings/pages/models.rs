//! 模型设置分页（对应 `packages/app/src/settings/models/models.tsx`）。

use gpui::{AnyElement, Context, IntoElement, div, prelude::*};

use ui::theme::Theme;

use crate::navigation::SettingsPage;
use crate::settings::Screen;

use super::{
    action_button, chip, empty_state, navigate_button, note, page_body, page_header, row, section,
};

pub(crate) fn render(_screen: &Screen, theme: &Theme, cx: &mut Context<Screen>) -> AnyElement {
    let current_model = row(theme, "当前模型", "在会话中选择默认使用的模型。").child(chip(
        theme,
        "自动选择",
    ));

    let actions = div()
        .flex()
        .items_center()
        .gap_2()
        .child(action_button(
            theme,
            ("settings-models-enable-all", 0),
            "启用所有模型",
            |_| {},
            cx,
        ))
        .child(action_button(
            theme,
            ("settings-models-disable-all", 0),
            "禁用所有模型",
            |_| {},
            cx,
        ));
    let visibility = row(
        theme,
        "模型可见性",
        "启用或禁用模型中显示的全部模型。",
    )
    .child(actions);

    let empty = empty_state(
        theme,
        "暂无可用模型",
        "连接提供商后，可用模型会显示在这里。",
    );

    page_body(vec![
        page_header(theme, "模型", "可在此处配置模型设置。").into_any_element(),
        section(
            theme,
            Some("当前模型"),
            vec![current_model.into_any_element()],
        )
        .into_any_element(),
        section(
            theme,
            Some("模型列表"),
            vec![visibility.into_any_element(), empty.into_any_element()],
        )
        .into_any_element(),
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(navigate_button(
                theme,
                ("settings-models-providers", 0),
                "管理提供商",
                SettingsPage::Providers,
                cx,
            ))
            .into_any_element(),
        note(
            theme,
            "模型目录由当前连接的服务器提供；启用与禁用操作需等待目录接入。",
        )
        .into_any_element(),
    ])
    .into_any_element()
}
