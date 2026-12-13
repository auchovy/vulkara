package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermission;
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

	static void write(Path path, String text) throws IOException {
		Path target = path.toAbsolutePath();
		Path dir = target.getParent();
		Path tmp = Files.createTempFile(dir, target.getFileName() + ".",
					       ".tmp");

		try {
			Files.writeString(tmp, text, StandardCharsets.UTF_8);

			try {
				Files.setPosixFilePermissions(tmp, OWNER);
			} catch (UnsupportedOperationException ignored) {
				// 不是 POSIX 文件系统，靠 umask
			}

			Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING,
				   StandardCopyOption.ATOMIC_MOVE);
		} finally {
			Files.deleteIfExists(tmp);
		}
	}
}
