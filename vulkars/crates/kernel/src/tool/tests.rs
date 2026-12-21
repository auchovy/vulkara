//! 本地工具执行器与内置工具的集成测试；文件夹具放在临时目录。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use protocol::message::ToolCall;
use serde_json::{Value, json};

use crate::error::KernelError;
use crate::tool::{LocalToolExecutor, ToolExecutor};

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "vulkara-tool-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp dir");
        let path = std::fs::canonicalize(&path).expect("canonicalize temp dir");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn put_file(root: &Path, child: &str, content: impl AsRef<[u8]>) {
    let path = root.join(child);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("create fixture directory");
    }
    std::fs::write(path, content.as_ref()).expect("write fixture");
}

fn file_text(root: &Path, child: &str) -> String {
    let bytes = std::fs::read(root.join(child)).expect("read file");
    String::from_utf8(bytes).expect("fixture is UTF-8")
}

async fn run(
    executor: &LocalToolExecutor,
    name: &str,
    arguments: Value,
) -> Result<String, KernelError> {
    let call = ToolCall {
        id: "call_test".to_owned(),
        name: name.to_owned(),
        arguments,
    };
    executor.execute(&call).await
}

#[test]
fn catalog_lists_builtin_tools_with_object_schemas() {
    let catalog = LocalToolExecutor::catalog();
    let names: Vec<&str> = catalog
        .definitions()
        .iter()
        .map(|tool| tool.name.as_str())
        .collect();
    assert_eq!(
        names,
        vec!["read", "write", "edit", "glob", "grep", "shell"]
    );
    for tool in catalog.definitions() {
        assert!(catalog.contains(&tool.name));
        assert_eq!(tool.parameters["type"], "object", "{}", tool.name);
    }
    assert!(!catalog.contains("unknown"));
}

#[tokio::test]
async fn write_then_read_returns_numbered_lines() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    let written = run(
        &executor,
        "write",
        json!({ "path": "nested/hello.txt", "content": "hello\nworld\n" }),
    )
    .await
    .expect("write succeeds");
    assert!(written.contains("Wrote 12 bytes"), "{written}");
    let expected = dir.path.join("nested/hello.txt");
    assert!(
        written.contains(&expected.display().to_string()),
        "{written}"
    );
    assert_eq!(file_text(&dir.path, "nested/hello.txt"), "hello\nworld\n");

    let read = run(&executor, "read", json!({ "path": "nested/hello.txt" }))
        .await
        .expect("read succeeds");
    assert_eq!(read, "1| hello\n2| world");

    let absolute = run(
        &executor,
        "read",
        json!({ "path": expected.display().to_string() }),
    )
    .await
    .expect("absolute path read succeeds");
    assert_eq!(absolute, read);

    let missing = run(&executor, "read", json!({ "path": "missing.txt" })).await;
    assert!(missing.is_err());
}

#[tokio::test]
async fn write_creates_missing_parent_directories() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    run(
        &executor,
        "write",
        json!({ "path": "deep/nested/dir/file.txt", "content": "data" }),
    )
    .await
    .expect("write creates missing parent directories");
    for child in ["deep", "deep/nested", "deep/nested/dir"] {
        let path = dir.path.join(child);
        let metadata = std::fs::metadata(&path).expect("parent directory exists");
        assert!(metadata.is_dir(), "{child}");
    }
    assert_eq!(file_text(&dir.path, "deep/nested/dir/file.txt"), "data");
}

#[tokio::test]
async fn read_honors_offset_limit_and_notes_truncation() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    run(
        &executor,
        "write",
        json!({ "path": "lines.txt", "content": "a\nb\nc\nd\ne\n" }),
    )
    .await
    .unwrap();
    let read = run(
        &executor,
        "read",
        json!({ "path": "lines.txt", "offset": 2, "limit": 2 }),
    )
    .await
    .unwrap();
    assert!(read.starts_with("2| b\n3| c"), "{read}");
    assert!(read.contains("truncated"), "{read}");

    let out_of_range = run(
        &executor,
        "read",
        json!({ "path": "lines.txt", "offset": 99 }),
    )
    .await;
    assert!(out_of_range.is_err());
}

#[tokio::test]
async fn edit_replaces_unique_match() {
    let dir = TempDir::new();
    put_file(&dir.path, "file.txt", "alpha\nbeta\n");
    let executor = LocalToolExecutor::new(dir.path.clone());
    let edited = run(
        &executor,
        "edit",
        json!({ "path": "file.txt", "old_string": "beta", "new_string": "gamma" }),
    )
    .await
    .expect("unique edit succeeds");
    assert!(edited.contains("Edited"), "{edited}");
    assert_eq!(file_text(&dir.path, "file.txt"), "alpha\ngamma\n");
}

#[tokio::test]
async fn edit_rejects_missing_and_ambiguous_matches() {
    let dir = TempDir::new();
    put_file(&dir.path, "file.txt", "same\nsame\n");
    let executor = LocalToolExecutor::new(dir.path.clone());

    let missing = run(
        &executor,
        "edit",
        json!({ "path": "file.txt", "old_string": "absent", "new_string": "x" }),
    )
    .await
    .unwrap_err();
    assert!(missing.to_string().contains("not found"), "{missing}");

    let ambiguous = run(
        &executor,
        "edit",
        json!({ "path": "file.txt", "old_string": "same", "new_string": "x" }),
    )
    .await
    .unwrap_err();
    let message = ambiguous.to_string();
    assert!(message.contains("2 times"), "{message}");
    assert_eq!(file_text(&dir.path, "file.txt"), "same\nsame\n");
}

#[tokio::test]
async fn glob_matches_patterns_relative_to_working_directory() {
    let dir = TempDir::new();
    put_file(&dir.path, "src/a.rs", "fn a() {}\n");
    put_file(&dir.path, "src/nested/b.rs", "fn b() {}\n");
    put_file(&dir.path, "src/nested/c.txt", "c\n");
    put_file(&dir.path, "README.md", "# readme\n");
    put_file(&dir.path, "target/ignored.rs", "fn ignored() {}\n");
    let executor = LocalToolExecutor::new(dir.path.clone());

    let nested = run(&executor, "glob", json!({ "pattern": "**/*.rs" }))
        .await
        .unwrap();
    let lines: Vec<&str> = nested.lines().collect();
    assert_eq!(lines, vec!["src/a.rs", "src/nested/b.rs"]);

    let shallow = run(
        &executor,
        "glob",
        json!({ "pattern": "*.rs", "path": "src" }),
    )
    .await
    .unwrap();
    assert_eq!(shallow, "src/a.rs");

    let missing = run(
        &executor,
        "glob",
        json!({ "pattern": "*.rs", "path": "missing" }),
    )
    .await;
    assert!(missing.is_err());
}

#[tokio::test]
async fn grep_finds_literal_lines_and_skips_binary_and_target() {
    let dir = TempDir::new();
    put_file(&dir.path, "src/one.txt", "hello world\nsecond hello\n");
    put_file(&dir.path, "src/two.rs", "let hello = 1;\n");
    put_file(&dir.path, "target/skip.txt", "hello\n");
    put_file(&dir.path, "binary.bin", [0xff, 0xfe, 0x00, b'h', b'i']);
    let mut large = b"hello\n".to_vec();
    large.resize(2 * 1024 * 1024 + 1, b'x');
    put_file(&dir.path, "large.txt", &large);
    let executor = LocalToolExecutor::new(dir.path.clone());

    let found = run(&executor, "grep", json!({ "pattern": "hello" }))
        .await
        .unwrap();
    assert!(found.contains("src/one.txt:1:hello world"), "{found}");
    assert!(found.contains("src/one.txt:2:second hello"), "{found}");
    assert!(found.contains("src/two.rs:1:let hello = 1;"), "{found}");
    assert!(!found.contains("skip.txt"), "{found}");
    assert!(!found.contains("binary.bin"), "{found}");
    assert!(!found.contains("large.txt"), "{found}");

    let only_rs = run(
        &executor,
        "grep",
        json!({ "pattern": "hello", "glob": "**/*.rs" }),
    )
    .await
    .unwrap();
    assert!(only_rs.contains("src/two.rs:1:let hello = 1;"), "{only_rs}");
    assert!(!only_rs.contains("one.txt"), "{only_rs}");

    let single_file = run(
        &executor,
        "grep",
        json!({ "pattern": "hello", "path": "src/one.txt" }),
    )
    .await
    .unwrap();
    assert!(
        single_file.contains("src/one.txt:1:hello world"),
        "{single_file}"
    );

    let none = run(&executor, "grep", json!({ "pattern": "absent" }))
        .await
        .unwrap();
    assert_eq!(none, "no matches found");

    let empty = run(&executor, "grep", json!({ "pattern": "" })).await;
    assert!(empty.is_err());
}

#[tokio::test]
async fn with_cwd_resolves_relative_paths() {
    let dir = TempDir::new();
    put_file(&dir.path, "project/note.txt", "inside\n");
    let cwd = dir.path.join("project");
    let executor = LocalToolExecutor::new(dir.path.clone()).with_cwd(cwd);
    let read = run(&executor, "read", json!({ "path": "note.txt" }))
        .await
        .expect("read relative to custom cwd");
    assert_eq!(read, "1| inside");
}

#[tokio::test]
async fn shell_captures_output_and_stderr() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    let command = if cfg!(windows) {
        "echo out& echo err 1>&2"
    } else {
        "echo out; echo err 1>&2"
    };
    let output = run(&executor, "shell", json!({ "command": command }))
        .await
        .expect("shell command succeeds");
    assert!(output.contains("out"), "{output}");
    assert!(output.contains("err"), "{output}");
}

#[tokio::test]
async fn shell_runs_in_workspace_directory() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    let command = if cfg!(windows) { "cd" } else { "pwd" };
    let output = run(&executor, "shell", json!({ "command": command }))
        .await
        .expect("cwd query succeeds");
    let expected = dir
        .path
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned();
    let actual = output.trim();
    assert!(
        actual.eq_ignore_ascii_case(&expected),
        "cwd: {actual}, expected: {expected}"
    );
}

#[tokio::test]
async fn shell_times_out_long_command() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    let command = if cfg!(windows) {
        "ping -n 3 127.0.0.1 > nul"
    } else {
        "sleep 2"
    };
    let error = run(
        &executor,
        "shell",
        json!({ "command": command, "timeout_ms": 100 }),
    )
    .await
    .expect_err("command should time out");
    assert!(error.to_string().contains("timed out"), "{error}");
}

#[tokio::test]
async fn local_executor_rejects_unknown_tool_and_bad_arguments() {
    let dir = TempDir::new();
    let executor = LocalToolExecutor::new(dir.path.clone());
    let unknown = run(&executor, "missing", json!({})).await.unwrap_err();
    assert!(
        unknown.to_string().contains("unknown tool: missing"),
        "{unknown}"
    );

    let wrong_type = run(&executor, "read", json!({ "path": 42 }))
        .await
        .unwrap_err();
    assert!(
        wrong_type
            .to_string()
            .contains("invalid arguments for tool `read`"),
        "{wrong_type}"
    );

    let missing_field = run(&executor, "write", json!({ "path": "x" }))
        .await
        .unwrap_err();
    assert!(
        missing_field
            .to_string()
            .contains("invalid arguments for tool `write`"),
        "{missing_field}"
    );

    let escape = run(&executor, "read", json!({ "path": "../../../escape" }))
        .await
        .unwrap_err();
    assert!(escape.to_string().contains("invalid path"), "{escape}");
}
