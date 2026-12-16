package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/*
 * 项目表。
 *
 * 一个项目有名字、给 agent 看的 prompt，以及若干服务；每个服务是一组
 * pty 节点键（host@ip）。节点只有出现在某个项目的服务里才算被授权，
 * 没被引用的节点谁都不能执行。
 *
 * 存成 apps.json；项目少，整份读写，临时文件加原子改名。
 */
final class Apps {
	record Service(String name, String prompt, List<String> keys) {
	}

	record App(long id, String name, String prompt,
		   List<Service> services) {
		Set<String> allKeys() {
			TreeSet<String> keys = new TreeSet<>();

			for (Service s : services)
				keys.addAll(s.keys());

			return keys;
		}

		List<String> keysOf(String service) {
			for (Service s : services)
				if (s.name().equals(service))
					return s.keys();

			return null;
		}
	}

	private final Path path;
	private long next = 1;
	private final Map<Long, App> map = new LinkedHashMap<>();

	Apps(Path path) throws IOException {
		this.path = path;
		load();
	}

	Path path() {
		return path;
	}

	synchronized List<App> all() {
		return new ArrayList<>(map.values());
	}

	synchronized App get(long id) {
		return map.get(id);
	}

	synchronized App create(String name, String prompt,
				List<Service> services) throws IOException {
		App app = build(next, name, prompt, services);

		next++;
		map.put(app.id(), app);
		save();

		return app;
	}

	synchronized App update(long id, String name, String prompt,
				List<Service> services) throws IOException {
		if (!map.containsKey(id))
			throw new IllegalArgumentException("no such project: " + id);

		App app = build(id, name, prompt, services);

		map.put(id, app);
		save();

		return app;
	}

	synchronized void remove(long id) throws IOException {
		if (map.remove(id) == null)
			return;

		save();
	}

	/* 哪些项目引用了这个节点键。 */
	synchronized List<Long> claimedBy(String key) {
		List<Long> ids = new ArrayList<>();

		for (App app : map.values())
			if (app.allKeys().contains(key))
				ids.add(app.id());

		return ids;
	}

	static boolean validService(String name) {
		if (name.isEmpty() || name.length() > 64)
			return false;

		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);

			if (!Character.isLetterOrDigit(c) && c != '_' &&
			    c != '-' && c != '.')
				return false;
		}

		return true;
	}

	static boolean validKey(String key) {
		if (key.isEmpty() || key.length() > 255)
			return false;

		for (int i = 0; i < key.length(); i++) {
			char c = key.charAt(i);

			if (Character.isWhitespace(c) || c < 0x20)
				return false;
		}

		return true;
	}

	private App build(long id, String name, String prompt,
			  List<Service> services) {
		String cleanName = name.strip();
		String cleanPrompt = prompt == null ? "" : prompt;

		if (cleanName.isEmpty() || cleanName.length() > 80)
			throw new IllegalArgumentException(
				"project name must be 1-80 characters");

		if (cleanPrompt.length() > 64 * 1024)
			throw new IllegalArgumentException("prompt is too long");

		List<Service> clean = new ArrayList<>();
		Set<String> seen = new HashSet<>();

		for (Service s : services) {
			String service = s.name().strip();
			String servicePrompt = s.prompt() == null ? "" : s.prompt();

			if (!validService(service))
				throw new IllegalArgumentException(
					"bad service name: " + s.name());

			if (servicePrompt.length() > 64 * 1024)
				throw new IllegalArgumentException(
					"service prompt is too long");

			if (!seen.add(service))
				throw new IllegalArgumentException(
					"duplicate service: " + service);

			Service one = new Service(service, servicePrompt,
						  cleanKeys(s.keys()));

			clean.add(one);
		}

		return new App(id, cleanName, cleanPrompt, List.copyOf(clean));
	}

	private List<String> cleanKeys(List<String> keys) {
		List<String> clean = new ArrayList<>();
		Set<String> seen = new HashSet<>();

		for (String raw : keys) {
			String key = raw.strip();

			if (!validKey(key))
				throw new IllegalArgumentException("bad node key: " +
								   raw);

			if (seen.add(key))
				clean.add(key);
		}

		return List.copyOf(clean);
	}

	private void load() throws IOException {
		if (!Files.exists(path))
			return;

		Object root = Json.parse(Files.readString(path,
							  StandardCharsets.UTF_8));
		Map<String, Object> obj = Json.object(root);
		long next = Json.number(obj.get("next"), 1);
		Object list = obj.get("apps");

		if (list == null)
			return;

		for (Object item : Json.array(list)) {
			Map<String, Object> raw = Json.object(item);
			long id = Json.number(raw.get("id"), 0);

			if (id <= 0)
				continue;

			List<Service> services = new ArrayList<>();
			Object servicesRaw = raw.get("services");

			if (servicesRaw != null)
				for (Object s : Json.array(servicesRaw)) {
					Map<String, Object> one = Json.object(s);
					List<String> keys = new ArrayList<>();
					Object keysRaw = one.get("keys");

					if (keysRaw != null)
						for (Object k : Json.array(keysRaw))
							keys.add(Json.string(k, ""));

					services.add(new Service(
						Json.string(one.get("name"), ""),
						Json.string(one.get("prompt"), ""),
						List.copyOf(keys)));
				}

			map.put(id, new App(id, Json.string(raw.get("name"), ""),
					    Json.string(raw.get("prompt"), ""),
					    List.copyOf(services)));
			this.next = Math.max(this.next, id + 1);
		}

		this.next = Math.max(this.next, next);
	}

	private void save() throws IOException {
		List<Object> apps = new ArrayList<>();

		for (App app : map.values()) {
			Map<String, Object> one = new LinkedHashMap<>();
			List<Object> services = new ArrayList<>();

			one.put("id", app.id());
			one.put("name", app.name());
			one.put("prompt", app.prompt());

			for (Service s : app.services()) {
				Map<String, Object> service = new LinkedHashMap<>();

				service.put("name", s.name());
				service.put("prompt", s.prompt());
				service.put("keys", new ArrayList<Object>(s.keys()));
				services.add(service);
			}

			one.put("services", services);
			apps.add(one);
		}

		Map<String, Object> root = new LinkedHashMap<>();

		root.put("next", next);
		root.put("apps", apps);

		Store.write(path, Json.stringify(root) + "\n");
	}
}
