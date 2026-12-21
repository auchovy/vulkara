//! 连接服务器屏幕（对应 `packages/app/src/servers/connect/screen.tsx`）。

use gpui::{
    ClickEvent, Context, Div, Entity, FocusHandle, FontWeight, KeyDownEvent, Render, SharedString,
    Window, div, prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

use super::connect::{
    ConnectMethod, ServerConnectDraft, ServerConnectEffect, ServerConnectErrorContext,
    ServerConnectEvent, ServerConnectField, ServerConnectState, ServerConnectSurface,
    ServerConnectTarget, ServerConnectView, create_server_connect_state, select_server_connect_view,
    transition_server_connect,
};

pub struct ConnectScreen {
    navigation: Entity<Navigation>,
    state: ServerConnectState,
    link_focus: FocusHandle,
    url_focus: FocusHandle,
    password_focus: FocusHandle,
}

impl ConnectScreen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let url = match navigation.read(cx).route() {
            Route::Connect { url } => url.clone(),
            _ => None,
        };

        let screen = Self {
            navigation,
            state: create_server_connect_state(ServerConnectTarget::Connect { url }),
            link_focus: cx.focus_handle(),
            url_focus: cx.focus_handle(),
            password_focus: cx.focus_handle(),
        };

        cx.observe(&screen.navigation, |this, navigation, cx| {
            let route = navigation.read(cx).route().clone();
            this.sync_route(&route, cx);
        })
        .detach();

        screen
    }

    /// 路由里的目标地址改变时重新开始一次连接，旧的错误和草稿不会带到新地址。
    fn sync_route(&mut self, route: &Route, cx: &mut Context<Self>) {
        let Route::Connect { url } = route else {
            return;
        };
        let ServerConnectTarget::Connect { url: current } = self.state.target() else {
            return;
        };

        if current != url {
            self.state = create_server_connect_state(ServerConnectTarget::Connect {
                url: url.clone(),
            });
            cx.notify();
        }
    }

    pub fn state(&self) -> &ServerConnectState {
        &self.state
    }

    pub fn view(&self) -> ServerConnectView {
        select_server_connect_view(
            &self.state,
            &ServerConnectErrorContext {
                surface: ServerConnectSurface::Screen,
                page_href: None,
            },
        )
    }

    pub fn dispatch(
        &mut self,
        event: ServerConnectEvent,
        cx: &mut Context<Self>,
    ) -> Vec<ServerConnectEffect> {
        let transition = transition_server_connect(&self.state, event);
        self.state = transition.state;
        cx.notify();
        transition.effects
    }

    fn focus_for(&self, field: ServerConnectField) -> &FocusHandle {
        match field {
            ServerConnectField::Link => &self.link_focus,
            ServerConnectField::Url | ServerConnectField::Name => &self.url_focus,
            ServerConnectField::Password => &self.password_focus,
        }
    }

    fn field_value(&self, field: ServerConnectField) -> String {
        let draft = self.state.draft();

        match field {
            ServerConnectField::Link => draft.link.clone(),
            ServerConnectField::Url => draft.url.clone(),
            ServerConnectField::Name => draft.name.clone(),
            ServerConnectField::Password => draft.password.clone(),
        }
    }

    fn on_field_key(
        &mut self,
        field: ServerConnectField,
        event: &KeyDownEvent,
        cx: &mut Context<Self>,
    ) {
        let view = self.view();

        if view.disabled {
            return;
        }

        let key = event.keystroke.key.to_lowercase();

        if key == "enter" || key == "return" {
            if view.can_submit {
                self.dispatch(ServerConnectEvent::Submitted, cx);
            }
            return;
        }

        if key == "backspace" {
            let mut value = self.field_value(field);

            if value.pop().is_some() {
                self.dispatch(ServerConnectEvent::FieldChanged { field, value }, cx);
            }
            return;
        }

        if key == "escape" {
            return;
        }

        if let Some(ch) = event.keystroke.key_char.as_deref() {
            if !ch.is_empty() && !ch.chars().any(|ch| ch.is_control()) {
                let mut value = self.field_value(field);
                value.push_str(ch);
                self.dispatch(ServerConnectEvent::FieldChanged { field, value }, cx);
            }
        }
    }

    fn input_view(
        &self,
        theme: &Theme,
        field: ServerConnectField,
        label: &str,
        placeholder: &str,
        disabled: bool,
        error_field: Option<ServerConnectField>,
        cx: &mut Context<Self>,
    ) -> Div {
        let value = self.field_value(field);
        let empty = value.is_empty();
        let shown = if empty {
            placeholder.to_string()
        } else {
            value
        };
        let invalid = error_field == Some(field);
        let focus = self.focus_for(field).clone();
        let id = format!("server-connect-{}", field.id());
        let on_key = cx.listener(move |this, event: &KeyDownEvent, _, cx| {
            this.on_field_key(field, event, cx);
        });
        let on_click = cx.listener(move |this, _: &ClickEvent, window, cx| {
            let focus = this.focus_for(field).clone();
            window.focus(&focus, cx);
        });

        let input = div()
            .id(SharedString::from(id))
            .h(px(36.))
            .px(px(10.))
            .flex()
            .items_center()
            .rounded(theme.layout.menu_item_radius)
            .border(px(1.))
            .border_color(if invalid {
                theme.colors.accent
            } else {
                theme.colors.hairline
            })
            .bg(theme.colors.raised_bg)
            .text_size(px(13.))
            .text_color(if empty {
                theme.colors.text_muted
            } else {
                theme.colors.text_base
            })
            .when(!disabled, |el| {
                el.track_focus(&focus)
                    .on_key_down(on_key)
                    .on_click(on_click)
            })
            .child(shown);

        div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_secondary)
                    .child(label.to_string()),
            )
            .child(input)
    }

    fn method_switch(
        &self,
        theme: &Theme,
        draft: &ServerConnectDraft,
        disabled: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let is_password = draft.method == ConnectMethod::Password;
        let next = if is_password {
            ConnectMethod::Link
        } else {
            ConnectMethod::Password
        };
        let prompt = if is_password {
            "有配对链接？"
        } else {
            "没有配对链接？"
        };
        let action = if is_password {
            "使用配对链接"
        } else {
            "使用密码"
        };
        let on_click = cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.dispatch(
                ServerConnectEvent::MethodChanged { method: next },
                cx,
            );
        });

        div()
            .flex()
            .flex_row()
            .items_center()
            .justify_end()
            .gap(px(6.))
            .text_size(px(13.))
            .child(
                div()
                    .text_color(theme.colors.text_muted)
                    .child(prompt),
            )
            .child(
                div()
                    .id("server-connect-method")
                    .px(px(8.))
                    .py(px(4.))
                    .rounded(theme.layout.menu_item_radius)
                    .text_color(if disabled {
                        theme.colors.text_muted
                    } else {
                        theme.colors.accent
                    })
                    .when(!disabled, |el| {
                        el.cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_click)
                    })
                    .child(action),
            )
    }
}

impl Render for ConnectScreen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let view = self.view();

        if self.state.status() == super::connect::ServerConnectStatus::Closed {
            return div().size_full().bg(theme.colors.main_bg);
        }

        let is_password = view.draft.method == ConnectMethod::Password;
        let description = if is_password {
            "输入服务器的地址和密码，然后连接。"
        } else {
            "粘贴配对链接，或扫描服务器上的二维码。"
        };
        let link_input = (!is_password).then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Link,
                "配对链接",
                "http://192.168.1.2:4096/auth/connect/…",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let url_input = is_password.then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Url,
                "服务器 URL",
                "http://localhost:4096",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let password_input = is_password.then(|| {
            self.input_view(
                &theme,
                ServerConnectField::Password,
                "密码（可选）",
                "密码",
                view.disabled,
                view.error_field,
                cx,
            )
        });
        let on_submit = cx.listener(|this, _: &ClickEvent, _, cx| {
            let view = this.view();

            if !view.disabled && view.can_submit {
                this.dispatch(ServerConnectEvent::Submitted, cx);
            }
        });
        let method_switch = self.method_switch(&theme, &view.draft, view.disabled, cx);
        let submit_label = if view.busy { "正在检查…" } else { "连接" };
        let error = view.error.clone();

        div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(
                div()
                    .w(px(420.))
                    .flex()
                    .flex_col()
                    .gap(px(16.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(6.))
                            .child(
                                div()
                                    .text_size(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("连接到这台服务器"),
                            )
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(theme.colors.text_secondary)
                                    .child(description),
                            ),
                    )
                    .when_some(link_input, |el, input| el.child(input))
                    .when_some(url_input, |el, input| el.child(input))
                    .when_some(password_input, |el, input| {
                        el.child(input).child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child("留空可查看密码；密码可在服务器上运行 vulkara service get password 获取。"),
                        )
                    })
                    .when_some(error, |el, message| {
                        el.child(
                            div()
                                .text_size(px(12.))
                                .text_color(theme.colors.accent)
                                .child(message),
                        )
                    })
                    .child(
                        div()
                            .id("server-connect-submit")
                            .h(px(38.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(theme.layout.menu_item_radius)
                            .bg(theme.colors.accent)
                            .text_color(theme.colors.main_bg)
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .when(view.disabled || !view.can_submit, |el| {
                                el.opacity(0.4)
                            })
                            .when(!view.disabled && view.can_submit, |el| {
                                el.cursor_pointer()
                                    .hover(|style| style.opacity(0.9))
                                    .on_click(on_submit)
                            })
                            .child(submit_label),
                    )
                    .child(method_switch)
                    .when(!is_password, |el| {
                        el.child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(6.))
                                .pt(px(4.))
                                .child(
                                    div()
                                        .text_size(px(12.))
                                        .text_color(theme.colors.text_muted)
                                        .child("在服务器终端运行以下命令即可获取配对链接和二维码。"),
                                )
                                .child(
                                    div()
                                        .px(px(10.))
                                        .py(px(8.))
                                        .rounded(theme.layout.menu_item_radius)
                                        .bg(theme.colors.active_bg)
                                        .text_size(px(12.))
                                        .text_color(theme.colors.text_base)
                                        .child("vulkara pair"),
                                ),
                        )
                    }),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::servers::connect::ServerConnectStatus;

    #[test]
    fn screen_starts_in_editing_with_route_url() {
        let state = create_server_connect_state(ServerConnectTarget::Connect {
            url: Some("http://localhost:4096".to_string()),
        });

        assert_eq!(state.status(), ServerConnectStatus::Editing);
        assert_eq!(state.draft().method, ConnectMethod::Link);
        assert_eq!(state.draft().url, "http://localhost:4096");

        let empty = create_server_connect_state(ServerConnectTarget::Connect {
            url: None,
        });
        assert_eq!(empty.draft().url, "");
    }
}
