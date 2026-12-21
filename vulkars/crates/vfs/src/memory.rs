//! 内存后端：完全驻留在内存里的虚拟文件系统，用于测试与临时工作区。

use std::collections::BTreeMap;
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::SystemTime;

use crate::error::{Error, ErrorKind};
use crate::fs::{Backend, Entry, FileKind, Metadata};
use crate::path::Path;

pub struct MemoryFs {
    root: RwLock<Node>,
}

enum Node {
    File(File),
    Directory(Directory),
}

struct File {
    data: Vec<u8>,
    modified: SystemTime,
}

struct Directory {
    children: BTreeMap<String, Node>,
    modified: SystemTime,
}

impl Node {
    fn directory() -> Self {
        Node::Directory(Directory {
            children: BTreeMap::new(),
            modified: SystemTime::now(),
        })
    }

    fn metadata(&self) -> Metadata {
        match self {
            Node::File(file) => Metadata {
                kind: FileKind::File,
                len: file.data.len() as u64,
                modified: Some(file.modified),
            },
            Node::Directory(directory) => Metadata {
                kind: FileKind::Directory,
                len: 0,
                modified: Some(directory.modified),
            },
        }
    }
}

impl MemoryFs {
    pub fn new() -> Self {
        Self {
            root: RwLock::new(Node::directory()),
        }
    }

    fn read_lock(&self) -> RwLockReadGuard<'_, Node> {
        self.root.read().unwrap_or_else(|err| err.into_inner())
    }

    fn write_lock(&self) -> RwLockWriteGuard<'_, Node> {
        self.root.write().unwrap_or_else(|err| err.into_inner())
    }
}

impl Default for MemoryFs {
    fn default() -> Self {
        Self::new()
    }
}

fn lookup<'a>(node: &'a Node, path: &Path) -> Result<&'a Node, Error> {
    let mut current = node;
    for name in path.segments() {
        current = match current {
            Node::Directory(directory) => directory
                .children
                .get(name)
                .ok_or_else(|| Error::new(ErrorKind::NotFound))?,
            Node::File(_) => return Err(Error::new(ErrorKind::NotADirectory)),
        };
    }
    Ok(current)
}

fn lookup_mut<'a>(node: &'a mut Node, path: &Path) -> Result<&'a mut Node, Error> {
    let mut current = node;
    for name in path.segments() {
        current = match current {
            Node::Directory(directory) => directory
                .children
                .get_mut(name)
                .ok_or_else(|| Error::new(ErrorKind::NotFound))?,
            Node::File(_) => return Err(Error::new(ErrorKind::NotADirectory)),
        };
    }
    Ok(current)
}

fn create_dirs(node: &mut Node, path: &Path) -> Result<(), Error> {
    let mut current = node;
    let segments: Vec<&str> = path.segments().collect();
    for name in &segments {
        current = match current {
            Node::Directory(directory) => directory
                .children
                .entry((*name).to_string())
                .or_insert_with(Node::directory),
            Node::File(_) => return Err(Error::new(ErrorKind::NotADirectory)),
        };
    }
    match current {
        Node::Directory(_) => Ok(()),
        Node::File(_) => Err(Error::new(ErrorKind::AlreadyExists)),
    }
}

fn directory_mut(node: &mut Node) -> Result<&mut Directory, Error> {
    match node {
        Node::Directory(directory) => Ok(directory),
        Node::File(_) => Err(Error::new(ErrorKind::NotADirectory)),
    }
}

fn split_parent(path: &Path) -> Result<(Path, &str), Error> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new(ErrorKind::PermissionDenied))?;
    let name = path
        .file_name()
        .ok_or_else(|| Error::new(ErrorKind::PermissionDenied))?;
    Ok((parent, name))
}

impl Backend for MemoryFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>, Error> {
        let root = self.read_lock();
        match lookup(&root, path)? {
            Node::File(file) => Ok(file.data.clone()),
            Node::Directory(_) => Err(Error::new(ErrorKind::NotAFile)),
        }
    }

    fn write(&self, path: &Path, contents: &[u8]) -> Result<(), Error> {
        let (parent, name) = split_parent(path).map_err(|_| Error::new(ErrorKind::NotAFile))?;
        let mut root = self.write_lock();
        let current = lookup_mut(&mut root, &parent)?;
        let directory = directory_mut(current)?;
        match directory.children.get_mut(name) {
            Some(Node::File(file)) => {
                file.data.clear();
                file.data.extend_from_slice(contents);
                file.modified = SystemTime::now();
            }
            Some(Node::Directory(_)) => return Err(Error::new(ErrorKind::NotAFile)),
            None => {
                directory.children.insert(
                    name.to_string(),
                    Node::File(File {
                        data: contents.to_vec(),
                        modified: SystemTime::now(),
                    }),
                );
                directory.modified = SystemTime::now();
            }
        }
        Ok(())
    }

    fn stat(&self, path: &Path) -> Result<Metadata, Error> {
        let root = self.read_lock();
        Ok(lookup(&root, path)?.metadata())
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<Entry>, Error> {
        let root = self.read_lock();
        match lookup(&root, path)? {
            Node::Directory(directory) => Ok(directory_entries(directory)),
            Node::File(_) => Err(Error::new(ErrorKind::NotADirectory)),
        }
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), Error> {
        let mut root = self.write_lock();
        create_dirs(&mut root, path)
    }

    fn remove(&self, path: &Path) -> Result<(), Error> {
        if path.is_root() {
            return Err(
                Error::new(ErrorKind::PermissionDenied).with_message("cannot remove a mount root")
            );
        }
        let (parent, name) = split_parent(path)?;
        let mut root = self.write_lock();
        let current = lookup_mut(&mut root, &parent)?;
        let directory = directory_mut(current)?;
        directory
            .children
            .remove(name)
            .ok_or_else(|| Error::new(ErrorKind::NotFound))?;
        directory.modified = SystemTime::now();
        Ok(())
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
        if to.is_root() {
            return Err(
                Error::new(ErrorKind::AlreadyExists).with_message("target path already exists")
            );
        }
        let (from_parent, from_name) = split_parent(from)?;
        let (to_parent, to_name) = split_parent(to)?;
        let mut root = self.write_lock();

        // 先做完全部检查，再真正移动节点，避免失败时丢掉源节点。
        let is_dir = matches!(lookup(&root, from)?, Node::Directory(_));
        if let Node::File(_) = lookup(&root, &to_parent)? {
            return Err(Error::new(ErrorKind::NotADirectory));
        }
        match lookup(&root, to) {
            Ok(_) => return Err(Error::new(ErrorKind::AlreadyExists)),
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
        if is_dir && to_parent.starts_with(from) {
            return Err(Error::invalid_path("cannot move a directory into itself"));
        }

        let from_dir = directory_mut(lookup_mut(&mut root, &from_parent)?)?;
        let node = from_dir
            .children
            .remove(from_name)
            .ok_or_else(|| Error::new(ErrorKind::NotFound))?;
        from_dir.modified = SystemTime::now();
        let to_dir = directory_mut(lookup_mut(&mut root, &to_parent)?)?;
        to_dir.children.insert(to_name.to_string(), node);
        to_dir.modified = SystemTime::now();
        Ok(())
    }
}

fn directory_entries(directory: &Directory) -> Vec<Entry> {
    directory
        .children
        .iter()
        .map(|(name, node)| Entry {
            name: name.clone(),
            metadata: node.metadata(),
        })
        .collect()
}
