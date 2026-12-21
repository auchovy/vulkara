//! 会话输入队列（对应 TS `SessionInbox`）：尚未投递给会话执行的条目。
//!
//! 本模块只依赖 [`SessionStore`] 与 [`EventBus`]，不持有运行时状态，便于
//! `runtime.rs` 同步调用。存储行把类型、载荷与投递方式分开保存；这里负责
//! 组装协议类型、校验归属，并把变更写入 durable 会话日志。
//!
//! 简化说明：
//! - TS 的 durable 事件由总线投影器落库；这里先执行存储变更，再写日志，
//!   两者不在同一事务中。
//! - `user` 载荷中的文件不对外部化到 blob 表，直接以 JSON 保存。
//! - `session.inbox.cancelled` 省略了跨会话取消才有的 `by` 字段。
//! - 入队接口由存储生成 id，不复现 TS 的 `reconcile` 与重复压缩去重。

use protocol::id::{MessageId, SessionId};
use protocol::inbox::{CompactionPayload, InboxDelivery, InboxInfo, InboxItem};
use protocol::inbox::{InboxTime, MovePayload, SyntheticPayload, UserPayload};
use serde::de::DeserializeOwned;
use serde_json::json;

use crate::bus::EventBus;
use crate::error::KernelError;
use crate::store::{InboxEntry, SessionStore};

/// 把一条待办输入加入会话队列，并确认会话存在且未归档。
///
/// TS 中 `prompt`、合成消息、压缩等入口都经由 `Session.getOpen` 拒绝归档会话，
/// 因此这里同样以 [`KernelError::SessionArchived`] 拒绝已归档会话。
pub(crate) fn enqueue(
    store: &dyn SessionStore,
    bus: &EventBus,
    session_id: &SessionId,
    item: InboxItem,
) -> Result<InboxInfo, KernelError> {
    let session = store
        .load(session_id)?
        .ok_or_else(|| KernelError::SessionNotFound(session_id.clone()))?;
    if session.archived {
        return Err(KernelError::SessionArchived(session_id.clone()));
    }
    let kind = item.kind();
    let delivery = item.delivery().as_str();
    let payload = payload_json(&item)?;
    let entry = store.inbox_enqueue(session_id, kind, &payload, delivery)?;
    bus.record(
        store,
        session_id,
        "session.inbox.enqueued",
        json!({
            "sessionID": session_id,
            "inboxID": &entry.id,
            "item": &item,
        }),
    )?;
    Ok(InboxInfo {
        id: entry.id,
        session_id: session_id.clone(),
        time: InboxTime {
            created: entry.time_created,
        },
        item,
    })
}

/// 读取会话的全部待办条目，按入队顺序排列。
pub(crate) fn list(
    store: &dyn SessionStore,
    session_id: &SessionId,
) -> Result<Vec<InboxInfo>, KernelError> {
    store
        .inbox_list(session_id)?
        .into_iter()
        .map(info_from_entry)
        .collect()
}

/// 查询会话内指定条目；条目不存在或属于其他会话时返回 `None`。
#[cfg(test)]
pub(crate) fn get(
    store: &dyn SessionStore,
    session_id: &SessionId,
    inbox_id: &MessageId,
) -> Result<Option<InboxInfo>, KernelError> {
    find_entry(store, session_id, inbox_id)?
        .map(info_from_entry)
        .transpose()
}

/// 取消会话内指定的待办条目。
///
/// 与 TS 一致，取消本身不校验归档状态。
pub(crate) fn cancel(
    store: &dyn SessionStore,
    bus: &EventBus,
    session_id: &SessionId,
    inbox_id: &MessageId,
) -> Result<(), KernelError> {
    if find_entry(store, session_id, inbox_id)?.is_none() {
        return Err(not_found(inbox_id));
    }
    if !store.inbox_remove(inbox_id)? {
        return Err(not_found(inbox_id));
    }
    bus.record(
        store,
        session_id,
        "session.inbox.cancelled",
        json!({
            "sessionID": session_id,
            "inboxID": inbox_id,
        }),
    )?;
    Ok(())
}

/// 修改会话内指定条目的投递方式。
///
/// TS 只有在改为 `steer` 时才拒绝归档会话，改为 `kinbox` 允许；这里保持
/// 中性，归档校验留给调用方按具体变更决定。
pub(crate) fn update_delivery(
    store: &dyn SessionStore,
    bus: &EventBus,
    session_id: &SessionId,
    inbox_id: &MessageId,
    delivery: InboxDelivery,
) -> Result<(), KernelError> {
    if find_entry(store, session_id, inbox_id)?.is_none() {
        return Err(not_found(inbox_id));
    }
    if !store.inbox_update_delivery(inbox_id, delivery.as_str())? {
        return Err(not_found(inbox_id));
    }
    bus.record(
        store,
        session_id,
        "session.inbox.delivery.changed",
        json!({
            "sessionID": session_id,
            "inboxID": inbox_id,
            "delivery": delivery.as_str(),
        }),
    )?;
    Ok(())
}

fn find_entry(
    store: &dyn SessionStore,
    session_id: &SessionId,
    inbox_id: &MessageId,
) -> Result<Option<InboxEntry>, KernelError> {
    Ok(store
        .inbox_list(session_id)?
        .into_iter()
        .find(|entry| &entry.id == inbox_id))
}

fn not_found(inbox_id: &MessageId) -> KernelError {
    KernelError::InvalidRequest(format!("inbox item not found: {inbox_id}"))
}

/// 只序列化与条目类型对应的载荷对象，`type` 与 `delivery` 由存储列保存。
fn payload_json(item: &InboxItem) -> Result<String, KernelError> {
    let encoded = match item {
        InboxItem::User { payload, .. } => serde_json::to_string(payload),
        InboxItem::Synthetic { payload, .. } => serde_json::to_string(payload),
        InboxItem::Compaction { payload, .. } => serde_json::to_string(payload),
        InboxItem::Move { payload, .. } => serde_json::to_string(payload),
    };
    encoded.map_err(|error| {
        let message = format!("encode inbox payload: {error}");
        KernelError::Storage(message)
    })
}

fn info_from_entry(entry: InboxEntry) -> Result<InboxInfo, KernelError> {
    let delivery = InboxDelivery::parse(&entry.delivery).ok_or_else(|| {
        let message = format!("invalid inbox delivery: {}", entry.delivery);
        KernelError::Storage(message)
    })?;
    let item = match entry.kind.as_str() {
        "user" => InboxItem::User {
            payload: decode::<UserPayload>(&entry.payload)?,
            delivery,
        },
        "synthetic" => InboxItem::Synthetic {
            payload: decode::<SyntheticPayload>(&entry.payload)?,
            delivery,
        },
        "compaction" => InboxItem::Compaction {
            payload: decode::<CompactionPayload>(&entry.payload)?,
            delivery,
        },
        "move" => InboxItem::Move {
            payload: decode::<MovePayload>(&entry.payload)?,
            delivery,
        },
        kind => {
            return Err(KernelError::Storage(format!(
                "unknown inbox item kind: {kind}"
            )));
        }
    };
    Ok(InboxInfo {
        id: entry.id,
        session_id: entry.session_id,
        time: InboxTime {
            created: entry.time_created,
        },
        item,
    })
}

fn decode<T: DeserializeOwned>(payload: &str) -> Result<T, KernelError> {
    serde_json::from_str(payload).map_err(|error| {
        let message = format!("corrupt inbox payload: {error}");
        KernelError::Storage(message)
    })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::{Value, json};

    use super::*;
    use crate::session::Session;
    use crate::store::MemoryStore;

    fn assert_not_found(error: KernelError, expected: &str) {
        match error {
            KernelError::InvalidRequest(message) => {
                assert_eq!(message, expected);
            }
            other => panic!("unexpected error: {other}"),
        }
    }

    fn save_session(store: &MemoryStore, id: &str) -> SessionId {
        let session_id = SessionId::new(id);
        store.save(&Session::new(session_id.clone(), None)).unwrap();
        session_id
    }

    fn user_item(text: &str, delivery: InboxDelivery) -> InboxItem {
        InboxItem::User {
            payload: UserPayload {
                text: text.to_owned(),
                files: Some(vec![json!({"name": "a.txt"})]),
                agents: None,
                skills: None,
                metadata: Some(BTreeMap::from([("k".into(), json!(1))])),
            },
            delivery,
        }
    }

    fn synthetic_item(text: &str, delivery: InboxDelivery) -> InboxItem {
        InboxItem::Synthetic {
            payload: SyntheticPayload {
                text: text.to_owned(),
                description: Some("desc".to_owned()),
                metadata: None,
            },
            delivery,
        }
    }

    fn compaction_item(delivery: InboxDelivery) -> InboxItem {
        InboxItem::Compaction {
            payload: CompactionPayload {},
            delivery,
        }
    }

    fn move_item(project_id: &str, delivery: InboxDelivery) -> InboxItem {
        InboxItem::Move {
            payload: MovePayload {
                project_id: project_id.to_owned(),
                location: None,
                subpath: Some("sub".to_owned()),
            },
            delivery,
        }
    }

    #[test]
    fn enqueue_list_roundtrips_order_and_payloads() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let session_id = save_session(&store, "ses_inbox");
        let items = vec![
            user_item("hello", InboxDelivery::Steer),
            synthetic_item("syn", InboxDelivery::Kinbox),
            compaction_item(InboxDelivery::Kinbox),
            move_item("prj_a", InboxDelivery::Steer),
        ];

        let admitted: Vec<InboxInfo> = items
            .iter()
            .cloned()
            .map(|item| enqueue(&store, &bus, &session_id, item).unwrap())
            .collect();

        let listed = list(&store, &session_id).unwrap();
        assert_eq!(listed, admitted);
        for (info, item) in listed.iter().zip(items) {
            assert_eq!(info.session_id, session_id);
            assert_eq!(info.item, item);
            assert_eq!(
                get(&store, &session_id, &info.id).unwrap(),
                Some(info.clone())
            );
        }

        // 存储列只保存载荷对象本身，不包含 type/delivery。
        let rows = store.inbox_list(&session_id).unwrap();
        assert_eq!(rows.len(), 4);
        let row = &rows[0];
        let user: UserPayload = serde_json::from_str(&row.payload).unwrap();
        assert_eq!(user.text, "hello");
        assert_eq!(rows[0].kind, "user");
        assert_eq!(rows[0].delivery, "steer");
        assert_eq!(rows[2].payload, "{}");
    }

    #[test]
    fn enqueue_records_durable_event() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let session_id = save_session(&store, "ses_event");
        let item = user_item("hi", InboxDelivery::Steer);

        let info = enqueue(&store, &bus, &session_id, item).unwrap();
        let events = store.load_events(session_id.as_str(), 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "session.inbox.enqueued");
        let data: Value = serde_json::from_str(&events[0].data).unwrap();
        assert_eq!(data["sessionID"], json!("ses_event"));
        assert_eq!(data["inboxID"], json!(info.id.as_str()));
        assert_eq!(data["item"]["type"], json!("user"));
        assert_eq!(data["item"]["delivery"], json!("steer"));
        assert_eq!(data["item"]["payload"]["text"], json!("hi"));
    }

    #[test]
    fn cancel_removes_entry_and_records_event() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let session_id = save_session(&store, "ses_cancel");
        let first = enqueue(
            &store,
            &bus,
            &session_id,
            synthetic_item("one", InboxDelivery::Kinbox),
        )
        .unwrap();
        let second = enqueue(
            &store,
            &bus,
            &session_id,
            synthetic_item("two", InboxDelivery::Kinbox),
        )
        .unwrap();

        cancel(&store, &bus, &session_id, &first.id).unwrap();
        assert!(get(&store, &session_id, &first.id).unwrap().is_none());
        assert_eq!(list(&store, &session_id).unwrap(), vec![second]);

        let events = store.load_events(session_id.as_str(), 0).unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[2].event_type, "session.inbox.cancelled");
        let data: Value = serde_json::from_str(&events[2].data).unwrap();
        assert_eq!(data["sessionID"], json!("ses_cancel"));
        assert_eq!(data["inboxID"], json!(first.id.as_str()));
        assert!(data.get("by").is_none());
    }

    #[test]
    fn update_delivery_changes_row_and_records_event() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let session_id = save_session(&store, "ses_delivery");
        let info = enqueue(
            &store,
            &bus,
            &session_id,
            user_item("move me", InboxDelivery::Steer),
        )
        .unwrap();

        let update = |delivery| update_delivery(&store, &bus, &session_id, &info.id, delivery);
        update(InboxDelivery::Kinbox).unwrap();
        let listed = list(&store, &session_id).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].item.delivery(), InboxDelivery::Kinbox);

        let events = store.load_events(session_id.as_str(), 0).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].event_type, "session.inbox.delivery.changed");
        let data: Value = serde_json::from_str(&events[1].data).unwrap();
        assert_eq!(data["sessionID"], json!("ses_delivery"));
        assert_eq!(data["inboxID"], json!(info.id.as_str()));
        assert_eq!(data["delivery"], json!("kinbox"));
    }

    #[test]
    fn enqueue_rejects_missing_and_archived_sessions() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let missing = SessionId::new("ses_missing");
        let error = enqueue(
            &store,
            &bus,
            &missing,
            synthetic_item("x", InboxDelivery::Kinbox),
        )
        .unwrap_err();
        assert!(matches!(error, KernelError::SessionNotFound(_)));

        let archived_id = SessionId::new("ses_archived");
        let mut session = Session::new(archived_id.clone(), None);
        session.archived = true;
        store.save(&session).unwrap();
        let error = enqueue(
            &store,
            &bus,
            &archived_id,
            synthetic_item("x", InboxDelivery::Kinbox),
        )
        .unwrap_err();
        assert!(matches!(error, KernelError::SessionArchived(_)));
        assert!(list(&store, &archived_id).unwrap().is_empty());
    }

    #[test]
    fn mutation_checks_session_ownership() {
        let store = MemoryStore::new();
        let bus = EventBus::new();
        let owner = save_session(&store, "ses_owner");
        let other = save_session(&store, "ses_other");
        let info = enqueue(
            &store,
            &bus,
            &owner,
            synthetic_item("mine", InboxDelivery::Steer),
        )
        .unwrap();

        let expected = format!("inbox item not found: {}", info.id);
        let error = cancel(&store, &bus, &other, &info.id).unwrap_err();
        assert_not_found(error, &expected);
        let update = |delivery| update_delivery(&store, &bus, &other, &info.id, delivery);
        let error = update(InboxDelivery::Kinbox).unwrap_err();
        assert_not_found(error, &expected);

        let missing = MessageId::new("msg_missing");
        let error = cancel(&store, &bus, &owner, &missing).unwrap_err();
        assert!(matches!(error, KernelError::InvalidRequest(_)));

        // 归属不匹配的请求不得改动原条目。
        assert_eq!(list(&store, &owner).unwrap(), vec![info]);
        let events = store.load_events(owner.as_str(), 0).unwrap();
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn list_reports_unknown_or_corrupt_rows_as_storage_errors() {
        let store = MemoryStore::new();

        let bad_kind = save_session(&store, "ses_kind");
        store
            .inbox_enqueue(&bad_kind, "bogus", "{}", "steer")
            .unwrap();
        let error = list(&store, &bad_kind).unwrap_err();
        assert!(matches!(error, KernelError::Storage(_)));

        let bad_payload = save_session(&store, "ses_payload");
        store
            .inbox_enqueue(&bad_payload, "user", "{not json", "steer")
            .unwrap();
        let error = list(&store, &bad_payload).unwrap_err();
        assert!(matches!(error, KernelError::Storage(_)));

        let bad_delivery = save_session(&store, "ses_delivery");
        store
            .inbox_enqueue(&bad_delivery, "synthetic", "{}", "nowhere")
            .unwrap();
        let error = list(&store, &bad_delivery).unwrap_err();
        assert!(matches!(error, KernelError::Storage(_)));
    }
}
