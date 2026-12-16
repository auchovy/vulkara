package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.nio.file.attribute.GroupPrincipal;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.UserPrincipal;
import java.util.Set;

/*
 * 数据文件的原子写：先写同目录临时文件，再改名覆盖。
 *
 * 崩溃或断电时要么是旧内容，要么是新内容，不会留下半截账号表。
 * 临时文件建出来就是 0600，改名后原文件权限被替换掉。
 */
final class Store {
	private static final Set<PosixFilePermission> OWNER =
		Set.of(PosixFilePermission.OWNER_READ,
		       PosixFilePermission.OWNER_WRITE);

	private Store() {
	}

	/*
	 * 文件身份快照。mtime 在粗粒度文件系统上可能相同，所以同时比较大小和
	 * fileKey（原子改名后 inode 会变），避免一次快速改写被漏掉。
	 */
	record Stamp(FileTime modified, long size, Object key) {
	}

	static Stamp stamp(Path path) throws IOException {
		try {
			BasicFileAttributes attr = Files.readAttributes(path,
								       BasicFileAttributes.class);

			return new Stamp(attr.lastModifiedTime(), attr.size(),
					 attr.fileKey());
		} catch (NoSuchFileException e) {
			return null;
		}
	}

	static void write(Path path, String text) throws IOException {
		Path target = path.toAbsolutePath();
		Path dir = target.getParent();

		/*
		 * CLI 可能以 root 运行，服务却用普通账号。改名会换掉属主，
		 * 服务之后就读不到了；能保留就保留。
		 */
		UserPrincipal owner = null;
		GroupPrincipal group = null;

		if (Files.exists(target)) {
			owner = Files.getOwner(target);

			PosixFileAttributeView view = Files.getFileAttributeView(
				target, PosixFileAttributeView.class);

			if (view != null)
				group = view.readAttributes().group();
		}

		Path tmp = Files.createTempFile(dir, target.getFileName() + ".",
					       ".tmp");

		try {
			Files.writeString(tmp, text, StandardCharsets.UTF_8);

			try {
				Files.setPosixFilePermissions(tmp, OWNER);
			} catch (UnsupportedOperationException ignored) {
				// 不是 POSIX 文件系统，靠 umask
			}

			keepOwner(tmp, owner, group);

			Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING,
				   StandardCopyOption.ATOMIC_MOVE);
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	private static void keepOwner(Path file, UserPrincipal owner,
				      GroupPrincipal group) {
		try {
			if (owner != null && !owner.equals(Files.getOwner(file)))
				Files.setOwner(file, owner);

			PosixFileAttributeView view = Files.getFileAttributeView(
				file, PosixFileAttributeView.class);

			if (group != null && view != null &&
			    !group.equals(view.readAttributes().group()))
				view.setGroup(group);
		} catch (IOException ignored) {
			// 改不了属主就照常写，服务下次自己重读
		}
	}
}
