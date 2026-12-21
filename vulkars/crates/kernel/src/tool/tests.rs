//! 本地工具执行器与内置工具的集成测试；文件夹具全部放在 `MemoryFS`。

use std::sync::Arc;

use protocol::message::ToolCall;
use serde_json::{Value, json};
use vfs::{FileKind, LocalFS, MemoryFS, Path, VFS};

use crate::error::KernelError;
use crate::tool::{LocalToolExecutor, ToolExecutor};

const WORKSPACE: &str = "/workspace";

fn test_vfs() -> Arc<VFS> {
    let mut vfs = VFS::new();
    vfs.mount(WORKSPACE, MemoryFS::new())
        .expect("mount memory fs");
    Arc::new(vfs)
}

fn workspace(child: &str) -> String {
    format!("{WORKSPACE}/{child}")
}

fn put_file(vfs: &VFS, child: &str, content: impl AsRef<[u8]>) {
    let path = Path::parse(&workspace(child)).expect("valid fixture path");
    if let Some(parent) = path.parent() {
        vfs.create_dir_all(&parent)
            .expect("create fixture directory");
    }
    vfs.write(&path, content.as_ref()).expect("write fixture");
}

fn file_text(vfs: &VFS, child: &str) -> String {
    let path = Path::parse(&workspace(child)).expect("valid fixture path");
    let bytes = vfs.read(&path).expect("read file");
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
    let vfs = test_vfs();
    let executor = LocalToolExecutor::new(vfs.clone());
    let written = run(
        &executor,
        "write",
        json!({ "path": "nested/hello.txt", "content": "hello\nworld\n" }),
    )
    .await
    .expect("write succeeds");
    assert!(written.contains("Wrote 12 bytes"), "{written}");
    assert!(written.contains("/workspace/nested/hello.txt"), "{written}");
    assert_eq!(file_text(&vfs, "nested/hello.txt"), "hello\nworld\n");

    let read = run(&executor, "read", json!({ "path": "nested/hello.txt" }))
        .await
        .expect("read succeeds");
    assert_eq!(read, "1| hello\n2| world");

    let absolute = run(
        &executor,
        "read",
        json!({ "path": "/workspace/nested/hello.txt" }),
    )
    .await
    .expect("absolute path read succeeds");
    assert_eq!(absolute, read);

    let missing = run(&executor, "read", json!({ "path": "missing.txt" })).await;
    assert!(missing.is_err());
}

#[tokio::test]
async fn write_creates_missing_parent_directories() {
    let vfs = test_vfs();
    let executor = LocalToolExecutor::new(vfs.clone());
    run(
        &executor,
        "write",
        json!({ "path": "deep/nested/dir/file.txt", "content": "data" }),
    )
    .await
    .expect("write creates missing parent directories");
    for dir in ["deep", "deep/nested", "deep/nested/dir"] {
        let path = Path::parse(&workspace(dir)).expect("valid fixture path");
        let metadata = vfs.stat(&path).expect("parent directory exists");
        assert_eq!(metadata.kind, FileKind::Directory, "{dir}");
    }
    assert_eq!(file_text(&vfs, "deep/nested/dir/file.txt"), "data");
}

#[tokio::test]
async fn read_honors_offset_limit_and_notes_truncation() {
    let executor = LocalToolExecutor::new(test_vfs());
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
    let vfs = test_vfs();
    put_file(&vfs, "file.txt", "alpha\nbeta\n");
    let executor = LocalToolExecutor::new(vfs.clone());
    let edited = run(
        &executor,
        "edit",
        json!({ "path": "file.txt", "old_string": "beta", "new_string": "gamma" }),
    )
    .await
    .expect("unique edit succeeds");
    assert!(edited.contains("Edited"), "{edited}");
    assert_eq!(file_text(&vfs, "file.txt"), "alpha\ngamma\n");
}

#[tokio::test]
async fn edit_rejects_missing_and_ambiguous_matches() {
    let vfs = test_vfs();
    put_file(&vfs, "file.txt", "same\nsame\n");
    let executor = LocalToolExecutor::new(vfs.clone());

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
    assert_eq!(file_text(&vfs, "file.txt"), "same\nsame\n");
}

#[tokio::test]
async fn glob_matches_patterns_relative_to_working_directory() {
    let vfs = test_vfs();
    put_file(&vfs, "src/a.rs", "fn a() {}\n");
    put_file(&vfs, "src/nested/b.rs", "fn b() {}\n");
    put_file(&vfs, "src/nested/c.txt", "c\n");
    put_file(&vfs, "README.md", "# readme\n");
    put_file(&vfs, "target/ignored.rs", "fn ignored() {}\n");
    let executor = LocalToolExecutor::new(vfs);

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
    let vfs = test_vfs();
    put_file(&vfs, "src/one.txt", "hello world\nsecond hello\n");
    put_file(&vfs, "src/two.rs", "let hello = 1;\n");
    put_file(&vfs, "target/skip.txt", "hello\n");
    put_file(&vfs, "binary.bin", [0xff, 0xfe, 0x00, b'h', b'i']);
    let mut large = b"hello\n".to_vec();
    large.resize(2 * 1024 * 1024 + 1, b'x');
    put_file(&vfs, "large.txt", &large);
    let executor = LocalToolExecutor::new(vfs);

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
    let vfs = test_vfs();
    put_file(&vfs, "project/note.txt", "inside\n");
    let cwd = Path::parse("/workspace/project").expect("valid cwd");
    let executor = LocalToolExecutor::new(vfs).with_cwd(cwd);
    let read = run(&executor, "read", json!({ "path": "note.txt" }))
        .await
        .expect("read relative to custom cwd");
    assert_eq!(read, "1| inside");
}

#[tokio::test]
async fn shell_captures_output_and_stderr() {
    let executor = LocalToolExecutor::new(test_vfs());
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
async fn shell_runs_without_host_cwd_on_memory_fs() {
    let vfs = test_vfs();
    let cwd = Path::parse(WORKSPACE).expect("valid workspace path");
    assert!(
        vfs.host_path(&cwd).expect("host path query").is_none(),
        "MemoryFS has no host path"
    );
    let executor = LocalToolExecutor::new(vfs);
    let output = run(&executor, "shell", json!({ "command": "echo ok" }))
        .await
        .expect("shell works without host cwd");
    assert!(output.contains("ok"), "{output}");
}

#[tokio::test]
async fn shell_uses_host_cwd_for_local_fs() {
    let local = LocalFS::new(std::env::temp_dir()).expect("temp dir is a mount root");
    let root = local.root().to_path_buf();
    let mut vfs = VFS::new();
    vfs.mount(WORKSPACE, local).expect("mount local fs");
    let executor = LocalToolExecutor::new(Arc::new(vfs));
    let command = if cfg!(windows) { "cd" } else { "pwd" };
    let output = run(&executor, "shell", json!({ "command": command }))
        .await
        .expect("cwd query succeeds");
    let expected = root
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
    let executor = LocalToolExecutor::new(test_vfs());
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
    let executor = LocalToolExecutor::new(test_vfs());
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
