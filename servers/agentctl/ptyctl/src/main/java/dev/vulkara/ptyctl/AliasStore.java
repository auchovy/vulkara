package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/*
 * 别名表：别名 -> 节点键（host@ip）。
 *
 * 节点键带来源 IP，所以别名不会在 DHCP 换地址后悄悄指到另一台机器；
 * 换了地址就是新节点，需要重新绑定。写盘用临时文件加原子改名。
 */
final class AliasStore {
	private static final Set<String> RESERVED = Set.of(
		"serve", "list", "alias", "unalias", "exec", "help", "version");

	private final Path path;
	private final Map<String, String> map = new ConcurrentHashMap<>();

	AliasStore(Path path) throws IOException {
		this.path = path;
		load();
	}

	Path path() {
		return path;
	}

	private void load() throws IOException {
		if (!Files.exists(path))
			return;

		for (String raw : Files.readAllLines(path, StandardCharsets.UTF_8)) {
			String line = raw.trim();

			if (line.isEmpty() || line.startsWith("#"))
				continue;

			String[] parts = line.split("\\s+");

			if (parts.length == 2)
				map.put(parts[0], parts[1]);
		}
	}

	synchronized void set(String name, String node) throws IOException {
		map.put(name, node);
		save();
	}

	synchronized void remove(String name) throws IOException {
		if (map.remove(name) != null)
			save();
	}

	String get(String name) {
		return map.get(name);
	}

	Map<String, String> snapshot() {
		return Map.copyOf(map);
	}

	static boolean validName(String name) {
		if (name.isEmpty() || name.length() > 64 || RESERVED.contains(name))
			return false;

		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);
			boolean ok = Character.isLetterOrDigit(c) || c == '-' ||
				     c == '_' || c == '.';

			if (!ok)
				return false;
		}

		return true;
	}

	private void save() throws IOException {
		StringBuilder sb = new StringBuilder("# ptyctl aliases\n");

		for (Map.Entry<String, String> e : new TreeMap<>(map).entrySet())
			sb.append(e.getKey()).append(' ').append(e.getValue()).append('\n');

		Path dir = path.toAbsolutePath().getParent();

		if (dir != null)
			Files.createDirectories(dir);

		Path tmp = path.resolveSibling(path.getFileName() + ".tmp");

		Files.writeString(tmp, sb.toString(), StandardCharsets.UTF_8);
		Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING,
			   StandardCopyOption.ATOMIC_MOVE);
	}
}
