package dev.vulkara.ptyctl;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/*
 * 够用的 JSON 读写：对象、数组、字符串、数字、布尔和 null。
 * 管理面数据量小，单个文件解析，不引第三方库。
 */
final class Json {
	static final class ParseError extends RuntimeException {
		ParseError(String message) {
			super(message);
		}
	}

	private Json() {
	}

	static Object parse(String text) {
		return new Parser(text).parse();
	}

	static String stringify(Object value) {
		StringBuilder sb = new StringBuilder();

		write(sb, value);

		return sb.toString();
	}

	private static void write(StringBuilder sb, Object value) {
		if (value == null) {
			sb.append("null");
			return;
		}

		if (value instanceof String s) {
			writeString(sb, s);
			return;
		}

		if (value instanceof Boolean || value instanceof Number) {
			sb.append(value);
			return;
		}

		if (value instanceof Map<?, ?> map) {
			writeObject(sb, map);
			return;
		}

		if (value instanceof List<?> list) {
			writeArray(sb, list);
			return;
		}

		throw new IllegalArgumentException("cannot encode " +
						   value.getClass().getName());
	}

	private static void writeObject(StringBuilder sb, Map<?, ?> map) {
		sb.append('{');

		boolean first = true;

		for (Map.Entry<?, ?> e : map.entrySet()) {
			if (!first)
				sb.append(',');

			first = false;
			writeString(sb, String.valueOf(e.getKey()));
			sb.append(':');
			write(sb, e.getValue());
		}

		sb.append('}');
	}

	private static void writeArray(StringBuilder sb, List<?> list) {
		sb.append('[');

		for (int i = 0; i < list.size(); i++) {
			if (i > 0)
				sb.append(',');

			write(sb, list.get(i));
		}

		sb.append(']');
	}

	private static void writeString(StringBuilder sb, String s) {
		sb.append('"');

		for (int i = 0; i < s.length(); i++) {
			char c = s.charAt(i);

			switch (c) {
			case '"' -> sb.append("\\\"");
			case '\\' -> sb.append("\\\\");
			case '\b' -> sb.append("\\b");
			case '\f' -> sb.append("\\f");
			case '\n' -> sb.append("\\n");
			case '\r' -> sb.append("\\r");
			case '\t' -> sb.append("\\t");
			default -> {
				if (c < 0x20) {
					sb.append("\\u");
					sb.append(String.format("%04x", (int)c));
					break;
				}

				sb.append(c);
			}
			}
		}

		sb.append('"');
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> object(Object value) {
		if (value instanceof Map<?, ?> map)
			return (Map<String, Object>)map;

		throw new IllegalArgumentException("expected a JSON object");
	}

	@SuppressWarnings("unchecked")
	static List<Object> array(Object value) {
		if (value instanceof List<?> list)
			return (List<Object>)list;

		throw new IllegalArgumentException("expected a JSON array");
	}

	static String string(Object value, String fallback) {
		return value instanceof String s ? s : fallback;
	}

	static long number(Object value, long fallback) {
		return value instanceof Number n ? n.longValue() : fallback;
	}

	static boolean bool(Object value, boolean fallback) {
		return value instanceof Boolean b ? b : fallback;
	}

	private static final class Parser {
		private final String s;
		private int i;

		Parser(String s) {
			this.s = s;
		}

		Object parse() {
			Object value = value();

			skip();

			if (i != s.length())
				throw error("trailing data");

			return value;
		}

		private Object value() {
			skip();

			if (i >= s.length())
				throw error("unexpected end");

			char c = s.charAt(i);

			if (c == '{')
				return object();

			if (c == '[')
				return array();

			if (c == '"')
				return string();

			if (c == 't') {
				literal("true");
				return Boolean.TRUE;
			}

			if (c == 'f') {
				literal("false");
				return Boolean.FALSE;
			}

			if (c == 'n') {
				literal("null");
				return null;
			}

			return number();
		}

		private Map<String, Object> object() {
			Map<String, Object> map = new LinkedHashMap<>();

			i++;
			skip();

			if (i < s.length() && s.charAt(i) == '}') {
				i++;
				return map;
			}

			for (;;) {
				skip();

				if (i >= s.length() || s.charAt(i) != '"')
					throw error("expected a key");

				String key = string();

				skip();

				if (i >= s.length() || s.charAt(i) != ':')
					throw error("expected ':'");

				i++;
				map.put(key, value());
				skip();

				if (i >= s.length())
					throw error("unexpected end");

				char c = s.charAt(i++);

				if (c == '}')
					return map;

				if (c != ',')
					throw error("expected ',' or '}'");
			}
		}

		private List<Object> array() {
			List<Object> list = new ArrayList<>();

			i++;
			skip();

			if (i < s.length() && s.charAt(i) == ']') {
				i++;
				return list;
			}

			for (;;) {
				list.add(value());
				skip();

				if (i >= s.length())
					throw error("unexpected end");

				char c = s.charAt(i++);

				if (c == ']')
					return list;

				if (c != ',')
					throw error("expected ',' or ']'");
			}
		}

		private String string() {
			StringBuilder sb = new StringBuilder();

			i++;

			for (;;) {
				if (i >= s.length())
					throw error("unterminated string");

				char c = s.charAt(i++);

				if (c == '"')
					return sb.toString();

				if (c != '\\') {
					sb.append(c);
					continue;
				}

				if (i >= s.length())
					throw error("bad escape");

				char e = s.charAt(i++);

				switch (e) {
				case '"' -> sb.append('"');
				case '\\' -> sb.append('\\');
				case '/' -> sb.append('/');
				case 'b' -> sb.append('\b');
				case 'f' -> sb.append('\f');
				case 'n' -> sb.append('\n');
				case 'r' -> sb.append('\r');
				case 't' -> sb.append('\t');
				case 'u' -> sb.append(unicode());
				default -> throw error("bad escape");
				}
			}
		}

		private char unicode() {
			if (i + 4 > s.length())
				throw error("bad unicode escape");

			int value = 0;

			for (int n = 0; n < 4; n++) {
				int digit = Character.digit(s.charAt(i++), 16);

				if (digit < 0)
					throw error("bad unicode escape");

				value = value * 16 + digit;
			}

			return (char)value;
		}

		private Object number() {
			int start = i;

			if (i < s.length() && s.charAt(i) == '-')
				i++;

			boolean decimal = false;

			while (i < s.length() && Character.isDigit(s.charAt(i)))
				i++;

			if (i < s.length() && s.charAt(i) == '.') {
				decimal = true;
				i++;

				while (i < s.length() && Character.isDigit(s.charAt(i)))
					i++;
			}

			if (i < s.length() &&
			    (s.charAt(i) == 'e' || s.charAt(i) == 'E')) {
				decimal = true;
				i++;

				if (i < s.length() &&
				    (s.charAt(i) == '+' || s.charAt(i) == '-'))
					i++;

				while (i < s.length() &&
				       Character.isDigit(s.charAt(i)))
					i++;
			}

			if (start == i)
				throw error("unexpected character");

			String text = s.substring(start, i);

			try {
				if (decimal)
					return Double.parseDouble(text);

				return Long.parseLong(text);
			} catch (NumberFormatException e) {
				throw error("bad number");
			}
		}

		private void literal(String word) {
			if (!s.startsWith(word, i))
				throw error("expected " + word);

			i += word.length();
		}

		private void skip() {
			while (i < s.length() &&
			       Character.isWhitespace(s.charAt(i)))
				i++;
		}

		private ParseError error(String message) {
			return new ParseError(message + " at offset " + i);
		}
	}
}
