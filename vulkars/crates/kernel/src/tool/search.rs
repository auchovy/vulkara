//! 搜索工具：glob、grep，以及共用的 VFS 遍历与通配符匹配。

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};
use vfs::{FileKind, Path, Vfs};

use crate::error::KernelError;
use crate::tool::{ToolDefinition, blocking, parse_args, resolve_path, vfs_error};

const MAX_GLOB_RESULTS: usize = 200;
const MAX_GREP_RESULTS: usize = 200;
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_GREP_LINE_CHARS: usize = 2000;

#[derive(Deserialize)]
struct GlobArgs {
    pattern: String,
    path: Option<String>,
}

#[derive(Deserialize)]
struct GrepArgs {
    pattern: String,
    path: Option<String>,
    glob: Option<String>,
}

pub(super) fn glob_definition() -> ToolDefinition {
    ToolDefinition {
        name: "glob".to_owned(),
        description: "Find files matching a glob pattern. Returns sorted paths relative to the working directory, capped at 200 results; skips .git and target directories.".to_owned(),
        parameters: json!({
            "type": "object",
            "properties": {
                "pattern": {
                    "type": "string",
                    "description": "Glob pattern relative to path (supports *, ** and ?)."
                },
                "path": {
                    "type": "string",
                    "description": "Base directory to search (defaults to the working directory)."
                }
            },
            "required": ["pattern"]
        }),
    }
}

pub(super) fn grep_definition() -> ToolDefinition {
    ToolDefinition {
        name: "grep".to_owned(),
        description: "Search file contents for literal text. Returns `path:line:content` with paths relative to the working directory, capped at 200 results; skips binary files, files larger than 2 MB, .git and target directories.".to_owned(),
        parameters: json!({
            "type": "object",
            "properties": {
                "pattern": {
                    "type": "string",
                    "description": "Literal text to search for."
                },
                "path": {
                    "type": "string",
                    "description": "File or directory to search (defaults to the working directory)."
                },
                "glob": {
                    "type": "string",
                    "description": "Optional glob pattern to filter file paths (supports *, ** and ?)."
                }
            },
            "required": ["pattern"]
        }),
    }
}

pub(super) async fn glob(
    vfs: Arc<Vfs>,
    cwd: Path,
    arguments: Value,
) -> Result<String, KernelError> {
    let args: GlobArgs = parse_args("glob", arguments)?;
    blocking(move || glob_files(&vfs, &cwd, &args)).await
}

pub(super) async fn grep(
    vfs: Arc<Vfs>,
    cwd: Path,
    arguments: Value,
) -> Result<String, KernelError> {
    let args: GrepArgs = parse_args("grep", arguments)?;
    blocking(move || grep_files(&vfs, &cwd, &args)).await
}

fn glob_files(vfs: &Vfs, cwd: &Path, args: &GlobArgs) -> Result<String, KernelError> {
    let base = resolve_path(cwd, args.path.as_deref().unwrap_or("."))?;
    let metadata = vfs
        .stat(&base)
        .map_err(|error| vfs_error("inspect", &base, error))?;
    if metadata.kind != FileKind::Directory {
        return Err(KernelError::InvalidRequest(format!(
            "`{base}` is not a directory"
        )));
    }
    let mut matched: Vec<String> = collect_files(vfs, &base)
        .into_iter()
        .filter_map(|path| {
            let relative = path.strip_prefix(&base).unwrap_or(path.as_str());
            matches_pattern(&args.pattern, relative)
                .then(|| path.strip_prefix(cwd).unwrap_or(path.as_str()).to_owned())
        })
        .collect();
    matched.sort();
    if matched.is_empty() {
        return Ok("no files found".to_owned());
    }
    let total = matched.len();
    matched.truncate(MAX_GLOB_RESULTS);
    let mut output = matched.join("\n");
    if total > MAX_GLOB_RESULTS {
        output.push_str(&format!(
            "\n... (truncated: showing {MAX_GLOB_RESULTS} of {total} matches)"
        ));
    }
    Ok(output)
}

fn grep_files(vfs: &Vfs, cwd: &Path, args: &GrepArgs) -> Result<String, KernelError> {
    if args.pattern.is_empty() {
        return Err(KernelError::InvalidRequest(
            "pattern must not be empty".to_owned(),
        ));
    }
    let target = resolve_path(cwd, args.path.as_deref().unwrap_or("."))?;
    let files = search_files(vfs, &target, args.glob.as_deref())?;
    let mut results = Vec::new();
    let mut truncated = false;
    'files: for file in files {
        let Ok(metadata) = vfs.stat(&file) else {
            continue;
        };
        if metadata.len > MAX_GREP_FILE_BYTES {
            continue;
        }
        // 非 UTF-8 文件通常被视为二进制内容，直接跳过。
        let Ok(bytes) = vfs.read(&file) else {
            continue;
        };
        let Ok(content) = String::from_utf8(bytes) else {
            continue;
        };
        for (index, line) in content.lines().enumerate() {
            if !line.contains(&args.pattern) {
                continue;
            }
            if results.len() == MAX_GREP_RESULTS {
                truncated = true;
                break 'files;
            }
            results.push(format!(
                "{}:{}:{}",
                file.strip_prefix(cwd).unwrap_or(file.as_str()),
                index + 1,
                clamp_line(line)
            ));
        }
    }
    if results.is_empty() {
        return Ok("no matches found".to_owned());
    }
    let mut output = results.join("\n");
    if truncated {
        output.push_str(&format!("\n... (truncated at {MAX_GREP_RESULTS} matches)"));
    }
    Ok(output)
}

fn search_files(vfs: &Vfs, target: &Path, glob: Option<&str>) -> Result<Vec<Path>, KernelError> {
    let metadata = vfs
        .stat(target)
        .map_err(|error| vfs_error("inspect", target, error))?;
    if metadata.kind == FileKind::File {
        let relative = target.file_name().unwrap_or_default();
        if !glob.is_none_or(|pattern| matches_pattern(pattern, relative)) {
            return Ok(Vec::new());
        }
        return Ok(vec![target.clone()]);
    }
    let mut matched: Vec<Path> = collect_files(vfs, target)
        .into_iter()
        .filter(|path| {
            let relative = path.strip_prefix(target).unwrap_or(path.as_str());
            glob.is_none_or(|pattern| matches_pattern(pattern, relative))
        })
        .collect();
    matched.sort();
    Ok(matched)
}

/// 递归收集普通文件的完整虚拟路径。
/// 跳过 `.git`、`target` 目录，避免进入巨型目录；不可读目录直接跳过。
fn collect_files(vfs: &Vfs, base: &Path) -> Vec<Path> {
    let mut files = Vec::new();
    let mut directories = vec![base.clone()];
    while let Some(directory) = directories.pop() {
        let Ok(entries) = vfs.read_dir(&directory) else {
            continue;
        };
        for entry in entries {
            match entry.metadata.kind {
                FileKind::Directory => {
                    let skip = matches!(entry.path.file_name(), Some(".git") | Some("target"));
                    if !skip {
                        directories.push(entry.path);
                    }
                }
                FileKind::File => files.push(entry.path),
                // 符号链接与 junction 不进入遍历，避免越界或循环。
                FileKind::Symlink => {}
            }
        }
    }
    files
}

fn clamp_line(line: &str) -> String {
    if line.chars().count() <= MAX_GREP_LINE_CHARS {
        return line.to_owned();
    }
    let mut clamped: String = line.chars().take(MAX_GREP_LINE_CHARS).collect();
    clamped.push_str("... (line truncated)");
    clamped
}

/// 按目录段匹配 glob 模式：`*`/`?` 不跨目录，`**` 匹配零个或多个目录段。
fn matches_pattern(pattern: &str, path: &str) -> bool {
    let normalized = pattern.replace('\\', "/");
    let pattern_parts: Vec<&str> = normalized
        .trim_start_matches("./")
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    let path_parts: Vec<&str> = path
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    match_parts(&pattern_parts, &path_parts)
}

fn match_parts(pattern: &[&str], path: &[&str]) -> bool {
    let mut current = vec![false; path.len() + 1];
    current[0] = true;
    for part in pattern {
        let mut next = vec![false; path.len() + 1];
        if *part == "**" {
            next[0] = current[0];
            for index in 1..=path.len() {
                next[index] = current[index] || next[index - 1];
            }
        } else {
            for index in 1..=path.len() {
                next[index] = current[index - 1] && match_segment(part, path[index - 1]);
            }
        }
        current = next;
    }
    current[path.len()]
}

/// 单个路径段的通配匹配：`*` 匹配任意字符序列，`?` 匹配单个字符。
fn match_segment(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<usize> = None;
    let mut star_text = 0;
    while ti < text.len() {
        if pi < pattern.len() && (pattern[pi] == '?' || pattern[pi] == text[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < pattern.len() && pattern[pi] == '*' {
            star = Some(pi);
            star_text = ti;
            pi += 1;
        } else if let Some(star_index) = star {
            pi = star_index + 1;
            star_text += 1;
            ti = star_text;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == '*' {
        pi += 1;
    }
    pi == pattern.len()
}

#[cfg(test)]
mod tests {
    use super::matches_pattern;

    #[test]
    fn star_does_not_cross_directories() {
        assert!(matches_pattern("*.rs", "lib.rs"));
        assert!(!matches_pattern("*.rs", "src/lib.rs"));
        assert!(matches_pattern("src/*.rs", "src/lib.rs"));
        assert!(!matches_pattern("src/*.rs", "src/tool/lib.rs"));
    }

    #[test]
    fn double_star_matches_zero_or_more_segments() {
        assert!(matches_pattern("**/*.rs", "lib.rs"));
        assert!(matches_pattern("**/*.rs", "src/tool/lib.rs"));
        assert!(matches_pattern("src/**/mod.rs", "src/mod.rs"));
        assert!(matches_pattern("src/**/mod.rs", "src/tool/mod.rs"));
        assert!(matches_pattern("src/**", "src/tool/lib.rs"));
        assert!(!matches_pattern("src/**/*.rs", "tests/lib.rs"));
    }

    #[test]
    fn question_mark_matches_one_character() {
        assert!(matches_pattern("a?.txt", "ab.txt"));
        assert!(!matches_pattern("a?.txt", "abc.txt"));
        assert!(!matches_pattern("a?.txt", "a/.txt"));
    }
}
