//! 虚拟文件系统（VFS）。
//!
//! 统一的文件访问层：所有路径都是规范化的 POSIX 风格绝对虚拟路径，
//! 由 [`VFS`] 按最长前缀路由到挂载的后端。每个后端负责自己的存储边界：
//! [`MemoryFS`] 完全驻留内存，[`LocalFS`] 映射到真实目录并拒绝越界访问。
//!
//! 后续 AI 工具只依赖这里的 [`VFS`] 接口，不直接接触宿主文件系统。
//!
//! ```
//! use vfs::{MemoryFS, Path, VFS};
//!
//! # fn main() -> Result<(), vfs::Error> {
//! let mut vfs = VFS::new();
//! vfs.mount("/workspace", MemoryFS::new())?;
//! let file = Path::parse("/workspace/notes.txt")?;
//! vfs.write(&file, b"hello")?;
//! assert_eq!(vfs.read(&file)?, b"hello");
//! # Ok(())
//! # }
//! ```

mod error;
mod fs;
mod local;
mod memory;
mod path;
mod vfs;

pub use error::{Error, ErrorKind};
pub use fs::{Backend, DirEntry, Entry, FileKind, Metadata};
pub use local::LocalFS;
pub use memory::MemoryFS;
pub use path::Path;
pub use vfs::VFS;
