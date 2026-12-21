//! 文件元数据、目录项与后端抽象。

use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

use crate::error::Error;
use crate::path::Path;

/// 文件类型。
///
/// `stat` 跟随符号链接返回目标类型；目录列表（`read_dir`）不跟随，
/// 符号链接（含 Windows junction）以 `Symlink` 列出。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    File,
    Directory,
    Symlink,
}

/// 路径的元数据快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Metadata {
    pub kind: FileKind,
    /// 普通文件字节数；目录和符号链接为 0。
    pub len: u64,
    /// 修改时间，后端无法提供时为 `None`。
    pub modified: Option<SystemTime>,
}

/// [`Vfs::read_dir`](crate::Vfs::read_dir) 返回的目录项，`path` 是完整虚拟路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub path: Path,
    pub metadata: Metadata,
}

/// 后端返回的目录项，`name` 是单个路径段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub metadata: Metadata,
}

/// 可挂载到 [`Vfs`](crate::Vfs) 的存储后端。
///
/// 所有路径都是挂载点内的绝对虚拟路径：挂载点本身是 `/`，子路径如 `/src/main.rs`。
/// 实现必须拒绝删除或改名 `/`，且任何操作都不应越过自己的存储根。
/// 后端不负责只读挂载检查，[`Vfs`](crate::Vfs) 在路由层统一处理。
pub trait Backend: Send + Sync {
    fn read(&self, path: &Path) -> Result<Vec<u8>, Error>;

    fn write(&self, path: &Path, contents: &[u8]) -> Result<(), Error>;

    /// 读取路径元数据；有符号链接的后端跟随链接，越界目标按实现拒绝。
    fn stat(&self, path: &Path) -> Result<Metadata, Error>;

    /// 列出目录项；不跟随条目里的符号链接，链接按 [`FileKind::Symlink`] 列出。
    fn read_dir(&self, path: &Path) -> Result<Vec<Entry>, Error>;

    /// 递归创建目录；目录已存在时成功，目标为文件时返回
    /// [`ErrorKind::AlreadyExists`](crate::ErrorKind::AlreadyExists)。
    fn create_dir_all(&self, path: &Path) -> Result<(), Error>;

    /// 删除文件或目录；目录会连同内容递归删除。
    fn remove(&self, path: &Path) -> Result<(), Error>;

    /// 改名或移动；目标已存在时返回
    /// [`ErrorKind::AlreadyExists`](crate::ErrorKind::AlreadyExists)，不覆盖。
    fn rename(&self, from: &Path, to: &Path) -> Result<(), Error>;

    /// 把挂载内虚拟路径映射为宿主机真实路径；纯虚拟后端返回 `None`。
    ///
    /// 路径还不存在时允许基于存储根拼出路径，但结果不得越出本后端的存储根。
    fn host_path(&self, _path: &Path) -> Result<Option<PathBuf>, Error> {
        Ok(None)
    }
}

impl<T: Backend + ?Sized> Backend for Arc<T> {
    fn read(&self, path: &Path) -> Result<Vec<u8>, Error> {
        (**self).read(path)
    }

    fn write(&self, path: &Path, contents: &[u8]) -> Result<(), Error> {
        (**self).write(path, contents)
    }

    fn stat(&self, path: &Path) -> Result<Metadata, Error> {
        (**self).stat(path)
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<Entry>, Error> {
        (**self).read_dir(path)
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), Error> {
        (**self).create_dir_all(path)
    }

    fn remove(&self, path: &Path) -> Result<(), Error> {
        (**self).remove(path)
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), Error> {
        (**self).rename(from, to)
    }

    fn host_path(&self, path: &Path) -> Result<Option<PathBuf>, Error> {
        (**self).host_path(path)
    }
}
