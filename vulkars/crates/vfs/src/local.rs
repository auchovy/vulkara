//! 本地后端：把挂载点映射到真实目录，并拒绝任何越出该目录的访问。

use std::fs;
use std::io;
use std::path::PathBuf;

use crate::error::{Error, ErrorKind};
use crate::fs::{Backend, Entry, FileKind, Metadata};
use crate::path::Path;

pub struct LocalFS {
    /// 已规范化（canonicalize）的真实目录。
    root: PathBuf,
}

impl LocalFS {
    /// 打开 `root` 并规范化；之后所有访问都被限制在它之下。
    pub fn new(root: impl Into<PathBuf>) -> Result<Self, Error> {
        let root = fs::canonicalize(root.into()).map_err(Error::from_io)?;
        let metadata = fs::metadata(&root).map_err(Error::from_io)?;
        if !metadata.is_dir() {
            return Err(
                Error::new(ErrorKind::NotADirectory).with_message("mount root is not a directory")
            );
        }
        Ok(Self { root })
    }

    /// 挂载根对应的宿主机真实目录（已规范化）。
    pub fn root(&self) -> &std::path::Path {
        &self.root
    }

    fn join_root(&self, path: &Path) -> Result<PathBuf, Error> {
        let mut joined = self.root.clone();
        for name in path.segments() {
            joined.push(name);
        }
        // Windows 下 `C:` 这类带前缀的段会让 PathBuf::push 替换掉 root。
        if !joined.starts_with(&self.root) {
            return Err(Error::new(ErrorKind::PermissionDenied)
                .with_message("path escapes the mounted root"));
        }
        Ok(joined)
    }

    fn confine(&self, real: PathBuf) -> Result<PathBuf, Error> {
        if real.starts_with(&self.root) {
            Ok(real)
        } else {
            Err(Error::new(ErrorKind::PermissionDenied)
                .with_message("path escapes the mounted root"))
        }
    }

    /// 把挂载内虚拟路径解析成真实路径。
    ///
    /// `follow_leaf` 为真时解析叶子符号链接（读、写、列目录），
    /// 为假时保留叶子本身（删除、改名），避免误操作链接目标。
    /// 解析结果不在 root 内时一律拒绝。
    fn resolve(&self, path: &Path, follow_leaf: bool) -> Result<PathBuf, Error> {
        let joined = self.join_root(path)?;
        match fs::symlink_metadata(&joined) {
            Ok(metadata) => {
                if follow_leaf || metadata.is_dir() {
                    let real = fs::canonicalize(&joined).map_err(Error::from_io)?;
                    self.confine(real)
                } else {
                    let parent = joined
                        .parent()
                        .ok_or_else(|| Error::new(ErrorKind::PermissionDenied))?;
                    let parent = fs::canonicalize(parent).map_err(Error::from_io)?;
                    let parent = self.confine(parent)?;
                    let name = joined
                        .file_name()
                        .ok_or_else(|| Error::new(ErrorKind::PermissionDenied))?;
                    Ok(parent.join(name))
                }
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => self.resolve_missing(&joined),
            Err(err) => Err(Error::from_io(err)),
        }
    }

    /// 目标还不存在时，校验最近的存在祖先位于 root 内，再拼上缺失的段。
    fn resolve_missing(&self, joined: &std::path::Path) -> Result<PathBuf, Error> {
        let mut missing = Vec::new();
        let mut cursor = joined;
        loop {
            match fs::symlink_metadata(cursor) {
                Ok(_) => break,
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    let Some(name) = cursor.file_name() else {
                        return Err(Error::from_io(err));
                    };
                    missing.push(name.to_os_string());
                    match cursor.parent() {
                        Some(parent) => cursor = parent,
                        None => return Err(Error::from_io(err)),
                    }
                }
                Err(err) => return Err(Error::from_io(err)),
            }
        }
        let real = fs::canonicalize(cursor).map_err(Error::from_io)?;
        let mut result = self.confine(real)?;
        for name in missing.iter().rev() {
            result.push(name);
        }
        Ok(result)
    }
}

fn metadata_from(metadata: &fs::Metadata) -> Metadata {
    let kind = if metadata.file_type().is_symlink() {
        FileKind::Symlink
    } else if metadata.is_dir() {
        FileKind::Directory
    } else {
        FileKind::File
    };
    Metadata {
        kind,
        len: if matches!(kind, FileKind::File) {
            metadata.len()
        } else {
            0
        },
        modified: metadata.modified().ok(),
    }
}

impl Backend for LocalFS {
    fn read(&self, path: &Path) -> Result<Vec<u8>, Error> {
        let real = self.resolve(path, true)?;
        let metadata = fs::metadata(&real).map_err(Error::from_io)?;
        if metadata.is_dir() {
            return Err(Error::new(ErrorKind::NotAFile));
        }
        fs::read(&real).map_err(Error::from_io)
    }

    fn write(&self, path: &Path, contents: &[u8]) -> Result<(), Error> {
        let real = self.resolve(path, true)?;
        if fs::metadata(&real).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(Error::new(ErrorKind::NotAFile));
        }
        fs::write(&real, contents).map_err(Error::from_io)
    }

    fn stat(&self, path: &Path) -> Result<Metadata, Error> {
        let real = self.resolve(path, true)?;
        let metadata = fs::metadata(&real).map_err(Error::from_io)?;
        Ok(metadata_from(&metadata))
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<Entry>, Error> {
        let real = self.resolve(path, true)?;
        let metadata = fs::metadata(&real).map_err(Error::from_io)?;
        if !metadata.is_dir() {
            return Err(Error::new(ErrorKind::NotADirectory));
        }
        let mut entries = Vec::new();
        for entry in fs::read_dir(&real).map_err(Error::from_io)? {
            let entry = entry.map_err(Error::from_io)?;
            let name = entry.file_name().into_string().map_err(|_| {
                Error::new(ErrorKind::Other).with_message("entry name is not valid UTF-8")
            })?;
            // 不跟随条目里的符号链接，避免借列目录探测 root 之外的目标。
            let metadata = fs::symlink_metadata(entry.path()).map_err(Error::from_io)?;
            entries.push(Entry {
                name,
                metadata: metadata_from(&metadata),
            });
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(entries)
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), Error> {
        let real = self.resolve(path, true)?;
        fs::create_dir_all(&real).map_err(Error::from_io)
    }

    fn remove(&self, path: &Path) -> Result<(), Error> {
        if path.is_root() {
            return Err(
                Error::new(ErrorKind::PermissionDenied).with_message("cannot remove a mount root")
            );
        }
        let real = self.resolve(path, false)?;
        let metadata = fs::symlink_metadata(&real).map_err(Error::from_io)?;
        if metadata.is_dir() {
            fs::remove_dir_all(&real).map_err(Error::from_io)
        } else {
            fs::remove_file(&real).map_err(Error::from_io)
        }
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), Error> {
        if from == to {
            return Ok(());
        }
        if from.is_root() {
            return Err(
                Error::new(ErrorKind::PermissionDenied).with_message("cannot rename a mount root")
            );
        }
        let from_real = self.resolve(from, false)?;
        let from_metadata = fs::symlink_metadata(&from_real).map_err(Error::from_io)?;
        let to_real = self.resolve(to, false)?;
        match fs::symlink_metadata(&to_real) {
            Ok(_) => return Err(Error::new(ErrorKind::AlreadyExists)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(Error::from_io(err)),
        }
        if from_metadata.is_dir() && to.starts_with(from) {
            return Err(Error::invalid_path("cannot move a directory into itself"));
        }
        fs::rename(&from_real, &to_real).map_err(Error::from_io)
    }

    fn host_path(&self, path: &Path) -> Result<Option<PathBuf>, Error> {
        self.resolve(path, true).map(Some)
    }
}
