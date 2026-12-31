package dev.vulkara.ptyctl;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.TreeSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/*
 * 管理面：浏览器控制台和 agent API。
 *
 * 控制台是单页应用（index.html / admin.css / admin.js），风格沿用官网：
 * 深色幕布、红色强调和等宽标签。接口分两类：
 *
 *   /projects/list  /prompts  /exec  给 agent 用的公共接口，Bearer 令牌
 *   /api/...                    给控制台用的管理接口，会话 Cookie
 *
 * 两类接口共用一套账号和授权；命令最终仍由 pty 按自己的策略放行，
 * ptyctl 不替节点做决定。
 */
final class Admin {
	private static final String COOKIE = "ptyctl";
	private static final long SESSION_SECONDS = 12 * 60 * 60;
	private static final int MAX_BODY = 1 << 20;
	private static final int MAX_OUTPUT = 1 << 20;
	private static final long DEFAULT_TIMEOUT_MS = 300_000;
	private static final long MAX_TIMEOUT_MS = 3_600_000;
	private static final int LOGIN_FAILURE_LIMIT = 10;
	private static final long LOGIN_WINDOW_MS = 5 * 60_000L;
	private static final int LOGIN_CONCURRENCY = 4;

	private record Attempt(int count, long since) {
	}

	private static final class HttpError extends RuntimeException {
		final int status;

		HttpError(int status, String message) {
			super(message);
			this.status = status;
		}
	}

	/* 收集一路输出，超过上限就不再追加，但仍然把流读完。 */
	private static final class Capture implements Node.Sink {
		private final ByteArrayOutputStream buf = new ByteArrayOutputStream();
		private final int limit;
		private boolean truncated;

		Capture(int limit) {
			this.limit = limit;
		}

		@Override
		public void write(byte[] data) {
			int room = limit - buf.size();

			if (room <= 0) {
				truncated = true;
				return;
			}

			if (data.length > room) {
				buf.write(data, 0, room);
				truncated = true;
				return;
			}

			buf.write(data, 0, data.length);
		}

		String text() {
			return new String(buf.toByteArray(), StandardCharsets.UTF_8);
		}
	}

	private final HttpServer http;
	private final Server server;
	private final Apps apps;
	private final Users users;
	private final Tokens tokens;
	private final Auth auth;
	private final byte[] page;
	private final byte[] css;
	private final byte[] js;
	private final Semaphore loginSlots = new Semaphore(LOGIN_CONCURRENCY);
	private final ConcurrentHashMap<String, Attempt> loginFailures =
		new ConcurrentHashMap<>();

	Admin(InetSocketAddress bind, Server server, Apps apps, Users users,
	      Tokens tokens, Auth auth) throws IOException {
		this.server = server;
		this.apps = apps;
		this.users = users;
		this.tokens = tokens;
		this.auth = auth;
		page = resource("index.html");
		css = resource("admin.css");
		js = resource("admin.js");
		http = HttpServer.create(bind, 64);
		http.createContext("/", this::dispatch);
		http.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
	}

	InetSocketAddress address() {
		return http.getAddress();
	}

	void start() {
		http.start();
	}

	/* ------------------------------------------------------------ 路由 */

	private void dispatch(HttpExchange ex) {
		try {
			route(ex);
		} catch (HttpError e) {
			sendJson(ex, e.status, error(e.getMessage()));
		} catch (Json.ParseError e) {
			sendJson(ex, 400, error("bad json: " + e.getMessage()));
		} catch (IllegalArgumentException e) {
			sendJson(ex, 400, error(String.valueOf(e.getMessage())));
		} catch (IOException e) {
			// 对端断开
		} catch (RuntimeException e) {
			sendJson(ex, 500, error(String.valueOf(e.getMessage())));
		} finally {
			ex.close();
		}
	}

	private void route(HttpExchange ex) throws IOException {
		String path = ex.getRequestURI().getPath();
		String method = ex.getRequestMethod();

		if (method.equals("GET") && (path.equals("/") ||
					     path.equals("/index.html"))) {
			send(ex, "text/html; charset=utf-8", page);
			return;
		}

		if (method.equals("GET") && path.equals("/admin.css")) {
			send(ex, "text/css; charset=utf-8", css);
			return;
		}

		if (method.equals("GET") && path.equals("/admin.js")) {
			send(ex, "text/javascript; charset=utf-8", js);
			return;
		}

		if (path.equals("/api/login") && method.equals("POST")) {
			login(ex);
			return;
		}

		if (path.equals("/api/logout") && method.equals("POST")) {
			logout(ex);
			return;
		}

		if (path.equals("/api/me") && method.equals("GET")) {
			sendJson(ex, 200, me(requirePrincipal(ex)));
			return;
		}

		if (path.equals("/projects/list") && method.equals("GET")) {
			appList(ex);
			return;
		}

		if (path.equals("/prompts") && method.equals("GET")) {
			prompts(ex);
			return;
		}

		if (path.equals("/exec") && method.equals("POST")) {
			exec(ex);
			return;
		}

		if (path.equals("/api/projects")) {
			appsIndex(ex, method);
			return;
		}

		if (path.startsWith("/api/projects/")) {
			appOne(ex, method, path.substring("/api/projects/".length()));
			return;
		}

		if (path.equals("/api/nodes") && method.equals("GET")) {
			nodes(ex);
			return;
		}

		if (path.equals("/api/users")) {
			usersIndex(ex, method);
			return;
		}

		if (path.startsWith("/api/users/")) {
			userOne(ex, method, decode(
				path.substring("/api/users/".length())));
			return;
		}

		if (path.equals("/api/tokens")) {
			tokensIndex(ex, method);
			return;
		}

		if (path.startsWith("/api/tokens/")) {
			tokenOne(ex, method,
				 path.substring("/api/tokens/".length()));
			return;
		}

		throw new HttpError(404, "not found");
	}

	/* ------------------------------------------------------------ 登录 */

	private void login(HttpExchange ex) throws IOException {
		Map<String, Object> body = readJson(ex);
		String user = Json.string(body.get("user"), "");
		String password = Json.string(body.get("password"), "");

		if (user.length() > 128 || password.length() > Users.MAX_PASSWORD)
			throw new HttpError(401, "wrong user or password");

		long now = System.currentTimeMillis();
		String host = clientHost(ex);
		String keyHost = "host:" + host;
		String keyUser = "user:" + user;

		if (throttled(keyHost, now) || throttled(keyUser, now))
			throw new HttpError(429, "too many failed logins");

		boolean slot;

		try {
			slot = loginSlots.tryAcquire(250,
						     TimeUnit.MILLISECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new HttpError(503, "login busy");
		}

		if (!slot)
			throw new HttpError(429, "too many login attempts");

		Auth.Principal who;

		try {
			who = auth.login(user, password);
		} finally {
			loginSlots.release();
		}

		if (who == null) {
			recordFailure(keyHost, now);
			recordFailure(keyUser, now);
			throw new HttpError(401, "wrong user or password");
		}

		loginFailures.remove(keyHost);
		loginFailures.remove(keyUser);

		String sid = auth.start(who.name());

		ex.getResponseHeaders().add("Set-Cookie", COOKIE + "=" + sid +
					    "; Path=/; HttpOnly; SameSite=Strict; "
					    + "Max-Age=" + SESSION_SECONDS);
		sendJson(ex, 200, me(who));
	}

	private static String clientHost(HttpExchange ex) {
		if (ex.getRemoteAddress() == null)
			return "unknown";

		if (ex.getRemoteAddress().getAddress() != null)
			return ex.getRemoteAddress().getAddress()
				.getHostAddress();

		return ex.getRemoteAddress().getHostString();
	}

	private boolean throttled(String key, long now) {
		Attempt attempt = loginFailures.get(key);

		return attempt != null &&
		       now - attempt.since() < LOGIN_WINDOW_MS &&
		       attempt.count() >= LOGIN_FAILURE_LIMIT;
	}

	private void recordFailure(String key, long now) {
		loginFailures.compute(key, (k, old) -> {
			if (old == null || now - old.since() >= LOGIN_WINDOW_MS)
				return new Attempt(1, now);

			return new Attempt(old.count() + 1, old.since());
		});

		if (loginFailures.size() > 4096) {
			long cutoff = now - LOGIN_WINDOW_MS;

			loginFailures.entrySet().removeIf(
				e -> e.getValue().since() < cutoff);
		}
	}

	private void logout(HttpExchange ex) throws IOException {
		String sid = cookie(ex);

		if (sid != null)
			auth.close(sid);

		ex.getResponseHeaders().add("Set-Cookie",
					    COOKIE + "=; Path=/; HttpOnly; "
					    + "SameSite=Strict; Max-Age=0");
		sendJson(ex, 200, Map.of("ok", true));
	}

	private static Map<String, Object> me(Auth.Principal who) {
		Map<String, Object> out = new LinkedHashMap<>();

		out.put("user", who.name());
		out.put("admin", who.admin());

		return out;
	}

	/* ------------------------------------------------------- agent 接口 */

	private void appList(HttpExchange ex) throws IOException {
		Auth.Principal who = requirePrincipal(ex);
		List<Object> list = new ArrayList<>();

		for (Apps.App app : apps.all()) {
			if (!who.mayUse(app.id()))
				continue;

			Map<String, Object> one = new LinkedHashMap<>();

			one.put("id", app.id());
			one.put("name", app.name());
			list.add(one);
		}

		sendJson(ex, 200, Map.of("projects", list));
	}

	private void prompts(HttpExchange ex) throws IOException {
		Auth.Principal who = requirePrincipal(ex);
		Apps.App app = visible(who, queryId(ex));

		send(ex, "text/markdown; charset=utf-8",
		     promptsMarkdown(app).getBytes(StandardCharsets.UTF_8));
	}

	/*
	 * 给 agent 读的项目说明。项目和服务各自的 prompt 由用户按 Markdown
	 * 撰写，原样嵌进对应小节；节点键跟在服务小节下面。
	 */
	private static String promptsMarkdown(Apps.App app) {
		StringBuilder out = new StringBuilder();

		out.append("# ").append(app.name()).append("\n\n")
		   .append("项目 #").append(app.id())
		   .append("，").append(app.services().size()).append(" 个服务，")
		   .append(app.allKeys().size()).append(" 个节点\n");

		if (!app.prompt().isBlank())
			out.append("\n").append(app.prompt().strip()).append("\n");

		for (Apps.Service service : app.services()) {
			out.append("\n## ").append(service.name()).append("\n");

			if (!service.prompt().isBlank())
				out.append("\n").append(service.prompt().strip())
				   .append("\n");

			out.append("\n节点：");

			if (service.keys().isEmpty()) {
				out.append("无\n");
				continue;
			}

			out.append("\n");

			for (String key : service.keys())
				out.append("- `").append(key).append("`\n");
		}

		return out.toString();
	}

	private void exec(HttpExchange ex) throws IOException {
		Auth.Principal who = requirePrincipal(ex);
		Map<String, Object> body = readJson(ex);
		Apps.App app = visible(who, Json.number(body.get("project"), 0));
		String command = Json.string(body.get("command"), "").strip();

		if (command.isEmpty())
			throw new HttpError(400, "command is required");

		if (command.length() > 64 * 1024)
			throw new HttpError(413, "command is too long");

		long timeout = Math.min(MAX_TIMEOUT_MS,
					Math.max(1_000,
						 Json.number(body.get("timeout"),
							     DEFAULT_TIMEOUT_MS /
							     1000) * 1000));
		List<String> keys = targets(app, body);
		Object[] results = new Object[keys.size()];

		try (ExecutorService pool =
			     Executors.newVirtualThreadPerTaskExecutor()) {
			List<Future<?>> futures = new ArrayList<>();

			for (int i = 0; i < keys.size(); i++) {
				int slot = i;
				String key = keys.get(i);

				futures.add(pool.submit(() -> {
					results[slot] = runOne(who, key, command,
							       timeout);
				}));
			}

			for (Future<?> future : futures)
				try {
					future.get();
				} catch (Exception ignored) {
					// 单台失败不影响其余节点
				}
		}

		List<Object> out = new ArrayList<>();

		Collections.addAll(out, results);

		Map<String, Object> response = new LinkedHashMap<>();

		response.put("project", app.id());
		response.put("results", out);
		sendJson(ex, 200, response);
	}

	private static List<String> targets(Apps.App app, Map<String, Object> body) {
		Object raw = body.get("keys");

		if (raw != null) {
			List<String> keys = new ArrayList<>();

			for (Object item : Json.array(raw)) {
				String key = Json.string(item, "");

				if (!app.allKeys().contains(key))
					throw new HttpError(400,
							    "key not in app: " +
							    key);

				if (!keys.contains(key))
					keys.add(key);
			}

			if (keys.isEmpty())
				throw new HttpError(400, "keys is empty");

			return keys;
		}

		Object service = body.get("service");

		if (service instanceof String name) {
			List<String> keys = app.keysOf(name);

			if (keys == null)
				throw new HttpError(404, "no such service: " + name);

			if (keys.isEmpty())
				throw new HttpError(400,
						    "service has no nodes: " + name);

			return keys;
		}

		List<String> keys = new ArrayList<>(app.allKeys());

		if (keys.isEmpty())
			throw new HttpError(400, "project has no nodes");

		return keys;
	}

	private Object runOne(Auth.Principal who, String key, String command,
			      long timeout) {
		Capture capture = new Capture(MAX_OUTPUT);
		Server.Result result = server.run(who, key, command, capture,
						  timeout);
		Map<String, Object> one = new LinkedHashMap<>();

		one.put("key", key);
		one.put("code", result.code());
		one.put("output", capture.text());
		one.put("truncated", capture.truncated);
		one.put("error", result.error());

		return one;
	}

	/* ------------------------------------------------------------ 项目 */

	private void appsIndex(HttpExchange ex, String method) throws IOException {
		if (method.equals("GET")) {
			Auth.Principal who = requirePrincipal(ex);
			List<Object> list = new ArrayList<>();

			for (Apps.App app : apps.all())
				if (who.mayUse(app.id()))
					list.add(appJson(app));

			sendJson(ex, 200, Map.of("projects", list));
			return;
		}

		requireAdmin(ex);

		if (!method.equals("POST"))
			throw new HttpError(405, "method not allowed");

		Map<String, Object> body = readJson(ex);
		Apps.App app = apps.create(Json.string(body.get("name"), ""),
					   Json.string(body.get("prompt"), ""),
					   services(body.get("services")));

		sendJson(ex, 200, appJson(app));
	}

	private void appOne(HttpExchange ex, String method, String raw)
		throws IOException {
		Auth.Principal who = requirePrincipal(ex);
		long id;

		try {
			id = Long.parseLong(raw);
		} catch (NumberFormatException e) {
			throw new HttpError(404, "no such project");
		}

		if (!who.mayUse(id))
			throw new HttpError(403, "not authorized for this project");

		switch (method) {
		case "GET" -> {
			Apps.App app = apps.get(id);

			if (app == null)
				throw new HttpError(404, "no such project");

			sendJson(ex, 200, appJson(app));
		}
		case "PATCH" -> {
			if (!who.admin())
				throw new HttpError(403, "admin only");

			Map<String, Object> body = readJson(ex);
			Apps.App current = apps.get(id);

			if (current == null)
				throw new HttpError(404, "no such project");

			Object services = body.get("services");
			Apps.App app = apps.update(id,
				body.containsKey("name") ?
				Json.string(body.get("name"), "") :
				current.name(),
				body.containsKey("prompt") ?
				Json.string(body.get("prompt"), "") :
				current.prompt(),
				services != null ? services(services) :
				current.services());

			sendJson(ex, 200, appJson(app));
		}
		case "DELETE" -> {
			if (!who.admin())
				throw new HttpError(403, "admin only");

			apps.remove(id);
			users.revokeApp(id);
			sendJson(ex, 200, Map.of("ok", true));
		}
		default -> throw new HttpError(405, "method not allowed");
		}
	}

	private static Map<String, Object> appJson(Apps.App app) {
		List<Object> services = new ArrayList<>();

		for (Apps.Service s : app.services()) {
			Map<String, Object> one = new LinkedHashMap<>();

			one.put("name", s.name());
			one.put("prompt", s.prompt());
			one.put("keys", new ArrayList<Object>(s.keys()));
			services.add(one);
		}

		Map<String, Object> out = new LinkedHashMap<>();

		out.put("id", app.id());
		out.put("name", app.name());
		out.put("prompt", app.prompt());
		out.put("services", services);

		return out;
	}

	private static List<Apps.Service> services(Object raw) {
		if (raw == null)
			return List.of();

		List<Apps.Service> out = new ArrayList<>();

		for (Object item : Json.array(raw)) {
			Map<String, Object> one = Json.object(item);
			List<String> keys = new ArrayList<>();
			Object rawKeys = one.get("keys");

			if (rawKeys != null)
				for (Object key : Json.array(rawKeys))
					keys.add(Json.string(key, ""));

			out.add(new Apps.Service(
				Json.string(one.get("name"), ""),
				Json.string(one.get("prompt"), ""),
				List.copyOf(keys)));
		}

		return out;
	}

	private Apps.App visible(Auth.Principal who, long id) {
		Apps.App app = apps.get(id);

		if (app == null)
			throw new HttpError(404, "no such project");

		if (!who.mayUse(id))
			throw new HttpError(403, "not authorized for this project");

		return app;
	}

	/* ------------------------------------------------------------ 节点 */

	private void nodes(HttpExchange ex) throws IOException {
		requireAdmin(ex);

		Map<String, List<String>> byKey = new LinkedHashMap<>();

		for (Map.Entry<String, String> e : server.aliasSnapshot()
						    .entrySet())
			byKey.computeIfAbsent(e.getValue(), k -> new ArrayList<>())
				.add(e.getKey());

		List<Object> list = new ArrayList<>();

		for (Node node : server.nodes()) {
			Map<String, Object> one = new LinkedHashMap<>();

			one.put("key", node.key);
			one.put("hostname", node.hostname);
			one.put("ip", node.ip);
			// PMT [261231]: 在线主机带上状态字段，控制台统一渲染在线/离线状态
			one.put("status", "online");
			one.put("latency_ms", node.latencyMs());
			one.put("aliases", byKey.getOrDefault(node.key,
							      List.of()));
			one.put("projects", apps.claimedBy(node.key));
			list.add(one);
		}

		// PMT [261231]: 离线主机合并历史注册记录与别名目标，带上最后在线时间
		Map<String, HostStore.Host> history = server.hostHistory();
		Set<String> offlineKeys = new TreeSet<>();

		for (HostStore.Host host : history.values())
			if (server.node(host.key()) == null)
				offlineKeys.add(host.key());

		for (String key : byKey.keySet())
			if (server.node(key) == null)
				offlineKeys.add(key);

		List<Object> offline = new ArrayList<>();

		for (String key : offlineKeys) {
			HostStore.Host host = history.get(key);
			Map<String, Object> one = new LinkedHashMap<>();

			one.put("key", key);
			one.put("hostname", hostPart(key));
			one.put("ip", ipPart(key));
			one.put("status", "offline");
			one.put("last_seen",
				host == null ? null : host.lastSeen());
			one.put("aliases", byKey.getOrDefault(key, List.of()));
			one.put("projects", apps.claimedBy(key));
			offline.add(one);
		}

		Map<String, Object> out = new LinkedHashMap<>();

		out.put("nodes", list);
		out.put("offline", offline);
		sendJson(ex, 200, out);
	}

	// PMT [261231]: 节点键是 hostname@ip，拆出主机名与 IP
	private static String hostPart(String key) {
		int at = key.lastIndexOf('@');

		return at < 0 ? key : key.substring(0, at);
	}

	private static String ipPart(String key) {
		int at = key.lastIndexOf('@');

		return at < 0 ? "" : key.substring(at + 1);
	}

	/* ------------------------------------------------------------ 账号 */

	private void usersIndex(HttpExchange ex, String method) throws IOException {
		requireAdmin(ex);

		if (method.equals("GET")) {
			List<Object> list = new ArrayList<>();

			for (Users.Account a : users.all())
				list.add(userJson(a));

			sendJson(ex, 200, Map.of("users", list));
			return;
		}

		if (!method.equals("POST"))
			throw new HttpError(405, "method not allowed");

		Map<String, Object> body = readJson(ex);

		sendJson(ex, 200, userJson(users.create(
			Json.string(body.get("name"), ""),
			Json.string(body.get("password"), ""),
			Json.string(body.get("role"), Users.USER),
			appIds(body.get("projects")))));
	}

	private void userOne(HttpExchange ex, String method, String name)
		throws IOException {
		Auth.Principal who = requireAdmin(ex);

		if (method.equals("PATCH")) {
			Map<String, Object> body = readJson(ex);

			if (users.get(name) == null)
				throw new HttpError(404, "no such user");

			String password = body.get("password") instanceof String p ?
				p : null;
			String role = body.get("role") instanceof String r ?
				r : null;
			Set<Long> projects = body.containsKey("projects") ?
				appIds(body.get("projects")) : null;
			Users.Account a = users.update(name, password, role,
						       projects);

			sendJson(ex, 200, userJson(a));
			return;
		}

		if (!method.equals("DELETE"))
			throw new HttpError(405, "method not allowed");

		if (who.name().equals(name))
			throw new HttpError(400, "cannot delete yourself");

		users.remove(name);
		tokens.removeUser(name);
		auth.forget(name);
		sendJson(ex, 200, Map.of("ok", true));
	}

	private static Map<String, Object> userJson(Users.Account a) {
		Map<String, Object> out = new LinkedHashMap<>();

		out.put("name", a.name());
		out.put("role", a.role());
		out.put("projects", new ArrayList<Object>(a.apps()));

		return out;
	}

	private static Set<Long> appIds(Object raw) {
		if (raw == null)
			return Set.of();

		Set<Long> ids = new TreeSet<>();

		for (Object item : Json.array(raw))
			if (item instanceof Number n)
				ids.add(n.longValue());

		return ids;
	}

	/* ------------------------------------------------------------ 令牌 */

	private void tokensIndex(HttpExchange ex, String method)
		throws IOException {
		Auth.Principal who = requirePrincipal(ex);

		if (method.equals("GET")) {
			List<Object> list = new ArrayList<>();

			for (Tokens.Token t : tokens.all())
				if (who.admin() || t.user().equals(who.name()))
					list.add(tokenJson(t));

			sendJson(ex, 200, Map.of("tokens", list));
			return;
		}

		if (!method.equals("POST"))
			throw new HttpError(405, "method not allowed");

		Map<String, Object> body = readJson(ex);
		String user = who.admin() ?
			Json.string(body.get("user"), who.name()) : who.name();

		if (users.get(user) == null)
			throw new HttpError(400, "no such user: " + user);

		String label = Json.string(body.get("label"), "token").strip();

		if (!Tokens.validLabel(label))
			throw new HttpError(400,
					    "label must be 1-64 printable characters");

		String value = tokens.create(label, user);
		Map<String, Object> out = new LinkedHashMap<>();

		out.put("label", label);
		out.put("user", user);
		out.put("token", value);

		sendJson(ex, 200, out);
	}

	private void tokenOne(HttpExchange ex, String method, String id)
		throws IOException {
		Auth.Principal who = requirePrincipal(ex);

		if (!method.equals("DELETE"))
			throw new HttpError(405, "method not allowed");

		if (!who.admin()) {
			boolean mine = tokens.all().stream()
				.anyMatch(t -> t.id().equals(id) &&
					  t.user().equals(who.name()));

			if (!mine)
				throw new HttpError(403, "not your token");
		}

		if (!tokens.remove(id))
			throw new HttpError(404, "no such token");

		sendJson(ex, 200, Map.of("ok", true));
	}

	private static Map<String, Object> tokenJson(Tokens.Token t) {
		Map<String, Object> out = new LinkedHashMap<>();

		out.put("id", t.id());
		out.put("label", t.label());
		out.put("user", t.user());
		out.put("created", t.created());

		return out;
	}

	/* ------------------------------------------------------------ 杂项 */

	private Auth.Principal requirePrincipal(HttpExchange ex) {
		String header = ex.getRequestHeaders().getFirst("Authorization");

		if (header != null && header.startsWith("Bearer ")) {
			Auth.Principal who = auth.token(
				header.substring(7).strip());

			if (who == null)
				throw new HttpError(401, "invalid token");

			return who;
		}

		String sid = cookie(ex);
		Auth.Principal who = sid == null ? null : auth.session(sid);

		if (who == null)
			throw new HttpError(401, "login required");

		return who;
	}

	private Auth.Principal requireAdmin(HttpExchange ex) {
		Auth.Principal who = requirePrincipal(ex);

		if (!who.admin())
			throw new HttpError(403, "admin only");

		return who;
	}

	private static String cookie(HttpExchange ex) {
		List<String> headers = ex.getRequestHeaders().get("Cookie");

		if (headers == null)
			return null;

		for (String header : headers)
			for (String part : header.split(";")) {
				String item = part.strip();

				if (item.startsWith(COOKIE + "="))
					return item.substring(COOKIE.length() + 1);
			}

		return null;
	}

	private static long queryId(HttpExchange ex) {
		String query = ex.getRequestURI().getRawQuery();

		if (query == null)
			throw new HttpError(400, "id is required");

		for (String part : query.split("&")) {
			int eq = part.indexOf('=');

			if (eq > 0 && part.substring(0, eq).equals("id"))
				try {
					return Long.parseLong(decode(
						part.substring(eq + 1)));
				} catch (NumberFormatException e) {
					break;
				}
		}

		throw new HttpError(400, "bad id");
	}

	private static String decode(String value) {
		return URLDecoder.decode(value, StandardCharsets.UTF_8);
	}

	private static Map<String, Object> error(String message) {
		Map<String, Object> out = new LinkedHashMap<>();

		out.put("error", message == null ? "error" : message);

		return out;
	}

	private static Map<String, Object> readJson(HttpExchange ex)
		throws IOException {
		String type = ex.getRequestHeaders().getFirst("Content-Type");

		if (type == null || !type.startsWith("application/json"))
			throw new HttpError(415, "expected application/json");

		byte[] data = ex.getRequestBody().readNBytes(MAX_BODY + 1);

		if (data.length > MAX_BODY)
			throw new HttpError(413, "body is too large");

		return Json.object(Json.parse(new String(data,
							 StandardCharsets.UTF_8)));
	}

	private static void sendJson(HttpExchange ex, int status, Object body) {
		try {
			byte[] data = Json.stringify(body)
				.getBytes(StandardCharsets.UTF_8);

			ex.getResponseHeaders().set("Content-Type",
						    "application/json; charset=utf-8");
			ex.getResponseHeaders().set("Cache-Control", "no-store");
			ex.sendResponseHeaders(status, data.length);
			ex.getResponseBody().write(data);
		} catch (IOException ignored) {
			// 对端断开
		}
	}

	private static void send(HttpExchange ex, String type, byte[] data)
		throws IOException {
		ex.getResponseHeaders().set("Content-Type", type);
		ex.getResponseHeaders().set("Cache-Control", "no-cache");
		ex.sendResponseHeaders(200, data.length);
		ex.getResponseBody().write(data);
	}

	private static byte[] resource(String name) throws IOException {
		try (InputStream in = Admin.class.getResourceAsStream(
			     "/ui/" + name)) {
			if (in == null)
				throw new IOException("missing resource: " + name);

			return in.readAllBytes();
		}
	}
}
