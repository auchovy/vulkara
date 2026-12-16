package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/*
 * agent 令牌表。
 *
 * 每行：id、标签、所属账号、令牌的 SHA-256、创建时间。令牌本身只在创建时
 * 打印一次，落盘的只有哈希。令牌以 pctl_ 开头，方便在日志里被识别出来。
 */
final class Tokens {
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final HexFormat HEX = HexFormat.of();
	private static final String PREFIX = "pctl_";

	record Token(String id, String label, String user, String hash,
		     long created) {
	}

	private final Path path;
	private final Map<String, Token> map = new LinkedHashMap<>();
	private Store.Stamp stamp;

	Tokens(Path path) throws IOException {
		this.path = path;
		stamp = Store.stamp(path);
		load();
	}

	Path path() {
		return path;
	}

	/* 和账号表一样按文件身份重读，token add 之后不必重启服务。 */
	private void refresh() {
		try {
			Store.Stamp next = Store.stamp(path);

			if (Objects.equals(next, stamp))
				return;

			load();
			stamp = next;
		} catch (IOException ignored) {
			// 先用手里的副本
		}
	}

	static boolean validLabel(String label) {
		if (label == null)
			return false;

		String clean = label.strip();

		if (clean.isEmpty() || clean.length() > 64)
			return false;

		for (int i = 0; i < clean.length(); i++)
			if (Character.isISOControl(clean.charAt(i)))
				return false;

		return true;
	}

	synchronized List<Token> all() {
		refresh();

		return new ArrayList<>(map.values());
	}

	/* 生成新令牌，返回明文；调用方只有这一次机会看到它。 */
	synchronized String create(String label, String user) throws IOException {
		if (!validLabel(label))
			throw new IllegalArgumentException(
				"label must be 1-64 printable characters");

		refresh();

		byte[] raw = new byte[16];

		RANDOM.nextBytes(raw);

		String value = PREFIX + HEX.formatHex(raw);
		String id = HEX.formatHex(randomBytes(4));

		map.put(id, new Token(id, label.strip(), user, digest(value),
				      System.currentTimeMillis() / 1000));
		save();

		return value;
	}

	synchronized String user(String value) {
		refresh();

		if (value == null || !value.startsWith(PREFIX))
			return null;

		String hash = digest(value);

		for (Token t : map.values())
			if (MessageDigest.isEqual(t.hash().getBytes(
							  StandardCharsets.UTF_8),
						  hash.getBytes(
							  StandardCharsets.UTF_8)))
				return t.user();

		return null;
	}

	synchronized boolean remove(String id) throws IOException {
		refresh();

		if (map.remove(id) == null)
			return false;

		save();
		return true;
	}

	synchronized void removeUser(String user) throws IOException {
		refresh();

		boolean changed = map.values().removeIf(t -> t.user().equals(user));

		if (changed)
			save();
	}

	private void load() throws IOException {
		Map<String, Token> parsed = new LinkedHashMap<>();
		List<String> lines = Files.exists(path) ?
			Files.readAllLines(path, StandardCharsets.UTF_8) :
			List.of();
		int lineNo = 0;

		for (String raw : lines) {
			lineNo++;

			String line = raw.strip();

			if (line.isEmpty() || line.startsWith("#"))
				continue;

			String[] f = line.split("\t", -1);

			if (f.length != 5 || !isHex(f[0], 8) ||
			    !validLabel(f[1]) || !Users.validName(f[2]) ||
			    !isHex(f[3], 64))
				throw new IOException(path + ":" + lineNo +
						      ": malformed token record");

			long created;

			try {
				created = Long.parseLong(f[4]);
			} catch (NumberFormatException e) {
				throw new IOException(path + ":" + lineNo +
						      ": bad created time");
			}

			parsed.put(f[0], new Token(f[0], f[1], f[2], f[3],
						   created));
		}

		map.clear();
		map.putAll(parsed);
	}

	private static boolean isHex(String value, int length) {
		if (value.length() != length)
			return false;

		for (int i = 0; i < value.length(); i++) {
			char c = value.charAt(i);

			if (!((c >= '0' && c <= '9') ||
			      (c >= 'a' && c <= 'f') ||
			      (c >= 'A' && c <= 'F')))
				return false;
		}

		return true;
	}

	private void save() throws IOException {
		StringBuilder sb = new StringBuilder(
			"# id\tlabel\tuser\tsha256\tcreated\n");

		for (Token t : map.values())
			sb.append(t.id()).append('\t')
			  .append(t.label()).append('\t')
			  .append(t.user()).append('\t')
			  .append(t.hash()).append('\t')
			  .append(t.created()).append('\n');

		Store.write(path, sb.toString());
		stamp = Store.stamp(path);
	}

	private static byte[] randomBytes(int n) {
		byte[] b = new byte[n];

		RANDOM.nextBytes(b);

		return b;
	}

	private static String digest(String value) {
		try {
			return HEX.formatHex(MessageDigest.getInstance("SHA-256")
					     .digest(value.getBytes(
						     StandardCharsets.UTF_8)));
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException("SHA-256 unavailable", e);
		}
	}
}
