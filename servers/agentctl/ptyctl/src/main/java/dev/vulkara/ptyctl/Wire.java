package dev.vulkara.ptyctl;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/*
 * 行协议与 base64 负载。
 *
 * 每帧一行，字段用空格分隔。负载里可能出现空格、换行或任意字节，所以统一
 * base64；空负载写成 "-"，否则字段会塌陷。
 */
final class Wire {
	static final int MAX_LINE = 4 * 1024 * 1024;

	private static final Base64.Encoder ENCODER = Base64.getEncoder();
	private static final Base64.Decoder DECODER = Base64.getDecoder();

	private Wire() {
	}

	static BufferedReader reader(InputStream in) {
		return new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
	}

	static String readLine(BufferedReader in) throws IOException {
		String line = in.readLine();

		if (line != null && line.length() > MAX_LINE)
			throw new IOException("line too long");

		return line;
	}

	static void writeLine(OutputStream out, String line) throws IOException {
		out.write(line.getBytes(StandardCharsets.UTF_8));
		out.write('\n');
		out.flush();
	}

	static String b64(String value) {
		if (value.isEmpty())
			return "-";

		return ENCODER.encodeToString(value.getBytes(StandardCharsets.UTF_8));
	}

	static String b64(byte[] value) {
		if (value.length == 0)
			return "-";

		return ENCODER.encodeToString(value);
	}

	static byte[] unb64(String value) {
		if (value.isEmpty() || value.equals("-"))
			return new byte[0];

		return DECODER.decode(value);
	}

	static String unb64String(String value) {
		return new String(unb64(value), StandardCharsets.UTF_8);
	}

	static String field(String[] parts, int index) {
		return index < parts.length ? parts[index] : "";
	}

	static int intOr(String value, int fallback) {
		try {
			return Integer.parseInt(value);
		} catch (NumberFormatException e) {
			return fallback;
		}
	}
}
