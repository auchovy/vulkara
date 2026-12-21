//! 回合文件差异生成：runner 在工具修改文件前后采集内容，由这里的纯函数
//! 产出协议层 `FileDiffInfo`。无 I/O、无外部依赖。
#![allow(dead_code)] // runner 尚未接入，模块入口目前仅由单元测试调用。

use protocol::diff::{FileDiffInfo, FileDiffStatus};

/// 单文件补丁上限，与 TS `VcsPatch.MAX_PATCH_BYTES` 一致；超过时不再输出
/// hunk，只保留文件头并用 `more` 标记，避免产生不完整的多行补丁。
const MAX_PATCH_BYTES: usize = 10_000_000;

/// unified diff hunk 前后保留的上下文行数。
const CONTEXT_LINES: usize = 3;

/// Myers 搜索保留历史的编辑步数上限；超过后把中段按整段替换处理，防止
/// 极端输入占用过多内存。正常工具编辑的改动规模远低于此值。
const MAX_EDIT_STEPS: usize = 2048;

/// 生成文件差异；`None` 表示文件不存在，内容未变化时返回 `None`。
pub(crate) fn generate(
    file: &str,
    before: Option<&str>,
    after: Option<&str>,
) -> Option<FileDiffInfo> {
    generate_bytes(file, before.map(str::as_bytes), after.map(str::as_bytes))
}

/// 字节版本入口。任一侧包含 NUL 或不是合法 UTF-8 时按二进制处理：返回空
/// patch 与零行数统计，行为与 TS git diff 对二进制文件的结果一致。
pub(crate) fn generate_bytes(
    file: &str,
    before: Option<&[u8]>,
    after: Option<&[u8]>,
) -> Option<FileDiffInfo> {
    generate_bytes_with_limit(file, before, after, MAX_PATCH_BYTES)
}

/// 判断字节内容是否应按二进制处理。
pub(crate) fn is_binary(bytes: &[u8]) -> bool {
    bytes.contains(&0) || std::str::from_utf8(bytes).is_err()
}

fn generate_bytes_with_limit(
    file: &str,
    before: Option<&[u8]>,
    after: Option<&[u8]>,
    limit: usize,
) -> Option<FileDiffInfo> {
    let status = status_of(before, after)?;
    if let (Some(before), Some(after)) = (before, after) {
        if before == after {
            return None;
        }
    }
    if before.is_some_and(is_binary) || after.is_some_and(is_binary) {
        return Some(FileDiffInfo {
            file: file.to_owned(),
            patch: String::new(),
            additions: 0,
            deletions: 0,
            status,
            more: None,
        });
    }
    let old_lines = parse_lines(before.map(text_of).unwrap_or(""));
    let new_lines = parse_lines(after.map(text_of).unwrap_or(""));
    // CRLF 与 LF 的差异通过行文本比较被忽略，与 TS 的 --ignore-cr-at-eol 对齐。
    if before.is_some() && after.is_some() && old_lines == new_lines {
        return None;
    }
    let ops = diff_lines(&old_lines, &new_lines);
    let additions = ops
        .iter()
        .filter(|op| matches!(op, Op::Insert(_)))
        .count() as u64;
    let deletions = ops
        .iter()
        .filter(|op| matches!(op, Op::Delete(_)))
        .count() as u64;
    let header = patch_header(file, status);
    let body_limit = limit.saturating_sub(header.len());
    let (patch, more) = match render_hunks(&ops, CONTEXT_LINES, body_limit) {
        Some(body) if header.len() + body.len() <= limit => {
            (format!("{header}{body}"), None)
        }
        _ => (header, Some(true)),
    };
    Some(FileDiffInfo {
        file: file.to_owned(),
        patch,
        additions,
        deletions,
        status,
        more,
    })
}

fn text_of(bytes: &[u8]) -> &str {
    std::str::from_utf8(bytes).expect("is_binary 已排除非法 UTF-8")
}

fn status_of(
    before: Option<&[u8]>,
    after: Option<&[u8]>,
) -> Option<FileDiffStatus> {
    match (before, after) {
        (None, None) => None,
        (None, Some(_)) => Some(FileDiffStatus::Added),
        (Some(_), None) => Some(FileDiffStatus::Deleted),
        (Some(_), Some(_)) => Some(FileDiffStatus::Modified),
    }
}

fn patch_header(file: &str, status: FileDiffStatus) -> String {
    match status {
        FileDiffStatus::Added => format!("--- /dev/null\n+++ b/{file}\n"),
        FileDiffStatus::Deleted => format!("--- a/{file}\n+++ /dev/null\n"),
        FileDiffStatus::Modified => format!("--- a/{file}\n+++ b/{file}\n"),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Line<'a> {
    /// 行内容，不含换行符与行尾 CR。
    text: &'a str,
    newline: bool,
}

fn parse_lines(text: &str) -> Vec<Line<'_>> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split_inclusive('\n')
        .map(|segment| {
            let newline = segment.ends_with('\n');
            let body = if newline {
                &segment[..segment.len() - 1]
            } else {
                segment
            };
            Line {
                text: body.strip_suffix('\r').unwrap_or(body),
                newline,
            }
        })
        .collect()
}

#[derive(Clone, Copy)]
enum Op<'a> {
    Equal(Line<'a>),
    Delete(Line<'a>),
    Insert(Line<'a>),
}

fn diff_lines<'a>(old: &[Line<'a>], new: &[Line<'a>]) -> Vec<Op<'a>> {
    let prefix = old
        .iter()
        .zip(new)
        .take_while(|(a, b)| a == b)
        .count();
    let max_suffix = old.len().min(new.len()) - prefix;
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take(max_suffix)
        .take_while(|(a, b)| a == b)
        .count();
    let old_mid = &old[prefix..old.len() - suffix];
    let new_mid = &new[prefix..new.len() - suffix];
    let mut ops = Vec::with_capacity(old.len() + new.len());
    ops.extend(old[..prefix].iter().map(|line| Op::Equal(*line)));
    if old_mid.is_empty() {
        ops.extend(new_mid.iter().map(|line| Op::Insert(*line)));
    } else if new_mid.is_empty() {
        ops.extend(old_mid.iter().map(|line| Op::Delete(*line)));
    } else {
        myers(old_mid, new_mid, &mut ops);
    }
    let suffix_start = old.len() - suffix;
    ops.extend(old[suffix_start..].iter().map(|line| Op::Equal(*line)));
    ops
}

/// 行级 Myers 最短编辑脚本，保留中间路径用于回溯。
fn myers<'a>(old: &[Line<'a>], new: &[Line<'a>], out: &mut Vec<Op<'a>>) {
    let n = old.len() as i32;
    let m = new.len() as i32;
    let offset = n + m + 1;
    let mut v = vec![0i32; (2 * (n + m) + 3) as usize];
    let mut trace: Vec<Vec<i32>> = Vec::new();
    let mut found_at = None;
    for d in 0..=(n + m) as usize {
        if d > MAX_EDIT_STEPS {
            break;
        }
        let diagonal = d as i32;
        let mut snapshot = Vec::with_capacity(d + 1);
        let mut k = -diagonal;
        while k <= diagonal {
            let index = (k + offset) as usize;
            let from_below = k != diagonal && v[index - 1] < v[index + 1];
            let mut x = if k == -diagonal || from_below {
                v[index + 1]
            } else {
                v[index - 1] + 1
            };
            let mut y = x - k;
            while x < n && y < m && old[x as usize] == new[y as usize] {
                x += 1;
                y += 1;
            }
            v[index] = x;
            snapshot.push(x);
            if x >= n && y >= m {
                found_at = Some(d);
                break;
            }
            k += 2;
        }
        if found_at.is_some() {
            break;
        }
        trace.push(snapshot);
    }
    let Some(found_at) = found_at else {
        out.extend(old.iter().map(|line| Op::Delete(*line)));
        out.extend(new.iter().map(|line| Op::Insert(*line)));
        return;
    };
    let mut reversed = Vec::new();
    let mut x = n;
    let mut y = m;
    for d in (1..=found_at).rev() {
        let diagonal = d as i32;
        let k = x - y;
        let previous = &trace[d - 1];
        let at_previous = |value: i32| {
            let index = ((value + diagonal - 1) / 2) as usize;
            previous[index]
        };
        let previous_k = if k == -diagonal
            || (k != diagonal && at_previous(k - 1) < at_previous(k + 1))
        {
            k + 1
        } else {
            k - 1
        };
        let previous_x = at_previous(previous_k);
        let previous_y = previous_x - previous_k;
        let insert = previous_k == k + 1;
        let snake_start = if insert { previous_x } else { previous_x + 1 };
        for index in (snake_start..x).rev() {
            reversed.push(Op::Equal(old[index as usize]));
        }
        if insert {
            reversed.push(Op::Insert(new[previous_y as usize]));
        } else {
            reversed.push(Op::Delete(old[previous_x as usize]));
        }
        x = previous_x;
        y = previous_y;
    }
    for index in (0..x).rev() {
        reversed.push(Op::Equal(old[index as usize]));
    }
    out.extend(reversed.into_iter().rev());
}

#[derive(Clone, Copy)]
struct Change {
    op_start: usize,
    op_end: usize,
    old_start: usize,
    old_len: usize,
    new_start: usize,
    new_len: usize,
}

fn collect_changes(ops: &[Op<'_>]) -> Vec<Change> {
    let mut changes = Vec::new();
    let mut old_line = 0;
    let mut new_line = 0;
    let mut index = 0;
    while index < ops.len() {
        match ops[index] {
            Op::Equal(_) => {
                old_line += 1;
                new_line += 1;
                index += 1;
            }
            Op::Delete(_) | Op::Insert(_) => {
                let old_start = old_line;
                let new_start = new_line;
                let op_start = index;
                while index < ops.len() {
                    match ops[index] {
                        Op::Equal(_) => break,
                        Op::Delete(_) => old_line += 1,
                        Op::Insert(_) => new_line += 1,
                    }
                    index += 1;
                }
                changes.push(Change {
                    op_start,
                    op_end: index,
                    old_start,
                    old_len: old_line - old_start,
                    new_start,
                    new_len: new_line - new_start,
                });
            }
        }
    }
    changes
}

fn hunk_end(changes: &[Change], start: usize, context: usize) -> usize {
    let mut end = start + 1;
    while end < changes.len() {
        let previous = changes[end - 1];
        let previous_end = previous.old_start + previous.old_len;
        let gap = changes[end].old_start - previous_end;
        if gap > context.saturating_mul(2) {
            break;
        }
        end += 1;
    }
    end
}

fn render_hunks(
    ops: &[Op<'_>],
    context: usize,
    limit: usize,
) -> Option<String> {
    let changes = collect_changes(ops);
    let mut patch = String::new();
    let mut start = 0;
    while start < changes.len() {
        let end = hunk_end(&changes, start, context);
        append_hunk(&mut patch, ops, &changes[start..end], context, limit)?;
        start = end;
    }
    Some(patch)
}

fn append_hunk(
    patch: &mut String,
    ops: &[Op<'_>],
    changes: &[Change],
    context: usize,
    limit: usize,
) -> Option<()> {
    let first = changes.first()?;
    let last = changes.last()?;
    let leading = leading_context(ops, first.op_start, context);
    let trailing = trailing_context(ops, last.op_end, context);
    let old_start = first.old_start - leading;
    let new_start = first.new_start - leading;
    let old_len = last.old_start + last.old_len + trailing - old_start;
    let new_len = last.new_start + last.new_len + trailing - new_start;
    let old_line = line_start(old_start, old_len);
    let new_line = line_start(new_start, new_len);
    patch.push_str(&format!(
        "@@ -{old_line},{old_len} +{new_line},{new_len} @@\n"
    ));
    if patch.len() > limit {
        return None;
    }
    for op in &ops[first.op_start - leading..last.op_end + trailing] {
        append_op(patch, *op);
        if patch.len() > limit {
            return None;
        }
    }
    Some(())
}

fn line_start(start: usize, len: usize) -> usize {
    if len == 0 {
        start
    } else {
        start + 1
    }
}

fn leading_context(ops: &[Op<'_>], op_start: usize, context: usize) -> usize {
    ops[..op_start]
        .iter()
        .rev()
        .take(context)
        .take_while(|op| matches!(op, Op::Equal(_)))
        .count()
}

fn trailing_context(ops: &[Op<'_>], op_end: usize, context: usize) -> usize {
    ops[op_end..]
        .iter()
        .take(context)
        .take_while(|op| matches!(op, Op::Equal(_)))
        .count()
}

fn append_op(patch: &mut String, op: Op<'_>) {
    let (prefix, line) = match op {
        Op::Equal(line) => (' ', line),
        Op::Delete(line) => ('-', line),
        Op::Insert(line) => ('+', line),
    };
    patch.push(prefix);
    patch.push_str(line.text);
    patch.push('\n');
    if !line.newline {
        patch.push_str("\\ No newline at end of file\n");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn added_file() {
        let diff = generate("src/new.ts", None, Some("one\ntwo\n")).unwrap();
        assert_eq!(diff.status, FileDiffStatus::Added);
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 0);
        assert_eq!(diff.more, None);
        assert_eq!(
            diff.patch,
            "--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n"
        );
    }

    #[test]
    fn deleted_file() {
        let diff = generate("old.txt", Some("gone\n"), None).unwrap();
        assert_eq!(diff.status, FileDiffStatus::Deleted);
        assert_eq!(diff.additions, 0);
        assert_eq!(diff.deletions, 1);
        assert_eq!(
            diff.patch,
            "--- a/old.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n"
        );
    }

    #[test]
    fn modified_file_with_context() {
        let before: String = (1..=10).map(|n| format!("line{n}\n")).collect();
        let after = before.replace("line5\n", "LINE5\n");
        let diff = generate("file.txt", Some(&before), Some(&after)).unwrap();
        assert_eq!(diff.status, FileDiffStatus::Modified);
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
        assert_eq!(
            diff.patch,
            concat!(
                "--- a/file.txt\n",
                "+++ b/file.txt\n",
                "@@ -2,7 +2,7 @@\n",
                " line2\n line3\n line4\n",
                "-line5\n+LINE5\n",
                " line6\n line7\n line8\n",
            )
        );
    }

    #[test]
    fn distant_changes_split_hunks() {
        let before: String = (1..=20).map(|n| format!("line{n}\n")).collect();
        let after = before
            .replace("line2\n", "LINE2\n")
            .replace("line18\n", "LINE18\n");
        let diff = generate("file.txt", Some(&before), Some(&after)).unwrap();
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 2);
        assert_eq!(diff.patch.matches("@@ -").count(), 2);
        assert_eq!(
            diff.patch,
            concat!(
                "--- a/file.txt\n",
                "+++ b/file.txt\n",
                "@@ -1,5 +1,5 @@\n",
                " line1\n-line2\n+LINE2\n line3\n line4\n line5\n",
                "@@ -15,6 +15,6 @@\n",
                " line15\n line16\n line17\n-line18\n+LINE18\n",
                " line19\n line20\n",
            )
        );
    }

    #[test]
    fn unchanged_content_returns_none() {
        assert_eq!(generate("same.txt", Some("same\n"), Some("same\n")), None);
        assert_eq!(generate("none.txt", None, None), None);
    }

    #[test]
    fn crlf_only_change_is_ignored() {
        let diff = generate("crlf.txt", Some("a\r\nb\r\n"), Some("a\nb\n"));
        assert_eq!(diff, None);
    }

    #[test]
    fn crlf_change_normalizes_lines() {
        let diff = generate(
            "crlf.txt",
            Some("one\r\ntwo\r\n"),
            Some("one\r\nthree\r\n"),
        )
        .unwrap();
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
        assert!(!diff.patch.contains('\r'));
        assert!(diff.patch.contains("-two\n+three\n"));
    }

    #[test]
    fn missing_trailing_newline_marker() {
        let diff = generate("eof.txt", Some("one\n"), Some("one")).unwrap();
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
        assert_eq!(
            diff.patch,
            concat!(
                "--- a/eof.txt\n",
                "+++ b/eof.txt\n",
                "@@ -1,1 +1,1 @@\n",
                "-one\n",
                "+one\n",
                "\\ No newline at end of file\n",
            )
        );
    }

    #[test]
    fn reordered_lines_use_minimal_edits() {
        let diff = generate("order.txt", Some("a\nb\nc\n"), Some("b\nc\nd\n"))
            .unwrap();
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
        assert_eq!(
            diff.patch,
            concat!(
                "--- a/order.txt\n",
                "+++ b/order.txt\n",
                "@@ -1,3 +1,3 @@\n",
                "-a\n",
                " b\n",
                " c\n",
                "+d\n",
            )
        );
    }

    #[test]
    fn repeated_lines_use_minimal_edits() {
        let diff = generate("repeat.txt", Some("a\nb\na\n"), Some("a\nb\n"))
            .unwrap();
        assert_eq!(diff.additions, 0);
        assert_eq!(diff.deletions, 1);
        assert!(diff.patch.contains(" a\n b\n-a\n"));
    }

    #[test]
    fn binary_content_skips_patch() {
        let bytes = [0u8, 1, 2, 3];
        let added = generate_bytes("image.png", None, Some(&bytes)).unwrap();
        assert_eq!(added.status, FileDiffStatus::Added);
        assert_eq!(added.additions, 0);
        assert_eq!(added.deletions, 0);
        assert_eq!(added.patch, "");
        assert_eq!(added.more, None);

        let invalid = generate_bytes(
            "bad.bin",
            Some(&[0xff, 0xfe]),
            Some(&[0xff]),
        )
        .unwrap();
        assert_eq!(invalid.status, FileDiffStatus::Modified);
        assert_eq!(invalid.patch, "");
        let unchanged = generate_bytes("bad.bin", Some(&[0xff]), Some(&[0xff]));
        assert_eq!(unchanged, None);

        let nul = generate("nul.txt", Some("a\0"), Some("b\0")).unwrap();
        assert_eq!(nul.status, FileDiffStatus::Modified);
        assert_eq!(nul.patch, "");
        assert_eq!(nul.additions, 0);
        assert_eq!(nul.deletions, 0);
        assert!(is_binary(&bytes));
        assert!(!is_binary("café\n".as_bytes()));
    }

    #[test]
    fn empty_file_boundaries() {
        let added = generate("empty.txt", None, Some("")).unwrap();
        assert_eq!(added.status, FileDiffStatus::Added);
        assert_eq!(added.additions, 0);
        assert_eq!(added.deletions, 0);
        assert_eq!(added.patch, "--- /dev/null\n+++ b/empty.txt\n");

        let deleted = generate("empty.txt", Some(""), None).unwrap();
        assert_eq!(deleted.status, FileDiffStatus::Deleted);
        assert_eq!(deleted.patch, "--- a/empty.txt\n+++ /dev/null\n");

        let filled = generate("empty.txt", Some(""), Some("one\n")).unwrap();
        assert_eq!(filled.status, FileDiffStatus::Modified);
        assert_eq!(filled.additions, 1);
        assert_eq!(filled.deletions, 0);
        assert!(filled.patch.contains("@@ -0,0 +1,1 @@\n+one\n"));

        let emptied = generate("empty.txt", Some("one\n"), Some("")).unwrap();
        assert_eq!(emptied.status, FileDiffStatus::Modified);
        assert_eq!(emptied.additions, 0);
        assert_eq!(emptied.deletions, 1);
        assert!(emptied.patch.contains("@@ -1,1 +0,0 @@\n-one\n"));
    }

    #[test]
    fn oversized_patch_is_truncated() {
        let diff =
            generate_bytes_with_limit("big.txt", None, Some(b"a\nb\n"), 32)
                .unwrap();
        assert_eq!(diff.status, FileDiffStatus::Added);
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 0);
        assert_eq!(diff.patch, "--- /dev/null\n+++ b/big.txt\n");
        assert_eq!(diff.more, Some(true));
    }
}
