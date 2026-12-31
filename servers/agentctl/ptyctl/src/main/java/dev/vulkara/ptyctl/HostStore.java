package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/*
 * PMT [261231]: 主机注册历史，记录出现过的节点键及其首次/最后在线时间。
 * 节点断开后记录仍保留，控制台据此显示离线主机；写盘用临时文件加原子改名。
 */
final class HostStore {
	// PMT [261231]: 主机历史条目，firstSeen/lastSeen 为毫秒时间戳
	record Host(String key, long firstSeen, long lastSeen) {
	}

	private final Path path;
	private final Map<String, Host> map = new ConcurrentHashMap<>();

	HostStore(Path path) throws IOException {
		this.path = path;
		load();
	}

	// PMT [261231]: 启动时加载历史主机，坏记录跳过以免整体读不出来
	private void load() throws IOException {
		if (!Files.exists(path))
			return;

		for (String raw : Files.readAllLines(path, StandardCharsets.UTF_8)) {
			String line = raw.trim();

			if (line.isEmpty() || line.startsWith("#"))
				continue;

			String[] parts = line.split("\\s+");

			if (parts.length != 3)
				continue;

			try {
				map.put(parts[0], new Host(parts[0],
							  Long.parseLong(parts[1]),
							  Long.parseLong(parts[2])));
			} catch (NumberFormatException ignored) {
				// 时间字段坏了就跳过这一行
			}
		}
	}

	// PMT [261231]: 节点注册和断开时刷新最后在线时间
	synchronized void seen(String key) throws IOException {
		long now = System.currentTimeMillis();
		Host old = map.get(key);

		map.put(key, new Host(key,
				      old == null ? now : old.firstSeen(), now));
		save();
	}

	Map<String, Host> snapshot() {
		return Map.copyOf(map);
	}

	private void save() throws IOException {
		StringBuilder sb = new StringBuilder("# ptyctl hosts\n");

		for (Map.Entry<String, Host> e : new TreeMap<>(map).entrySet()) {
			Host host = e.getValue();

			sb.append(host.key()).append(' ')
				.append(host.firstSeen()).append(' ')
				.append(host.lastSeen()).append('\n');
		}

		Path dir = path.toAbsolutePath().getParent();

		if (dir != null)
			Files.createDirectories(dir);

		Store.write(path, sb.toString());
	}
}
