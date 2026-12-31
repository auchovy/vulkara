package dev.vulkara.ptyctl;

import java.io.BufferedReader;
import java.io.Console;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public final class Main {
	static final int DEFAULT_PORT = 7717;
	static final int DEFAULT_HTTP_PORT = 7718;

	private static final String DEFAULT_ADDR = "127.0.0.1:" + DEFAULT_PORT;

	private Main() {
	}

	public static void main(String[] args) {
		System.exit(run(args));
	}

	static int run(String[] args) {
		if (args.length == 0) {
			usage(System.err);
			return 2;
		}

		if (args[0].startsWith("-") && !args[0].equals("-h") &&
		    !args[0].equals("--help")) {
			System.err.println("ptyctl: unknown option: " + args[0]);
			usage(System.err);
			return 2;
		}

		try {
			return switch (args[0]) {
			case "serve" -> serve(args);
			case "list" -> list(args);
			case "alias" -> alias(args);
			case "unalias" -> unalias(args);
			case "exec" -> exec(args, 1);
			case "token" -> token(args);
			case "passwd" -> passwd(args);
			case "help", "-h", "--help" -> {
				usage(System.out);
				yield 0;
			}
			default -> exec(args, 0);
			};
		} catch (IllegalArgumentException e) {
			System.err.println("ptyctl: " + e.getMessage());
			usage(System.err);
			return 2;
		} catch (IOException e) {
			System.err.println("ptyctl: " + e.getMessage());
			return 1;
		}
	}

	/* ------------------------------------------------------------ 服务端 */

	private static int serve(String[] args) throws IOException {
		String bind = "0.0.0.0";
		int port = DEFAULT_PORT;
		int httpPort = DEFAULT_HTTP_PORT;
		Path data = Path.of(".");
		String nodeToken = null;

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "--bind" -> bind = value(args, ++i, "--bind");
			case "--port" -> port = Integer.parseInt(
				value(args, ++i, "--port"));
			case "--http-port" -> httpPort = Integer.parseInt(
				value(args, ++i, "--http-port"));
			case "--data" -> data = Path.of(
				value(args, ++i, "--data"));
			case "--node-token" -> nodeToken = value(args, ++i,
								 "--node-token");
			default -> throw new IllegalArgumentException(
				"unknown option: " + args[i]);
			}
		}

		Files.createDirectories(data);

		Users users = new Users(data.resolve("users.conf"));
		Tokens tokens = new Tokens(data.resolve("tokens.conf"));
		Apps apps = new Apps(data.resolve("apps.json"));
		Auth auth = new Auth(users, tokens);
		String password = users.bootstrap();

		// PMT [261231]: hosts.conf 保存历史注册主机，供控制台显示离线主机
		Server server = new Server(new InetSocketAddress(bind, port),
					   data.resolve("aliases.conf"),
					   data.resolve("hosts.conf"), nodeToken,
					   auth, apps);
		Admin admin = new Admin(new InetSocketAddress(bind, httpPort),
					server, apps, users, tokens, auth);

		if (password != null) {
			System.err.println("ptyctl: no accounts yet; created admin");
			System.err.println("ptyctl: admin password: " + password);
			System.err.println("ptyctl: data directory: " +
					   data.toAbsolutePath());
		}

		System.err.println("ptyctl console: http://" +
				   hostForUrl(bind) + ":" +
				   admin.address().getPort() + "/");

		admin.start();
		server.run();

		return 0;
	}

	private static String hostForUrl(String bind) {
		if (bind.equals("0.0.0.0") || bind.equals("::"))
			return "127.0.0.1";

		return bind.contains(":") ? "[" + bind + "]" : bind;
	}

	/* ------------------------------------------------------------ 客户端 */

	private static int list(String[] args) throws IOException {
		boolean verbose = false;
		String addr = null;
		String token = null;

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "-v", "--verbose" -> verbose = true;
			case "--addr" -> addr = value(args, ++i, "--addr");
			case "--token" -> token = value(args, ++i, "--token");
			default -> throw new IllegalArgumentException(
				"unknown option: " + args[i]);
			}
		}

		return Client.list(Address.parse(addr != null ? addr :
						 defaultAddr()),
				   token(token), verbose);
	}

	private static int alias(String[] args) throws IOException {
		String addr = null;
		String token = null;
		List<String> pos = new ArrayList<>();

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "--addr" -> addr = value(args, ++i, "--addr");
			case "--token" -> token = value(args, ++i, "--token");
			default -> pos.add(args[i]);
			}
		}

		if (pos.size() != 2)
			throw new IllegalArgumentException(
				"usage: ptyctl alias NAME NODE");

		return Client.alias(Address.parse(addr != null ? addr :
						  defaultAddr()),
				    token(token), pos.get(0), pos.get(1));
	}

	private static int unalias(String[] args) throws IOException {
		String addr = null;
		String token = null;
		List<String> pos = new ArrayList<>();

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "--addr" -> addr = value(args, ++i, "--addr");
			case "--token" -> token = value(args, ++i, "--token");
			default -> pos.add(args[i]);
			}
		}

		if (pos.size() != 1)
			throw new IllegalArgumentException(
				"usage: ptyctl unalias NAME");

		return Client.unalias(Address.parse(addr != null ? addr :
						    defaultAddr()),
				      token(token), pos.get(0));
	}

	/*
	 * from == 1 是 `ptyctl exec ...`，允许前置 --addr / --token；
	 * from == 0 是 `ptyctl NODE COMMAND...`，第一个参数就是目标。
	 */
	private static int exec(String[] args, int from) throws IOException {
		String addr = null;
		String token = null;
		int i = from;

		while (i < args.length) {
			if (args[i].equals("--addr"))
				addr = value(args, ++i, "--addr");
			else if (args[i].equals("--token"))
				token = value(args, ++i, "--token");
			else
				break;

			i++;
		}

		if (i >= args.length)
			throw new IllegalArgumentException(
				"usage: ptyctl NODE COMMAND...");

		String target = args[i++];

		if (i >= args.length)
			throw new IllegalArgumentException("missing command");

		String command = String.join(" ",
			Arrays.copyOfRange(args, i, args.length));

		return Client.exec(Address.parse(addr != null ? addr :
						 defaultAddr()),
				   token(token), target, command);
	}

	/* -------------------------------------------------------- 本地管理 */

	private static int token(String[] args) throws IOException {
		if (args.length < 2)
			throw new IllegalArgumentException(
				"usage: ptyctl token add|rm|list");

		Path data = Path.of(".");
		String user = null;
		List<String> pos = new ArrayList<>();

		for (int i = 2; i < args.length; i++) {
			switch (args[i]) {
			case "--data" -> data = Path.of(
				value(args, ++i, "--data"));
			case "--user" -> user = value(args, ++i, "--user");
			default -> pos.add(args[i]);
			}
		}

		Tokens tokens = new Tokens(data.resolve("tokens.conf"));

		switch (args[1]) {
		case "add" -> {
			if (pos.size() != 1 || user == null)
				throw new IllegalArgumentException(
					"usage: ptyctl token add LABEL --user NAME");

			Users users = new Users(data.resolve("users.conf"));

			if (users.get(user) == null)
				throw new IllegalArgumentException(
					"no such user: " + user);

			System.out.println(tokens.create(pos.get(0), user));
		}
		case "rm" -> {
			if (pos.size() != 1)
				throw new IllegalArgumentException(
					"usage: ptyctl token rm ID");

			if (!tokens.remove(pos.get(0)))
				throw new IllegalArgumentException(
					"no such token: " + pos.get(0));
		}
		case "list" -> {
			for (Tokens.Token t : tokens.all())
				System.out.printf("%-10s %-20s %-16s %s%n",
						  t.id(), t.label(), t.user(),
						  t.created() == 0 ? "-" :
						  new java.util.Date(t.created() *
								     1000L));
		}
		default -> throw new IllegalArgumentException(
			"usage: ptyctl token add|rm|list");
		}

		return 0;
	}

	private static int passwd(String[] args) throws IOException {
		Path data = Path.of(".");
		String name = null;

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "--data" -> data = Path.of(
				value(args, ++i, "--data"));
			default -> {
				if (name != null)
					throw new IllegalArgumentException(
						"usage: ptyctl passwd NAME");

				name = args[i];
			}
			}
		}

		if (name == null)
			throw new IllegalArgumentException(
				"usage: ptyctl passwd NAME");

		Users users = new Users(data.resolve("users.conf"));

		if (users.get(name) == null)
			throw new IllegalArgumentException("no such user: " + name);

		users.setPassword(name, readPassword(name + " password: "));

		return 0;
	}

	private static String readPassword(String prompt) throws IOException {
		Console console = System.console();

		if (console != null) {
			char[] chars = console.readPassword("%s", prompt);

			if (chars == null)
				throw new IOException("no password");

			return new String(chars);
		}

		System.err.print(prompt);
		System.err.flush();

		String line = new BufferedReader(
			new InputStreamReader(System.in)).readLine();

		if (line == null)
			throw new IOException("no password");

		return line;
	}

	private static String defaultAddr() {
		String env = System.getenv("PTYCTL_ADDR");

		return env == null || env.isBlank() ? DEFAULT_ADDR : env;
	}

	private static String token(String given) {
		String value = given != null ? given :
			System.getenv("PTYCTL_TOKEN");

		if (value == null || value.isBlank())
			throw new IllegalArgumentException(
				"set PTYCTL_TOKEN or pass --token");

		return value;
	}

	private static String value(String[] args, int index, String option) {
		if (index >= args.length)
			throw new IllegalArgumentException(option + " needs a value");

		return args[index];
	}

	private static void usage(java.io.PrintStream out) {
		out.println("""
			usage: ptyctl serve [--bind ADDR] [--port N] [--http-port N]
			                    [--data DIR] [--node-token TOKEN]
			       ptyctl list [--addr HOST:PORT] [-v]
			       ptyctl alias NAME NODE [--addr HOST:PORT]
			       ptyctl unalias NAME [--addr HOST:PORT]
			       ptyctl exec [--addr HOST:PORT] NODE COMMAND...
			       ptyctl NODE COMMAND...
			       ptyctl token add LABEL --user NAME [--data DIR]
			       ptyctl token rm ID [--data DIR]
			       ptyctl token list [--data DIR]
			       ptyctl passwd NAME [--data DIR]

			Client address defaults to $PTYCTL_ADDR, then 127.0.0.1:7717.
			Client token comes from $PTYCTL_TOKEN or --token.
			NODE is a key (host@ip), a hostname, or an existing alias.""");
	}
}
