//! 虚拟文件系统（VFS）。
//!
//! 统一的文件访问层：所有路径都是规范化的 POSIX 风格绝对虚拟路径，
//! 由 [`Vfs`] 按最长前缀路由到挂载的后端。每个后端负责自己的存储边界：
//! [`MemoryFs`] 完全驻留内存，[`LocalFs`] 映射到真实目录并拒绝越界访问。
//!
//! 后续 AI 工具只依赖这里的 [`Vfs`] 接口，不直接接触宿主文件系统。
//!
//! ```
//! use vfs::{MemoryFs, Path, Vfs};
//!
//! # fn main() -> Result<(), vfs::Error> {
//! let mut vfs = Vfs::new();
//! vfs.mount("/workspace", MemoryFs::new())?;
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
pub use local::LocalFs;
pub use memory::MemoryFs;
pub use path::Path;
pub use vfs::Vfs;
