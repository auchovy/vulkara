package dev.vulkara.ptyctl;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.Arrays;

public final class Main {
	static final int DEFAULT_PORT = 7717;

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

	private static int serve(String[] args) throws IOException {
		String bind = "0.0.0.0";
		int port = DEFAULT_PORT;
		Path aliases = Path.of("aliases.conf");

		for (int i = 1; i < args.length; i++) {
			switch (args[i]) {
			case "--bind" -> bind = value(args, ++i, "--bind");
			case "--port" -> port = Integer.parseInt(
				value(args, ++i, "--port"));
			case "--aliases" -> aliases = Path.of(
				value(args, ++i, "--aliases"));
			default -> throw new IllegalArgumentException(
				"unknown option: " + args[i]);
			}
		}

		new Server(new InetSocketAddress(bind, port), aliases).run();

		return 0;
	}

	private static int list(String[] args) throws IOException {
		boolean verbose = false;
		String addr = null;

		for (int i = 1; i < args.length; i++) {
			if (args[i].equals("-v") || args[i].equals("--verbose"))
				verbose = true;
			else if (args[i].equals("--addr"))
				addr = value(args, ++i, "--addr");
			else
				throw new IllegalArgumentException(
					"unknown option: " + args[i]);
		}

		return Client.list(Address.parse(addr != null ? addr : defaultAddr()),
				   verbose);
	}

	private static int alias(String[] args) throws IOException {
		String addr = null;
		String[] pos = new String[2];
		int n = 0;

		for (int i = 1; i < args.length; i++) {
			if (args[i].equals("--addr")) {
				addr = value(args, ++i, "--addr");
				continue;
			}

			if (n < pos.length)
				pos[n] = args[i];

			n++;
		}

		if (n != 2)
			throw new IllegalArgumentException(
				"usage: ptyctl alias NAME NODE");

		return Client.alias(Address.parse(addr != null ? addr : defaultAddr()),
				    pos[0], pos[1]);
	}

	private static int unalias(String[] args) throws IOException {
		String addr = null;
		String name = null;

		for (int i = 1; i < args.length; i++) {
			if (args[i].equals("--addr")) {
				addr = value(args, ++i, "--addr");
				continue;
			}

			if (name != null)
				throw new IllegalArgumentException(
					"usage: ptyctl unalias NAME");

			name = args[i];
		}

		if (name == null)
			throw new IllegalArgumentException(
				"usage: ptyctl unalias NAME");

		return Client.unalias(
			Address.parse(addr != null ? addr : defaultAddr()), name);
	}

	/*
	 * from == 1 是 `ptyctl exec ...`，允许前置 --addr；
	 * from == 0 是 `ptyctl ALIAS COMMAND...`，第一个参数就是目标。
	 */
	private static int exec(String[] args, int from) throws IOException {
		String addr = null;
		int i = from;

		while (i < args.length && args[i].equals("--addr")) {
			addr = value(args, ++i, "--addr");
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

		return Client.exec(Address.parse(addr != null ? addr : defaultAddr()),
				   target, command);
	}

	private static String defaultAddr() {
		String env = System.getenv("PTYCTL_ADDR");

		return env == null || env.isBlank() ? DEFAULT_ADDR : env;
	}

	private static String value(String[] args, int index, String option) {
		if (index >= args.length)
			throw new IllegalArgumentException(option + " needs a value");

		return args[index];
	}

	private static void usage(java.io.PrintStream out) {
		out.println("""
			usage: ptyctl serve [--bind ADDR] [--port N] [--aliases FILE]
			       ptyctl list [--addr HOST:PORT] [-v]
			       ptyctl alias NAME NODE [--addr HOST:PORT]
			       ptyctl unalias NAME [--addr HOST:PORT]
			       ptyctl exec [--addr HOST:PORT] NODE COMMAND...
			       ptyctl NODE COMMAND...

			Client address defaults to $PTYCTL_ADDR, then 127.0.0.1:7717.
			NODE is a key (host@ip), a hostname, or an existing alias.""");
	}
}
