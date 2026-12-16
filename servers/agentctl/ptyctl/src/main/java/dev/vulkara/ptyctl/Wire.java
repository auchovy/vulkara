package dev.vulkara.ptyctl;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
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
	/* 首行只有 AUTH 或 HELLO，不需要跟着普通帧放宽到 4 MiB。 */
	static final int HELLO_LINE_MAX = 256 * 1024;

	private static final Base64.Encoder ENCODER = Base64.getEncoder();
	private static final Base64.Decoder DECODER = Base64.getDecoder();

	private Wire() {
	}

	/*
	 * 有界行读取：在把字节放进缓冲区之前就检查上限，避免 readLine 先无限
	 * 扩张再做事后检查。协议行是 UTF-8，换行统一为 LF，兼容 CRLF。
	 */
	static final class LineReader {
		private final InputStream in;
		private final byte[] buf = new byte[8192];
		private final ByteArrayOutputStream line = new ByteArrayOutputStream();
		private int pos;
		private int len;

		LineReader(InputStream in) {
			this.in = in;
		}

		String readLine() throws IOException {
			return readLine(MAX_LINE);
		}

		String readLine(int max) throws IOException {
			line.reset();

			for (;;) {
				if (pos >= len) {
					len = in.read(buf);
					pos = 0;

					if (len < 0)
						return line.size() == 0 ? null : finish();

					if (len == 0)
						continue;
				}

				int b = buf[pos++] & 0xff;

				if (b == '\n')
					return finish();

				if (line.size() >= max)
					throw new IOException("line too long");

				line.write(b);
			}
		}

		private String finish() {
			byte[] data = line.toByteArray();
			int n = data.length;

			if (n > 0 && data[n - 1] == '\r')
				n--;

			return new String(data, 0, n, StandardCharsets.UTF_8);
		}
	}

	static LineReader reader(InputStream in) {
		return new LineReader(in);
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
