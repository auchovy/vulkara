package dev.vulkara.ptyctl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/*
 * 账号表。
 *
 * 每行一个账号，制表符分隔：名字、角色、迭代次数、盐、哈希、授权应用。
 * 密码只存 PBKDF2-HMAC-SHA256 哈希，文件权限 0600。授权应用是逗号分隔的
 * 应用 id，管理员忽略这一列。
 */
final class Users {
	static final String ADMIN = "admin";
	static final String USER = "user";

	private static final int ITERATIONS = 210_000;
	private static final int KEY_BITS = 256;
	private static final int SALT_BYTES = 16;
	private static final HexFormat HEX = HexFormat.of();
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final String ALPHABET =
		"abcdefghijkmnpqrstuvwxyz23456789";

	record Account(String name, String role, int iterations, byte[] salt,
		       byte[] hash, Set<Long> apps) {
		boolean admin() {
			return role.equals(ADMIN);
		}

		boolean mayUse(long app) {
			return admin() || apps.contains(app);
		}
	}

	private final Path path;
	private final Map<String, Account> map = new TreeMap<>();
	private long lastModified;

	Users(Path path) throws IOException {
		this.path = path;
		load();
		lastModified = modified();
	}

	Path path() {
		return path;
	}

	/*
	 * ptyctl passwd 和 token add 直接改文件，服务进程不重启也要看到。
	 * 按 mtime 重读；文件暂时读不到就继续用内存里的副本。
	 */
	private void refresh() {
		try {
			long mtime = modified();

			if (mtime == lastModified)
				return;

			load();
			lastModified = mtime;
		} catch (IOException ignored) {
			// 先用手里的副本
		}
	}

	private long modified() throws IOException {
		if (!Files.exists(path))
			return lastModified;

		return Files.getLastModifiedTime(path).toMillis();
	}

	synchronized Account get(String name) {
		refresh();

		return map.get(name);
	}

	synchronized List<Account> all() {
		refresh();

		return new ArrayList<>(map.values());
	}

	synchronized int count() {
		refresh();

		return map.size();
	}

	synchronized boolean verify(String name, String password) {
		refresh();

		Account a = map.get(name);

		if (a == null)
			return false;

		byte[] hash = hash(password.toCharArray(), a.salt(),
				   a.iterations());

		return MessageDigest.isEqual(hash, a.hash());
	}

	/*
	 * 第一次启动没有任何账号时建一个管理员，返回随机密码；已经有账号
	 * 就返回 null。
	 */
	synchronized String bootstrap() throws IOException {
		refresh();

		if (!map.isEmpty())
			return null;

		char[] chars = new char[18];

		for (int i = 0; i < chars.length; i++)
			chars[i] = ALPHABET.charAt(
				RANDOM.nextInt(ALPHABET.length()));

		String password = new String(chars);

		create("admin", password, ADMIN, Set.of());

		return password;
	}

	synchronized Account create(String name, String password, String role,
				    Set<Long> apps) throws IOException {
		refresh();

		if (!validName(name))
			throw new IllegalArgumentException(
				"bad user name: " + name);

		if (map.containsKey(name))
			throw new IllegalArgumentException(
				"user already exists: " + name);

		if (!role.equals(ADMIN) && !role.equals(USER))
			throw new IllegalArgumentException("bad role: " + role);

		if (password.length() < 8)
			throw new IllegalArgumentException(
				"password must be at least 8 characters");

		byte[] salt = new byte[SALT_BYTES];

		RANDOM.nextBytes(salt);

		Account a = new Account(name, role, ITERATIONS, salt,
					hash(password.toCharArray(), salt,
					     ITERATIONS),
					new TreeSet<>(apps));

		map.put(name, a);
		save();

		return a;
	}

	synchronized void setPassword(String name, String password)
		throws IOException {
		refresh();

		Account a = require(name);

		if (password.length() < 8)
			throw new IllegalArgumentException(
				"password must be at least 8 characters");

		byte[] salt = new byte[SALT_BYTES];

		RANDOM.nextBytes(salt);
		map.put(name, new Account(a.name(), a.role(), ITERATIONS, salt,
					 hash(password.toCharArray(), salt,
					      ITERATIONS), a.apps()));
		save();
	}

	synchronized void setRole(String name, String role) throws IOException {
		refresh();

		Account a = require(name);

		if (!role.equals(ADMIN) && !role.equals(USER))
			throw new IllegalArgumentException("bad role: " + role);

		if (a.admin() && !role.equals(ADMIN) && admins() == 1)
			throw new IllegalArgumentException(
				"cannot demote the last admin");

		map.put(name, new Account(a.name(), role, a.iterations(),
					 a.salt(), a.hash(), a.apps()));
		save();
	}

	synchronized void setApps(String name, Set<Long> apps) throws IOException {
		refresh();

		Account a = require(name);

		map.put(name, new Account(a.name(), a.role(), a.iterations(),
					 a.salt(), a.hash(),
					 new TreeSet<>(apps)));
		save();
	}

	synchronized void remove(String name) throws IOException {
		refresh();

		Account a = map.get(name);

		if (a == null)
			return;

		if (a.admin() && admins() == 1)
			throw new IllegalArgumentException(
				"cannot remove the last admin");

		map.remove(name);
		save();
	}

	/* 应用删除后清掉指向它的授权，避免旧 id 留在账号里。 */
	synchronized void revokeApp(long app) throws IOException {
		refresh();

		boolean changed = false;

		for (Account a : new ArrayList<>(map.values())) {
			if (!a.apps().contains(app))
				continue;

			Set<Long> apps = new TreeSet<>(a.apps());

			apps.remove(app);
			map.put(a.name(), new Account(a.name(), a.role(),
						      a.iterations(), a.salt(),
						      a.hash(), apps));
			changed = true;
		}

		if (changed)
			save();
	}

	static boolean validName(String name) {
		if (name.isEmpty() || name.length() > 32)
			return false;

		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);

			if (!Character.isLetterOrDigit(c) && c != '_' &&
			    c != '-' && c != '.')
				return false;
		}

		return true;
	}

	private Account require(String name) {
		Account a = map.get(name);

		if (a == null)
			throw new IllegalArgumentException("no such user: " + name);

		return a;
	}

	private long admins() {
		return map.values().stream().filter(Account::admin).count();
	}

	private void load() throws IOException {
		Map<String, Account> parsed = new TreeMap<>();
		List<String> lines = Files.exists(path) ?
			Files.readAllLines(path, StandardCharsets.UTF_8) :
			List.of();

		for (String raw : lines) {
			String line = raw.strip();

			if (line.isEmpty() || line.startsWith("#"))
				continue;

			String[] f = line.split("\t", -1);

			if (f.length < 5)
				continue;

			Set<Long> apps = new TreeSet<>();

			if (f.length > 5 && !f[5].isBlank())
				for (String id : f[5].split(","))
					apps.add(Long.parseLong(id.strip()));

			parsed.put(f[0], new Account(f[0], f[1],
						     Integer.parseInt(f[2]),
						     HEX.parseHex(f[3]),
						     HEX.parseHex(f[4]), apps));
		}

		map.clear();
		map.putAll(parsed);
	}

	private void save() throws IOException {
		StringBuilder sb = new StringBuilder(
			"# name\trole\titerations\tsalt\thash\tapps\n");

		for (Account a : map.values()) {
			List<String> apps = new ArrayList<>();

			for (long id : a.apps())
				apps.add(Long.toString(id));

			sb.append(a.name()).append('\t')
			  .append(a.role()).append('\t')
			  .append(a.iterations()).append('\t')
			  .append(HEX.formatHex(a.salt())).append('\t')
			  .append(HEX.formatHex(a.hash())).append('\t')
			  .append(String.join(",", apps)).append('\n');
		}

		Store.write(path, sb.toString());
		lastModified = modified();
	}

	private static byte[] hash(char[] password, byte[] salt, int iterations) {
		try {
			PBEKeySpec spec = new PBEKeySpec(password, salt, iterations,
							 KEY_BITS);

			return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
				.generateSecret(spec).getEncoded();
		} catch (GeneralSecurityException e) {
			throw new IllegalStateException("PBKDF2 unavailable", e);
		}
	}
}
