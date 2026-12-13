package dev.vulkara.ptyctl;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.file.Path;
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
 * 一条连接上来先看首行：HELLO 是 ptyc 注册，其余是客户端请求。节点和客户端
 * 共用同一个端口，靠首行区分。每个连接一个虚拟线程，几千个节点也只是几千个
 * 阻塞在 read 上的虚拟线程。
 */
final class Server {
	private static final int READ_TIMEOUT_MS = 90_000;

	private final ConcurrentHashMap<String, Node> nodes = new ConcurrentHashMap<>();
	private final AliasStore aliases;
	private final ServerSocket listener;
	private final ScheduledExecutorService heartbeat =
		Executors.newSingleThreadScheduledExecutor(r -> {
			Thread t = new Thread(r, "ptyctl-heartbeat");

			t.setDaemon(true);

			return t;
		});

	Server(InetSocketAddress bind, Path aliasFile) throws IOException {
		aliases = new AliasStore(aliasFile);
		listener = new ServerSocket();
		listener.setReuseAddress(true);
		listener.bind(bind);
	}

	InetSocketAddress address() {
		return (InetSocketAddress) listener.getLocalSocketAddress();
	}

	void run() throws IOException {
		heartbeat.scheduleAtFixedRate(this::pingAll, 30, 30, TimeUnit.SECONDS);

		System.err.println("ptyctl listening on " + address());
		System.err.println("aliases: " + aliases.path().toAbsolutePath());
		System.err.println("no authentication: anyone who can reach this port " +
				   "can run policy-allowed commands on every node");

		for (;;) {
			Socket socket = listener.accept();

			Thread.ofVirtual().start(() -> handle(socket));
		}
	}

	void remove(Node node) {
		nodes.remove(node.key, node);
	}

	private void handle(Socket socket) {
		boolean owned = false;

		try {
			socket.setSoTimeout(30_000);

			BufferedReader in = Wire.reader(
				new BufferedInputStream(socket.getInputStream()));
			OutputStream out = new BufferedOutputStream(
				socket.getOutputStream());
			String line = Wire.readLine(in);

			if (line == null)
				return;

			String[] parts = line.split(" ", 4);

			if (!parts[0].equals("HELLO"))
				socket.setSoTimeout(0);

			switch (parts[0]) {
			case "HELLO" -> {
				register(socket, in, out, parts);
				owned = true;
			}
			case "LIST" -> list(out, false);
			case "LISTV" -> list(out, true);
			case "ALIAS" -> setAlias(out, parts);
			case "UNALIAS" -> removeAlias(out, parts);
			case "EXEC" -> execute(in, out, parts);
			default -> Wire.writeLine(out,
				"ERR " + Wire.b64("unknown request: " + parts[0]));
			}
		} catch (IOException ignored) {
			// 对端断开，连接到此为止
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

	private void register(Socket socket, BufferedReader in, OutputStream out,
			      String[] parts) throws IOException {
		if (parts.length < 4 || !parts[1].equals("1")) {
			Wire.writeLine(out, "ERR " + Wire.b64("bad hello"));
			return;
		}

		socket.setSoTimeout(READ_TIMEOUT_MS);

		Node node = new Node(this, socket, in, out,
				     Wire.unb64String(parts[2]),
				     Wire.unb64String(parts[3]));
		Node previous = nodes.put(node.key, node);

		if (previous != null)
			previous.abort();

		Wire.writeLine(out, "OK " + Wire.b64(node.key));
	}

	private void list(OutputStream out, boolean verbose) throws IOException {
		Map<String, List<String>> byNode = new HashMap<>();

		for (Map.Entry<String, String> e : aliases.snapshot().entrySet())
			byNode.computeIfAbsent(e.getValue(), k -> new ArrayList<>())
				.add(e.getKey());

		List<Node> sorted = new ArrayList<>(nodes.values());

		sorted.sort(Comparator.comparing(n -> n.key));

		for (Node node : sorted) {
			List<String> names = byNode.getOrDefault(node.key, List.of());

			Wire.writeLine(out, "NODE " + Wire.b64(node.key) + " " +
				Wire.b64(node.hostname) + " " + Wire.b64(node.ip) + " " +
				Wire.b64(String.join(",", names)) + " " +
				Wire.b64(verbose ? node.policy : ""));
		}

		for (Map.Entry<String, String> e : aliases.snapshot().entrySet())
			if (!nodes.containsKey(e.getValue()))
				Wire.writeLine(out, "OFFLINE " + Wire.b64(e.getKey()) +
					" " + Wire.b64(e.getValue()));

		Wire.writeLine(out, "END");
	}

	private void setAlias(OutputStream out, String[] parts) throws IOException {
		if (parts.length < 3) {
			Wire.writeLine(out, "ERR " + Wire.b64("ALIAS needs a name and a node"));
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

	private void execute(BufferedReader in, OutputStream out, String[] parts)
		throws IOException {
		if (parts.length < 3) {
			Wire.writeLine(out, "ERR " + Wire.b64("EXEC needs a node and a command"));
			return;
		}

		String target = Wire.unb64String(parts[1]);
		String command = Wire.unb64String(parts[2]);
		Node node = resolve(target);

		if (node == null) {
			Wire.writeLine(out, "ERR " + Wire.b64(noMatch(target)));
			return;
		}

		/*
		 * 客户端断开时立刻停掉命令；但如果请求还在等节点锁，不能去关
		 * 节点连接——那会打断另一个客户端正在跑的命令。
		 */
		Node.Request request = new Node.Request();

		Thread.ofVirtual().start(() -> {
			try {
				while (Wire.readLine(in) != null) {
					// 只用来发现客户端断开
				}
			} catch (IOException ignored) {
				// 连接已断
			}

			request.cancelled = true;

			if (request.started)
				node.abort();
		});

		int code;

		try {
			code = node.run(command, out, request);
		} catch (IOException e) {
			if (request.started)
				node.abort();

			Wire.writeLine(out, "ERR " + Wire.b64(e.getMessage()));
			return;
		}

		Wire.writeLine(out, "DONE " + code);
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
