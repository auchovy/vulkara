use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use vfs::{ErrorKind, FileKind, LocalFS, MemoryFS, Path, VFS};

fn path(input: &str) -> Path {
    Path::parse(input).unwrap()
}

/// 让 MemoryFS 与 LocalFS 跑同一套行为测试。
fn backend_suite(vfs: &VFS, root: &Path) {
    let hello = root.resolve("hello.txt").unwrap();
    assert!(matches!(
        vfs.read(&hello),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));
    assert!(!vfs.exists(&hello));
    assert_eq!(vfs.stat(root).unwrap().kind, FileKind::Directory);
    assert!(vfs.read_dir(root).unwrap().is_empty());

    // 父目录不存在时不能写入
    let nested = root.resolve("src/main.rs").unwrap();
    assert!(matches!(
        vfs.write(&nested, b"fn main() {}"),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));

    vfs.create_dir_all(&root.resolve("src").unwrap()).unwrap();
    // create_dir_all 幂等
    vfs.create_dir_all(&root.resolve("src").unwrap()).unwrap();
    vfs.write(&nested, b"fn main() {}").unwrap();
    assert_eq!(vfs.read(&nested).unwrap(), b"fn main() {}");
    let meta = vfs.stat(&nested).unwrap();
    assert_eq!(meta.kind, FileKind::File);
    assert_eq!(meta.len, 12);
    assert!(meta.modified.is_some());

    // 覆盖写
    vfs.write(&nested, b"fn main() { }").unwrap();
    assert_eq!(vfs.read(&nested).unwrap(), b"fn main() { }");

    // read_dir 返回完整虚拟路径并按名字排序
    vfs.write(&hello, b"hello").unwrap();
    let entries = vfs.read_dir(root).unwrap();
    let names: Vec<&str> = entries.iter().map(|entry| entry.path.as_str()).collect();
    assert_eq!(names, ["/ws/hello.txt", "/ws/src"]);
    assert_eq!(entries[0].metadata.kind, FileKind::File);
    assert_eq!(entries[0].metadata.len, 5);
    assert_eq!(entries[1].metadata.kind, FileKind::Directory);

    // 类型不匹配
    assert!(matches!(
        vfs.read(root),
        Err(err) if err.kind() == ErrorKind::NotAFile
    ));
    assert!(matches!(
        vfs.write(root, b"x"),
        Err(err) if err.kind() == ErrorKind::NotAFile
    ));
    assert!(matches!(
        vfs.read_dir(&hello),
        Err(err) if err.kind() == ErrorKind::NotADirectory
    ));
    assert!(matches!(
        vfs.create_dir_all(&nested),
        Err(err) if err.kind() == ErrorKind::AlreadyExists
    ));

    // rename：不覆盖已有目标
    assert!(matches!(
        vfs.rename(&nested, &hello),
        Err(err) if err.kind() == ErrorKind::AlreadyExists
    ));
    let moved = root.resolve("moved.txt").unwrap();
    vfs.rename(&hello, &moved).unwrap();
    assert!(!vfs.exists(&hello));
    assert_eq!(vfs.read(&moved).unwrap(), b"hello");
    vfs.rename(&moved, &moved).unwrap();

    // 目录改名，且不能移进自身
    let src = root.resolve("src").unwrap();
    let code = root.resolve("code").unwrap();
    vfs.rename(&src, &code).unwrap();
    assert_eq!(
        vfs.read(&root.resolve("code/main.rs").unwrap()).unwrap(),
        b"fn main() { }"
    );
    assert!(matches!(
        vfs.rename(&code, &root.resolve("code/inner").unwrap()),
        Err(err) if err.kind() == ErrorKind::InvalidPath
    ));
    // 目标父目录不存在
    assert!(matches!(
        vfs.rename(
            &root.resolve("code/main.rs").unwrap(),
            &root.resolve("missing/main.rs").unwrap()
        ),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));

    // remove：文件和递归目录
    vfs.remove(&moved).unwrap();
    assert!(!vfs.exists(&moved));
    vfs.remove(&code).unwrap();
    assert!(!vfs.exists(&code));
    assert!(vfs.read_dir(root).unwrap().is_empty());
    assert!(matches!(
        vfs.remove(&moved),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));
    assert!(matches!(
        vfs.remove(root),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.rename(root, &root.resolve("x").unwrap()),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));

    // write_with_parents 自动创建缺失的父目录
    let deep = root.resolve("deep/nested/file.txt").unwrap();
    vfs.write_with_parents(&deep, b"deep").unwrap();
    assert_eq!(vfs.read(&deep).unwrap(), b"deep");
    vfs.remove(&root.resolve("deep").unwrap()).unwrap();

    // 父路径是文件时拒绝，而不是覆盖成目录
    let blocker = root.resolve("blocker").unwrap();
    vfs.write(&blocker, b"x").unwrap();
    assert!(matches!(
        vfs.write_with_parents(&blocker.resolve("child.txt").unwrap(), b"x"),
        Err(err) if err.kind() == ErrorKind::NotADirectory
    ));
    vfs.remove(&blocker).unwrap();
}

#[test]
fn memory_backend_operations() {
    let mut vfs = VFS::new();
    vfs.mount("/ws", MemoryFS::new()).unwrap();
    assert_eq!(vfs.host_path(&path("/ws/any.txt")).unwrap(), None);
    backend_suite(&vfs, &path("/ws"));
}

#[test]
fn local_backend_operations() {
    let dir = TempDir::new();
    let mut vfs = VFS::new();
    vfs.mount("/ws", LocalFS::new(&dir.path).unwrap()).unwrap();
    backend_suite(&vfs, &path("/ws"));
}

#[test]
fn local_backend_maps_to_host_directory() {
    let dir = TempDir::new();
    let real_root = std::fs::canonicalize(&dir.path).unwrap();
    let local = LocalFS::new(&dir.path).unwrap();
    assert_eq!(local.root(), real_root);
    let mut vfs = VFS::new();
    vfs.mount("/ws", local).unwrap();

    vfs.write(&path("/ws/a.txt"), b"abc").unwrap();
    assert_eq!(std::fs::read(dir.path.join("a.txt")).unwrap(), b"abc");

    std::fs::write(dir.path.join("b.txt"), b"xyz").unwrap();
    assert_eq!(vfs.read(&path("/ws/b.txt")).unwrap(), b"xyz");

    assert_eq!(
        vfs.host_path(&path("/ws/a.txt")).unwrap(),
        Some(real_root.join("a.txt"))
    );
    assert_eq!(
        vfs.host_path(&path("/ws/new/child.txt")).unwrap(),
        Some(real_root.join("new").join("child.txt"))
    );
}

#[test]
fn local_backend_requires_a_directory() {
    let dir = TempDir::new();
    let file = dir.path.join("file");
    std::fs::write(&file, b"").unwrap();
    assert!(matches!(
        LocalFS::new(&file),
        Err(err) if err.kind() == ErrorKind::NotADirectory
    ));
    assert!(matches!(
        LocalFS::new(dir.path.join("missing")),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));
}

#[cfg(unix)]
#[test]
fn local_backend_confines_symlinks() {
    use std::os::unix::fs::symlink;

    let outside = TempDir::new();
    std::fs::write(outside.path.join("secret.txt"), b"secret").unwrap();
    let inside = TempDir::new();
    symlink(
        outside.path.join("secret.txt"),
        inside.path.join("link.txt"),
    )
    .unwrap();
    symlink(&outside.path, inside.path.join("escape")).unwrap();
    symlink(&inside.path, inside.path.join("loop")).unwrap();

    let mut vfs = VFS::new();
    vfs.mount("/ws", LocalFS::new(&inside.path).unwrap())
        .unwrap();

    // read_dir 把目录链接按文件列出，递归遍历不会进入链接
    let entries = vfs.read_dir(&path("/ws")).unwrap();
    let loop_entry = entries
        .iter()
        .find(|entry| entry.path == path("/ws/loop"))
        .unwrap();
    assert_eq!(loop_entry.metadata.kind, FileKind::Symlink);
    // stat 跟随链接，read_dir 列出链接本身
    assert_eq!(
        vfs.stat(&path("/ws/loop")).unwrap().kind,
        FileKind::Directory
    );
    assert!(matches!(
        vfs.host_path(&path("/ws/escape")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.try_exists(&path("/ws/escape")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.read(&path("/ws/link.txt")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.read(&path("/ws/escape/secret.txt")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.write(&path("/ws/escape/new.txt"), b"x"),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.create_dir_all(&path("/ws/escape/dir")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    // 删除链接本身不能碰到链接目标
    vfs.remove(&path("/ws/link.txt")).unwrap();
    assert_eq!(
        std::fs::read(outside.path.join("secret.txt")).unwrap(),
        b"secret"
    );
}

#[cfg(windows)]
#[test]
fn local_backend_confines_junctions() {
    let outside = TempDir::new();
    std::fs::write(outside.path.join("secret.txt"), b"secret").unwrap();
    let inside = TempDir::new();
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(inside.path.join("escape"))
        .arg(&outside.path)
        .status()
        .unwrap();
    assert!(status.success());

    let mut vfs = VFS::new();
    vfs.mount("/ws", LocalFS::new(&inside.path).unwrap())
        .unwrap();
    // junction 在 read_dir 里同样按文件列出，递归遍历不会跟着它离开 root 或成环
    let entries = vfs.read_dir(&path("/ws")).unwrap();
    let escape = entries
        .iter()
        .find(|entry| entry.path == path("/ws/escape"))
        .unwrap();
    assert_eq!(escape.metadata.kind, FileKind::Symlink);
    assert!(matches!(
        vfs.host_path(&path("/ws/escape")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.read(&path("/ws/escape/secret.txt")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.write(&path("/ws/escape/new.txt"), b"x"),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
}

#[cfg(windows)]
#[test]
fn local_backend_rejects_drive_prefix_segments() {
    let dir = TempDir::new();
    let mut vfs = VFS::new();
    vfs.mount("/ws", LocalFS::new(&dir.path).unwrap()).unwrap();
    assert!(matches!(
        vfs.read(&path("/ws/C:/Windows/win.ini")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
    assert!(matches!(
        vfs.read(&path("/ws/C:foo")),
        Err(err) if err.kind() == ErrorKind::PermissionDenied
    ));
}

#[test]
fn vfs_routes_by_longest_mount_prefix() {
    let mut vfs = VFS::new();
    vfs.mount("/workspace", MemoryFS::new()).unwrap();
    vfs.mount_read_only("/workspace/ro", MemoryFS::new())
        .unwrap();
    assert!(format!("{vfs:?}").contains("/workspace/ro"));

    let ro = path("/workspace/ro");
    assert!(matches!(
        vfs.write(&ro.resolve("a.txt").unwrap(), b"x"),
        Err(err) if err.kind() == ErrorKind::ReadOnly
    ));
    assert!(matches!(
        vfs.create_dir_all(&ro.resolve("dir").unwrap()),
        Err(err) if err.kind() == ErrorKind::ReadOnly
    ));
    assert!(matches!(
        vfs.write_with_parents(&ro.resolve("deep/a.txt").unwrap(), b"x"),
        Err(err) if err.kind() == ErrorKind::ReadOnly
    ));
    assert!(matches!(
        vfs.remove(&ro),
        Err(err) if err.kind() == ErrorKind::ReadOnly
    ));
    assert!(vfs.read_dir(&ro).is_ok());

    // 组件边界：/workspace/rookie 不属于 /workspace/ro
    let rookie = path("/workspace/rookie");
    vfs.write(&rookie, b"ok").unwrap();
    assert_eq!(vfs.read(&rookie).unwrap(), b"ok");

    // 跨挂载点改名
    assert!(matches!(
        vfs.rename(&rookie, &path("/workspace/ro/rookie")),
        Err(err) if err.kind() == ErrorKind::CrossMount
    ));

    // 没有挂载覆盖的路径
    assert!(matches!(
        vfs.read(&path("/elsewhere/x")),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));
    assert!(matches!(
        vfs.host_path(&path("/elsewhere/x")),
        Err(err) if err.kind() == ErrorKind::NotFound
    ));
    assert!(!vfs.exists(&path("/elsewhere/x")));
    assert!(!vfs.try_exists(&path("/elsewhere/x")).unwrap());
    assert!(vfs.try_exists(&rookie).unwrap());

    // 根挂载作为兜底，同时不影响更长的挂载点
    vfs.mount("/", MemoryFS::new()).unwrap();
    vfs.write(&path("/top.txt"), b"top").unwrap();
    assert_eq!(vfs.read(&path("/top.txt")).unwrap(), b"top");
    assert_eq!(vfs.read(&path("/workspace/rookie")).unwrap(), b"ok");
}

#[test]
fn vfs_validates_mount_points() {
    let mut vfs = VFS::new();
    vfs.mount("/workspace", MemoryFS::new()).unwrap();
    assert!(matches!(
        vfs.mount("/workspace", MemoryFS::new()),
        Err(err) if err.kind() == ErrorKind::AlreadyExists
    ));
    assert!(matches!(
        vfs.mount("relative", MemoryFS::new()),
        Err(err) if err.kind() == ErrorKind::InvalidPath
    ));

    // 共享同一个后端句柄：经 Arc 挂载两份，写入对两边都可见
    let shared: Arc<MemoryFS> = Arc::new(MemoryFS::new());
    vfs.mount("/one", shared.clone()).unwrap();
    vfs.mount("/two", shared).unwrap();
    vfs.write(&path("/one/a.txt"), b"shared").unwrap();
    assert_eq!(vfs.read(&path("/two/a.txt")).unwrap(), b"shared");
}

#[test]
fn vfs_is_send_and_sync() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<VFS>();
    assert_send_sync::<vfs::Error>();
    assert_send_sync::<Path>();
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("vulkara-vfs-{}-{id}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}
