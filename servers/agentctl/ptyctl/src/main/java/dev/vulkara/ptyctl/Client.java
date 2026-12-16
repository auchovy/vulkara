package dev.vulkara.ptyctl;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicBoolean;

/*
 * 一次性客户端：一条连接，一个请求。首行永远是 AUTH <token>。
 *
 * 执行命令期间额外起一个心跳线程，让 ptyctl 能分辨"客户端还活着但在等输出"
 * 和"客户端已经走了"。
 */
final class Client {
	private static final int HEARTBEAT_MS = 10_000;

	private Client() {
	}

	static int exec(Address address, String token, String target,
			String command) throws IOException {
		try (Socket socket = open(address, token)) {
			Wire.LineReader in = Wire.reader(
				new BufferedInputStream(socket.getInputStream()));
			OutputStream out = socket.getOutputStream();
			AtomicBoolean done = new AtomicBoolean();

			Wire.writeLine(out, "EXEC " + Wire.b64(target) + " " +
				Wire.b64(command));
			startHeartbeat(out, done);

			for (;;) {
				String line = in.readLine();

				if (line == null)
					return fail("ptyctl closed the connection");

				line = line.strip();

				if (line.isEmpty())
					continue;

				String[] parts = line.split(" ", 3);

				if (parts[0].equals("OUT") && parts.length >= 2) {
					System.out.write(Wire.unb64(parts[1]));
					System.out.flush();
					continue;
				}

				if (parts[0].equals("DONE") && parts.length >= 2) {
					done.set(true);
					return Wire.intOr(parts[1], 1);
				}

				if (parts[0].equals("ERR") && parts.length >= 2) {
					done.set(true);
					return fail(Wire.unb64String(parts[1]));
				}
			}
		}
	}

	static int list(Address address, String token, boolean verbose)
		throws IOException {
		try (Socket socket = open(address, token)) {
			Wire.LineReader in = Wire.reader(
				new BufferedInputStream(socket.getInputStream()));
			OutputStream out = socket.getOutputStream();

			Wire.writeLine(out, verbose ? "LISTV" : "LIST");

			for (;;) {
				String line = in.readLine();

				if (line == null)
					return fail("ptyctl closed the connection");

				line = line.strip();

				if (line.isEmpty())
					continue;

				String[] parts = line.split(" ", 6);

				if (parts[0].equals("END"))
					return 0;

				if (parts[0].equals("ERR"))
					return fail(parts.length > 1 ?
						    Wire.unb64String(parts[1]) :
						    "request failed");

				if (parts[0].equals("NODE"))
					printNode(parts, verbose);

				if (parts[0].equals("OFFLINE"))
					System.out.println("offline " +
						Wire.unb64String(parts[1]) + " -> " +
						Wire.unb64String(parts[2]));
			}
		}
	}

	static int alias(Address address, String token, String name,
			 String target) throws IOException {
		return simple(address, token, "ALIAS " + Wire.b64(name) + " " +
			      Wire.b64(target));
	}

	static int unalias(Address address, String token, String name)
		throws IOException {
		return simple(address, token, "UNALIAS " + Wire.b64(name));
	}

	private static Socket open(Address address, String token)
		throws IOException {
		Socket socket = address.connect();

		Wire.writeLine(socket.getOutputStream(), "AUTH " + token);

		return socket;
	}

	private static int simple(Address address, String token, String request)
		throws IOException {
		try (Socket socket = open(address, token)) {
			Wire.LineReader in = Wire.reader(
				new BufferedInputStream(socket.getInputStream()));
			OutputStream out = socket.getOutputStream();

			Wire.writeLine(out, request);

			String line = in.readLine();

			if (line == null)
				return fail("ptyctl closed the connection");

			line = line.strip();

			if (line.isEmpty())
				return fail("ptyctl closed the connection");

			String[] parts = line.split(" ", 2);

			if (parts[0].equals("OK"))
				return 0;

			return fail(parts.length > 1 ?
				    Wire.unb64String(parts[1]) : "request failed");
		}
	}

	private static void startHeartbeat(OutputStream out, AtomicBoolean done) {
		Thread.ofVirtual().start(() -> {
			try {
				while (!done.get()) {
					Thread.sleep(HEARTBEAT_MS);

					if (done.get())
						break;

					synchronized (out) {
						Wire.writeLine(out, "PING");
					}
				}
			} catch (IOException | InterruptedException ignored) {
				// 主循环会先看到结果
			}
		});
	}

	private static void printNode(String[] parts, boolean verbose) {
		if (parts.length < 6)
			return;

		String key = Wire.unb64String(parts[1]);
		String host = Wire.unb64String(parts[2]);
		String ip = Wire.unb64String(parts[3]);
		String names = Wire.unb64String(parts[4]);

		System.out.printf("%-32s %-16s %-16s %s%n", key, host, ip,
				  names.isEmpty() ? "-" : names);

		if (!verbose)
			return;

		String policy = Wire.unb64String(parts[5]);

		for (String rule : policy.split("\n"))
			if (!rule.isEmpty())
				System.out.println("    " + rule);
	}

	private static int fail(String message) {
		System.err.println("ptyctl: " + message);

		return 1;
	}
}
