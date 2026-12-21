//! 虚拟文件系统：按路径前缀把操作路由到挂载的后端。

use std::cmp::Reverse;
use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;

use crate::error::{Error, ErrorKind};
use crate::fs::{Backend, DirEntry, Metadata};
use crate::path::Path;

pub struct Vfs {
    mounts: Vec<Mount>,
}

struct Mount {
    path: Path,
    backend: Arc<dyn Backend>,
    read_only: bool,
}

impl Vfs {
    pub fn new() -> Self {
        Self { mounts: Vec::new() }
    }

    /// 把后端挂载到虚拟路径 `path`；挂载点已存在时返回
    /// [`ErrorKind::AlreadyExists`]。
    pub fn mount<B: Backend + 'static>(&mut self, path: &str, backend: B) -> Result<(), Error> {
        self.add_mount(path, Arc::new(backend), false)
    }

    /// 以只读方式挂载；所有写操作都会返回 [`ErrorKind::ReadOnly`]。
    pub fn mount_read_only<B: Backend + 'static>(
        &mut self,
        path: &str,
        backend: B,
    ) -> Result<(), Error> {
        self.add_mount(path, Arc::new(backend), true)
    }

    fn add_mount(
        &mut self,
        path: &str,
        backend: Arc<dyn Backend>,
        read_only: bool,
    ) -> Result<(), Error> {
        let path = Path::parse(path)?;
        if self.mounts.iter().any(|mount| mount.path == path) {
            return Err(Error::new(ErrorKind::AlreadyExists)
                .with_message(format!("mount point {path} already exists")));
        }
        self.mounts.push(Mount {
            path,
            backend,
            read_only,
        });
        // 最长前缀优先，保证嵌套挂载点路由正确。
        self.mounts
            .sort_by_key(|mount| Reverse(mount.path.as_str().len()));
        Ok(())
    }

    fn route(&self, path: &Path) -> Result<(&Mount, Path), Error> {
        for mount in &self.mounts {
            if !path.starts_with(&mount.path) {
                continue;
            }
            let relative = if mount.path.is_root() {
                path.clone()
            } else if path == &mount.path {
                Path::root()
            } else {
                let rest = &path.as_str()[mount.path.as_str().len()..];
                Path::parse(rest)?
            };
            return Ok((mount, relative));
        }
        Err(Error::new(ErrorKind::NotFound).with_message(format!("no mount covers {path}")))
    }

    pub fn read(&self, path: &Path) -> Result<Vec<u8>, Error> {
        let (mount, relative) = self.route(path)?;
        mount.backend.read(&relative)
    }

    pub fn write(&self, path: &Path, contents: &[u8]) -> Result<(), Error> {
        let (mount, relative) = self.route(path)?;
        mount.writable()?;
        mount.backend.write(&relative, contents)
    }

    /// 写入文件，并递归创建缺失的父目录。
    ///
    /// 父路径上是文件时返回 [`ErrorKind::NotADirectory`]；只读挂载在创建目录前
    /// 就返回 [`ErrorKind::ReadOnly`]。
    pub fn write_with_parents(&self, path: &Path, contents: &[u8]) -> Result<(), Error> {
        let (mount, relative) = self.route(path)?;
        mount.writable()?;
        if let Some(parent) = relative.parent() {
            mount
                .backend
                .create_dir_all(&parent)
                .map_err(|err| match err.kind() {
                    ErrorKind::AlreadyExists => Error::new(ErrorKind::NotADirectory)
                        .with_message(format!("{parent} exists and is not a directory")),
                    _ => err,
                })?;
        }
        mount.backend.write(&relative, contents)
    }

    pub fn stat(&self, path: &Path) -> Result<Metadata, Error> {
        let (mount, relative) = self.route(path)?;
        mount.backend.stat(&relative)
    }

    pub fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, Error> {
        let (mount, relative) = self.route(path)?;
        let entries = mount.backend.read_dir(&relative)?;
        entries
            .into_iter()
            .map(|entry| {
                let entry_path = path.child(&entry.name)?;
                Ok(DirEntry {
                    path: entry_path,
                    metadata: entry.metadata,
                })
            })
            .collect()
    }

    pub fn create_dir_all(&self, path: &Path) -> Result<(), Error> {
        let (mount, relative) = self.route(path)?;
        mount.writable()?;
        mount.backend.create_dir_all(&relative)
    }

    pub fn remove(&self, path: &Path) -> Result<(), Error> {
        let (mount, relative) = self.route(path)?;
        mount.writable()?;
        mount.backend.remove(&relative)
    }

    pub fn rename(&self, from: &Path, to: &Path) -> Result<(), Error> {
        let (from_mount, from_relative) = self.route(from)?;
        let (to_mount, to_relative) = self.route(to)?;
        if !std::ptr::eq(from_mount, to_mount) {
            return Err(Error::new(ErrorKind::CrossMount)
                .with_message(format!("cannot rename {from} to {to} across mounts")));
        }
        from_mount.writable()?;
        from_mount.backend.rename(&from_relative, &to_relative)
    }

    /// 路径存在时返回 `true`；任何错误（包括未挂载、权限不足）都视为不存在。
    /// 需要区分错误时用 [`Vfs::try_exists`]。
    pub fn exists(&self, path: &Path) -> bool {
        matches!(self.try_exists(path), Ok(true))
    }

    /// 路径存在返回 `Ok(true)`，[`ErrorKind::NotFound`] 返回 `Ok(false)`，
    /// 其他错误（权限不足等）原样返回。
    pub fn try_exists(&self, path: &Path) -> Result<bool, Error> {
        match self.stat(path) {
            Ok(_) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
        }
    }

    /// 把虚拟路径映射为宿主机真实路径；缓存/内存等虚拟后端返回 `None`。
    pub fn host_path(&self, path: &Path) -> Result<Option<PathBuf>, Error> {
        let (mount, relative) = self.route(path)?;
        mount.backend.host_path(&relative)
    }
}

impl Default for Vfs {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for Vfs {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mounts: Vec<(&Path, bool)> = self
            .mounts
            .iter()
            .map(|mount| (&mount.path, mount.read_only))
            .collect();
        f.debug_struct("Vfs").field("mounts", &mounts).finish()
    }
}

impl Mount {
    fn writable(&self) -> Result<(), Error> {
        if self.read_only {
            return Err(Error::new(ErrorKind::ReadOnly)
                .with_message(format!("mount {} is read-only", self.path)));
        }
        Ok(())
    }
}
