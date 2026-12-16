package dev.vulkara.ptyctl;

import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.LockSupport;

/*
 * 身份：登录、会话、令牌。
 *
 * 会话只放在内存里，进程重启就全部失效；令牌落盘，适合 agent 长期使用。
 * 每次解析都把账号当前的角色和授权捞出来，改权限立刻生效。
 */
final class Auth {
	private static final long SESSION_MS = 12L * 60 * 60 * 1000;
	private static final long FAIL_DELAY_NS = 200_000_000L;
	private static final SecureRandom RANDOM = new SecureRandom();

	record Principal(String name, boolean admin, Set<Long> apps) {
		boolean mayUse(long app) {
			return admin || apps.contains(app);
		}
	}

	private record Session(String user, long expires) {
	}

	private final Users users;
	private final Tokens tokens;
	private final Map<String, Session> sessions = new ConcurrentHashMap<>();

	Auth(Users users, Tokens tokens) {
		this.users = users;
		this.tokens = tokens;
	}

	Principal login(String name, String password) {
		Users.Account account = users.get(name);

		if (account == null || password.length() > Users.MAX_PASSWORD ||
		    !users.verify(name, password)) {
			LockSupport.parkNanos(FAIL_DELAY_NS);
			return null;
		}

		return principal(account);
	}

	String start(String user) {
		byte[] raw = new byte[24];

		RANDOM.nextBytes(raw);

		String id = HexFormat.of().formatHex(raw);

		sessions.put(id, new Session(user,
					     System.currentTimeMillis() +
					     SESSION_MS));

		return id;
	}

	Principal session(String id) {
		Session session = sessions.get(id);

		if (session == null)
			return null;

		if (session.expires() < System.currentTimeMillis()) {
			sessions.remove(id);
			return null;
		}

		return principal(users.get(session.user()));
	}

	void close(String id) {
		sessions.remove(id);
	}

	Principal token(String value) {
		String user = tokens.user(value);

		return user == null ? null : principal(users.get(user));
	}

	void forget(String user) {
		sessions.values().removeIf(s -> s.user().equals(user));
	}

	private Principal principal(Users.Account account) {
		if (account == null)
			return null;

		return new Principal(account.name(), account.admin(),
				     Set.copyOf(account.apps()));
	}
}
