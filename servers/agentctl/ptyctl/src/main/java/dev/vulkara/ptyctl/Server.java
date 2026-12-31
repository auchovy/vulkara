package dev.vulkara.ptyctl;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/*
 * 注册中心。
 *
 * 一条连接上来先看首行：HELLO 是 pty 注册，其余必须先是 AUTH <token>，
 * 然后才是请求。节点和客户端共用一个端口，靠首行区分。
 *
 * 执行权限只有两档：管理员哪台都能跑；普通账号只能跑自己获授权项目里
 * 引用了的节点。没被任何项目引用的节点，普通账号碰不到。
 */
final class Server {
	private static final int READ_TIMEOUT_MS = 90_000;
	/* 客户端执行命令期间每 10 秒发一次 PING；35 秒没动静就当作失联。 */
	private static final int EXEC_IDLE_MS = 35_000;
	/* 节点每 5 秒 ping 一次：既保活，也测 ptyctl 到节点的延迟。 */
	private static final long NODE_PING_SECONDS = 5;

	private final ConcurrentHashMap<String, Node> nodes = new ConcurrentHashMap<>();
	private final AliasStore aliases;
	// PMT [261231]: 记录历史注册主机，离线后仍可查询
	private final HostStore hosts;
	private final Apps apps;
	private final Auth auth;
	private final String nodeToken;
	private final ServerSocket listener;
	private final ScheduledExecutorService heartbeat =
		Executors.newSingleThreadScheduledExecutor(r -> {
			Thread t = new Thread(r, "ptyctl-heartbeat");

			t.setDaemon(true);

			return t;
		});

	Server(InetSocketAddress bind, Path aliasFile, Path hostFile,
	       String nodeToken, Auth auth, Apps apps) throws IOException {
		this.aliases = new AliasStore(aliasFile);
		// PMT [261231]: 注册历史持久化到 hosts.conf
		this.hosts = new HostStore(hostFile);
		this.nodeToken = nodeToken;
		this.auth = auth;
		this.apps = apps;
		listener = new ServerSocket();
		listener.setReuseAddress(true);
		listener.bind(bind);
	}

	InetSocketAddress address() {
		return (InetSocketAddress) listener.getLocalSocketAddress();
	}

	Map<String, String> aliasSnapshot() {
		return aliases.snapshot();
	}

	List<Node> nodes() {
		return new ArrayList<>(nodes.values());
	}

	Node node(String key) {
		return nodes.get(key);
	}

	// PMT [261231]: 管理面读取历史主机（含当前离线的主机）
	Map<String, HostStore.Host> hostHistory() {
		return hosts.snapshot();
	}

	void run() throws IOException {
		heartbeat.scheduleAtFixedRate(this::pingAll, NODE_PING_SECONDS,
					      NODE_PING_SECONDS,
					      TimeUnit.SECONDS);

		System.err.println("ptyctl nodes:   " + address());
		System.err.println("ptyctl aliases: " +
				   aliases.path().toAbsolutePath());
		System.err.println(nodeToken == null ?
			"node token:     none (anyone who can reach this port may register)" :
			"node token:     required");

		for (;;) {
			Socket socket = listener.accept();

			Thread.ofVirtual().start(() -> handle(socket));
		}
	}

	void remove(Node node) {
		nodes.remove(node.key, node);
		// PMT [261231]: 断开时刷新最后在线时间，历史记录保留
		try {
			hosts.seen(node.key);
		} catch (IOException e) {
			System.err.println("ptyctl: cannot record host " +
					   node.key + ": " + e.getMessage());
		}
	}

	/* --------------------------------------------------------- 连接入口 */

	private void handle(Socket socket) {
		boolean owned = false;

		try {
			socket.setSoTimeout(30_000);

			Wire.LineReader in = Wire.reader(
				new BufferedInputStream(socket.getInputStream()));
			OutputStream out = new BufferedOutputStream(
				socket.getOutputStream());
			String line = in.readLine(Wire.HELLO_LINE_MAX);

			if (line == null)
				return;

			line = line.strip();

			if (line.isEmpty()) {
				Wire.writeLine(out, "ERR " + Wire.b64(
					"empty request"));
				return;
			}

			String[] parts = line.split(" ", 5);

			if (parts[0].equals("HELLO")) {
				owned = register(socket, in, out, parts);
				return;
			}

			Auth.Principal who = identify(out, parts);

			if (who == null) {
				drain(in, socket);
				return;
			}

			String[] request = parts;

			if (parts[0].equals("AUTH")) {
				String next = in.readLine();

				if (next == null)
					return;

				next = next.strip();

				if (next.isEmpty()) {
					Wire.writeLine(out, "ERR " + Wire.b64(
						"empty request"));
					return;
				}

				request = next.split(" ", 5);
			}

			socket.setSoTimeout(READ_TIMEOUT_MS);

			switch (request[0]) {
			case "LIST" -> list(who, out, false);
			case "LISTV" -> list(who, out, true);
			case "ALIAS" -> {
				if (!who.admin())
					Wire.writeLine(out, "ERR " + Wire.b64(
						"admin only"));
				else
					setAlias(out, request);
			}
			case "UNALIAS" -> {
				if (!who.admin())
					Wire.writeLine(out, "ERR " + Wire.b64(
						"admin only"));
				else
					removeAlias(out, request);
			}
			case "EXEC" -> {
				socket.setSoTimeout(EXEC_IDLE_MS);
				execute(who, in, out, request);
			}
			default -> Wire.writeLine(out, "ERR " + Wire.b64(
				"unknown request: " + request[0]));
			}
		} catch (IOException | IllegalArgumentException ignored) {
			// 对端断开或协议数据坏掉，连接到此为止
		} finally {
			if (!owned) {
				try {
					socket.close();
				} catch (IOException ignored) {
					// 已经关了
				}
			}
		}
	}

	/*
	 * 客户端把 AUTH 和请求一起写出来。直接关掉带未读数据的连接会发
	 * RST，客户端就看不到 ERR，只报 Broken pipe。
	 */
	private static void drain(Wire.LineReader in, Socket socket) {
		try {
			socket.setSoTimeout(1000);
			in.readLine();
		} catch (IOException ignored) {
			// 没有更多数据
		}
	}

	/* 首行必须是 AUTH <token>；返回 null 表示已经回过错误。 */
	private Auth.Principal identify(OutputStream out, String[] parts)
		throws IOException {
		if (!parts[0].equals("AUTH")) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"AUTH <token> required"));
			return null;
		}

		if (parts.length < 2) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"AUTH needs a token"));
			return null;
		}

		Auth.Principal who = auth.token(parts[1]);

		if (who == null) {
			Wire.writeLine(out, "ERR " + Wire.b64("invalid token"));
			return null;
		}

		return who;
	}

	private boolean register(Socket socket, Wire.LineReader in,
				 OutputStream out, String[] parts)
		throws IOException {
		if (parts.length < 4) {
			Wire.writeLine(out, "ERR " + Wire.b64("bad hello"));
			return false;
		}

		String token = parts.length > 4 ? Wire.unb64String(parts[4]) : null;

		if (!hello(socket, out, parts[1], token))
			return false;

		socket.setSoTimeout(READ_TIMEOUT_MS);

		Node node = new Node(this, socket, in, out,
				     Wire.unb64String(parts[2]),
				     Wire.unb64String(parts[3]));

		if (nodes.putIfAbsent(node.key, node) != null) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"node already connected: " + node.key));
			return false;
		}

		// PMT [261231]: 注册成功即记入历史主机，写盘失败不影响节点上线
		try {
			hosts.seen(node.key);
		} catch (IOException e) {
			System.err.println("ptyctl: cannot record host " +
					   node.key + ": " + e.getMessage());
		}

		node.start();

		try {
			Wire.writeLine(out, "OK " + Wire.b64(node.key));
			node.ping();
		} catch (IOException e) {
			node.abort();
			throw e;
		}

		return true;
	}

	private boolean hello(Socket socket, OutputStream out, String version,
			      String token) throws IOException {
		if (!version.equals("1") && !version.equals("2")) {
			Wire.writeLine(out, "ERR " + Wire.b64("bad hello"));
			return false;
		}

		if (nodeToken == null)
			return true;

		if (!version.equals("2") || token == null ||
		    !MessageDigest.isEqual(nodeToken.getBytes(
						    StandardCharsets.UTF_8),
					   token.getBytes(
						    StandardCharsets.UTF_8))) {
			Wire.writeLine(out, "ERR " + Wire.b64("bad node token"));
			return false;
		}

		return true;
	}

	/* ------------------------------------------------------------ 节点列表 */

	private void list(Auth.Principal who, OutputStream out, boolean verbose)
		throws IOException {
		Map<String, List<String>> byNode = new HashMap<>();

		for (Map.Entry<String, String> e : aliases.snapshot().entrySet())
			byNode.computeIfAbsent(e.getValue(), k -> new ArrayList<>())
				.add(e.getKey());

		List<Node> sorted = new ArrayList<>(nodes.values());

		sorted.sort(Comparator.comparing(n -> n.key));

		for (Node node : sorted) {
			if (!maySee(who, node.key))
				continue;

			List<String> names = byNode.getOrDefault(node.key, List.of());

			Wire.writeLine(out, "NODE " + Wire.b64(node.key) + " " +
				Wire.b64(node.hostname) + " " + Wire.b64(node.ip) + " " +
				Wire.b64(String.join(",", names)) + " " +
				Wire.b64(verbose ? node.policy : ""));
		}

		for (Map.Entry<String, String> e : aliases.snapshot().entrySet())
			if (!nodes.containsKey(e.getValue()) &&
			    maySee(who, e.getValue()))
				Wire.writeLine(out, "OFFLINE " + Wire.b64(e.getKey()) +
					" " + Wire.b64(e.getValue()));

		Wire.writeLine(out, "END");
	}

	private boolean maySee(Auth.Principal who, String key) {
		if (who.admin())
			return true;

		for (long id : apps.claimedBy(key))
			if (who.mayUse(id))
				return true;

		return false;
	}

	/* ---------------------------------------------------------------- 别名 */

	private void setAlias(OutputStream out, String[] parts) throws IOException {
		if (parts.length < 3) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"ALIAS needs a name and a node"));
			return;
		}

		String name = Wire.unb64String(parts[1]);
		String target = Wire.unb64String(parts[2]);

		if (!AliasStore.validName(name)) {
			Wire.writeLine(out, "ERR " + Wire.b64("bad alias: " + name));
			return;
		}

		Node node = resolve(target);

		if (node == null) {
			Wire.writeLine(out, "ERR " + Wire.b64(noMatch(target)));
			return;
		}

		aliases.set(name, node.key);
		Wire.writeLine(out, "OK " + Wire.b64(node.key));
	}

	private void removeAlias(OutputStream out, String[] parts) throws IOException {
		if (parts.length < 2) {
			Wire.writeLine(out, "ERR " + Wire.b64("UNALIAS needs a name"));
			return;
		}

		aliases.remove(Wire.unb64String(parts[1]));
		Wire.writeLine(out, "OK");
	}

	/* ---------------------------------------------------------------- 执行 */

	private void execute(Auth.Principal who, Wire.LineReader in, OutputStream out,
			     String[] parts) throws IOException {
		if (parts.length < 3) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"EXEC needs a node and a command"));
			return;
		}

		String target = Wire.unb64String(parts[1]);
		String command = Wire.unb64String(parts[2]);
		Node node = resolve(target);

		if (node == null) {
			Wire.writeLine(out, "ERR " + Wire.b64(noMatch(target)));
			return;
		}

		if (!maySee(who, node.key)) {
			Wire.writeLine(out, "ERR " + Wire.b64(
				"not authorized for " + node.key));
			return;
		}

		/*
		 * 客户端断开时只取消这一条命令，节点连接和同一节点上的
		 * 其他命令不受影响。
		 */
		Node.Request request = new Node.Request();

		Thread.ofVirtual().start(() -> {
			try {
				while (in.readLine() != null) {
					// 只用来发现客户端断开
				}
			} catch (IOException ignored) {
				// 连接已断或心跳超时
			}

			request.cancel();
		});

		int code;

		try {
			code = node.run(command, data -> Wire.writeLine(out,
				"OUT " + Wire.b64(data)), request);
		} catch (IOException e) {
			Wire.writeLine(out, "ERR " + Wire.b64(e.getMessage()));
			return;
		}

		Wire.writeLine(out, "DONE " + code);
	}

	/* 供管理面调用：超时只取消这一条命令，pty 会杀掉对应进程组。 */
	record Result(int code, String error) {
	}

	Result run(Auth.Principal who, String key, String command, Node.Sink sink,
		   long timeoutMs) {
		Node node = nodes.get(key);

		if (node == null)
			return new Result(-1, "node is offline");

		if (!maySee(who, key))
			return new Result(-1, "not authorized for this node");

		Node.Request request = new Node.Request();
		Thread guard = Thread.ofVirtual().start(() -> {
			try {
				Thread.sleep(timeoutMs);
			} catch (InterruptedException e) {
				return;
			}

			request.cancel();
		});

		try {
			return new Result(node.run(command, sink, request), null);
		} catch (IOException e) {
			return new Result(-1, request.cancelled ?
					  "timed out" : e.getMessage());
		} finally {
			guard.interrupt();
		}
	}

	private Node resolve(String target) {
		String key = aliases.get(target);

		if (key != null)
			return nodes.get(key);

		Node node = nodes.get(target);

		if (node != null)
			return node;

		List<Node> hits = new ArrayList<>();

		for (Node candidate : nodes.values())
			if (candidate.hostname.equals(target))
				hits.add(candidate);

		return hits.size() == 1 ? hits.get(0) : null;
	}

	private String noMatch(String target) {
		String key = aliases.get(target);

		if (key != null)
			return "alias " + target + " -> " + key + " is offline";

		return "no connected node matches " + target;
	}

	private void pingAll() {
		for (Node node : nodes.values()) {
			try {
				node.ping();
			} catch (IOException e) {
				node.abort();
			}
		}
	}
}
