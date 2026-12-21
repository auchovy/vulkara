//! 虚拟路径：POSIX 风格、始终绝对且已规范化。

use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use crate::error::Error;

/// 虚拟文件系统里的规范化绝对路径，例如 `/workspace/src/main.rs`。
///
/// 路径以 `/` 分隔，不接受 `\` 和 NUL；`.`、`..` 与重复的 `/` 在解析时消解。
/// `..` 不允许越过虚拟根。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Path(Arc<str>);

impl Path {
    /// 解析绝对虚拟路径。相对路径请用 [`Path::resolve`]。
    pub fn parse(input: &str) -> Result<Self, Error> {
        if !input.starts_with('/') {
            return Err(Error::invalid_path("path must be absolute"));
        }
        normalize(&[], input)
    }

    /// 已解析路径的根。
    pub fn root() -> Self {
        Self(Arc::from("/"))
    }

    /// 以当前路径为基准解析 `input`；`input` 为绝对路径时忽略基准。
    pub fn resolve(&self, input: &str) -> Result<Self, Error> {
        if input.starts_with('/') {
            return Self::parse(input);
        }
        if input.is_empty() {
            return Err(Error::invalid_path("path is empty"));
        }
        let base: Vec<&str> = self.segments().collect();
        normalize(&base, input)
    }

    /// 取当前目录下的一个子项；`name` 必须是单个路径段。
    pub fn child(&self, name: &str) -> Result<Self, Error> {
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
            return Err(Error::invalid_path(
                "child name must be a single path segment",
            ));
        }
        let base: Vec<&str> = self.segments().collect();
        normalize(&base, name)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_root(&self) -> bool {
        self.0.as_ref() == "/"
    }

    /// 父目录；根路径没有父目录。
    pub fn parent(&self) -> Option<Self> {
        if self.is_root() {
            return None;
        }
        match self.0.rfind('/') {
            Some(0) => Some(Self::root()),
            Some(index) => Some(Self(Arc::from(&self.0[..index]))),
            None => None,
        }
    }

    /// 最后一段路径；根路径没有名字。
    pub fn file_name(&self) -> Option<&str> {
        if self.is_root() {
            return None;
        }
        self.0.rsplit('/').next()
    }

    pub fn segments(&self) -> impl Iterator<Item = &str> + '_ {
        self.0.split('/').filter(|segment| !segment.is_empty())
    }

    /// 按路径组件判断前缀，`/workspace` 不匹配 `/workspace2`。
    pub fn starts_with(&self, prefix: &Path) -> bool {
        if prefix.is_root() {
            return true;
        }
        if self.is_root() {
            return false;
        }
        self.as_str() == prefix.as_str()
            || (self.as_str().starts_with(prefix.as_str())
                && self.as_str().as_bytes().get(prefix.as_str().len()) == Some(&b'/'))
    }

    /// 去掉 `base` 前缀，返回不带前导 `/` 的相对路径后缀。
    ///
    /// 与 [`Path::starts_with`] 使用相同的组件边界；两者相等时返回 `Some("")`，
    /// `base` 为根路径时返回去掉前导 `/` 的路径，不匹配时返回 `None`。
    pub fn strip_prefix(&self, base: &Path) -> Option<&str> {
        if !self.starts_with(base) {
            return None;
        }
        if self == base {
            return Some("");
        }
        if base.is_root() {
            return Some(&self.as_str()[1..]);
        }
        Some(&self.as_str()[base.as_str().len() + 1..])
    }
}

fn normalize(base: &[&str], input: &str) -> Result<Path, Error> {
    let mut segments: Vec<&str> = base.to_vec();
    for segment in input.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if segments.pop().is_none() {
                    return Err(Error::invalid_path("path escapes the virtual root"));
                }
            }
            segment => {
                if segment.contains(['\\', '\0']) {
                    return Err(Error::invalid_path(
                        "path contains a backslash or NUL character",
                    ));
                }
                segments.push(segment);
            }
        }
    }
    if segments.is_empty() {
        return Ok(Path::root());
    }
    let mut normalized = String::new();
    for segment in segments {
        normalized.push('/');
        normalized.push_str(segment);
    }
    Ok(Path(Arc::from(normalized)))
}

impl fmt::Display for Path {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl AsRef<str> for Path {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl FromStr for Path {
    type Err = Error;

    fn from_str(input: &str) -> Result<Self, Self::Err> {
        Self::parse(input)
    }
}

#[cfg(test)]
mod tests {
    use super::Path;

    fn path(input: &str) -> Path {
        Path::parse(input).unwrap()
    }

    #[test]
    fn normalizes_absolute_paths() {
        assert_eq!(path("/").as_str(), "/");
        assert_eq!(path("//a/./b/../c/").as_str(), "/a/c");
        assert_eq!(path("/a/b/..").as_str(), "/a");
        assert_eq!(path("/"), Path::root());
    }

    #[test]
    fn rejects_invalid_paths() {
        assert!(Path::parse("relative").is_err());
        assert!(Path::parse("").is_err());
        assert!(Path::parse("/..").is_err());
        assert!(Path::parse("/a\\b").is_err());
        assert!(Path::parse("/a\0b").is_err());
    }

    #[test]
    fn exposes_components() {
        let file = path("/workspace/src/main.rs");
        assert_eq!(file.parent().unwrap(), path("/workspace/src"));
        assert_eq!(file.file_name(), Some("main.rs"));
        assert_eq!(path("/a").parent().unwrap(), Path::root());
        assert_eq!(Path::root().parent(), None);
        assert_eq!(Path::root().file_name(), None);
        assert_eq!(
            file.segments().collect::<Vec<_>>(),
            ["workspace", "src", "main.rs"]
        );
    }

    #[test]
    fn resolves_relative_inputs() {
        let base = path("/workspace");
        assert_eq!(
            base.resolve("src/main.rs").unwrap(),
            path("/workspace/src/main.rs")
        );
        assert_eq!(base.resolve("../etc").unwrap(), path("/etc"));
        assert_eq!(base.resolve("/abs").unwrap(), path("/abs"));
        assert_eq!(base.resolve("./a/../b").unwrap(), path("/workspace/b"));
        assert!(base.resolve("").is_err());
        assert!(base.resolve("../../..").is_err());
    }

    #[test]
    fn matches_prefix_on_component_boundary() {
        assert!(path("/workspace/a").starts_with(&path("/workspace")));
        assert!(path("/workspace").starts_with(&path("/workspace")));
        assert!(path("/workspace").starts_with(&Path::root()));
        assert!(!path("/workspace2/a").starts_with(&path("/workspace")));
        assert!(!Path::root().starts_with(&path("/workspace")));
        assert!(!path("/workspace").starts_with(&path("/workspace/a")));
    }

    #[test]
    fn strips_prefixes() {
        let base = path("/workspace");
        assert_eq!(path("/workspace/a/b").strip_prefix(&base), Some("a/b"));
        assert_eq!(path("/workspace").strip_prefix(&base), Some(""));
        assert_eq!(path("/workspace2/a").strip_prefix(&base), None);
        assert_eq!(Path::root().strip_prefix(&base), None);
        assert_eq!(path("/a/b").strip_prefix(&Path::root()), Some("a/b"));
        assert_eq!(Path::root().strip_prefix(&Path::root()), Some(""));
    }

    #[test]
    fn builds_children() {
        assert_eq!(Path::root().child("a").unwrap(), path("/a"));
        assert_eq!(path("/a").child("b").unwrap(), path("/a/b"));
        assert!(path("/a").child("").is_err());
        assert!(path("/a").child(".").is_err());
        assert!(path("/a").child("..").is_err());
        assert!(path("/a").child("b/c").is_err());
        assert!(path("/a").child("b\\c").is_err());
    }
}
