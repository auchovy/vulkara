package dev.vulkara.ptyctl;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;

record Address(String host, int port) {
	static Address parse(String value) {
		String s = value.trim();

		if (s.isEmpty())
			throw new IllegalArgumentException("empty address");

		if (s.charAt(0) == '[') {
			int end = s.indexOf(']');

			if (end < 0)
				throw new IllegalArgumentException("bad address: " + value);

			String host = s.substring(1, end);
			String rest = s.substring(end + 1);

			if (rest.isEmpty())
				return new Address(host, Main.DEFAULT_PORT);

			if (!rest.startsWith(":"))
				throw new IllegalArgumentException("bad address: " + value);

			return new Address(host, port(rest.substring(1), value));
		}

		int colon = s.lastIndexOf(':');

		if (colon < 0 || s.indexOf(':') != colon)
			return new Address(s, Main.DEFAULT_PORT);

		return new Address(s.substring(0, colon), port(s.substring(colon + 1), value));
	}

	private static int port(String value, String whole) {
		int n = Integer.parseInt(value);

		if (n < 1 || n > 65535)
			throw new IllegalArgumentException("bad port: " + whole);

		return n;
	}

	Socket connect() throws IOException {
		Socket socket = new Socket();

		try {
			socket.connect(new InetSocketAddress(host, port), 10_000);
		} catch (IOException e) {
			socket.close();
			throw e;
		}

		return socket;
	}

	@Override
	public String toString() {
		return host.contains(":") ? "[" + host + "]:" + port : host + ":" + port;
	}
}
