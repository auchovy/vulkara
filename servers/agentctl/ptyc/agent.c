// SPDX-License-Identifier: MIT
/*
 * ptyctl 节点模式。
 *
 * ptyc 读取 register.conf（一行 ptyctl 地址），主动连上去，把主机名和已加载
 * 的策略报给 ptyctl，然后等待命令。每条命令在独立子进程里执行，输出按 OUT
 * 帧回传，结束时回 DONE；策略检查、语法、管道都复用 ptyc 自己的执行器。
 *
 * 协议是行文本加 base64 负载：控制字段用空格分隔，负载不会引入空格。
 * 这是内网管理通道，不做认证。
 */

#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>

#include "agent.h"
#include "policy.h"
#include "util.h"

#define AGENT_PORT "7717"
#define AGENT_MAX_LINE (4 * 1024 * 1024)

struct lines {
	char *buf;
	size_t len;
	size_t cap;
};

static volatile sig_atomic_t g_active_pid;

/*
 * ptyctl 断开或 ptyc 被终止时，子进程活在自己的进程组里，不会跟着死。
 * 这里先杀掉整组再退出，避免留下还在往管道里写的孤儿。
 */
static void on_signal(int sig)
{
	if (g_active_pid > 0)
		kill(-(pid_t)g_active_pid, SIGKILL);

	_exit(128 + sig);
}

/* ----------------------------------------------------------- 地址与连接 */

static char *read_target(const char *path)
{
	FILE *f;
	char *line = NULL;
	size_t cap = 0;
	char *target = NULL;

	f = fopen(path, "r");

	if (!f)
		die("cannot open %s: %s", path, strerror(errno));

	while (getline(&line, &cap, f) != -1) {
		char *p = line;
		char *end;

		while (*p == ' ' || *p == '\t')
			p++;

		if (*p == '#' || *p == '\n' || *p == '\0')
			continue;

		end = p + strlen(p);

		while (end > p && (end[-1] == '\n' || end[-1] == '\r' ||
				   end[-1] == ' ' || end[-1] == '\t'))
			end--;

		*end = '\0';
		target = xstrdup(p);
		break;
	}

	free(line);
	fclose(f);

	if (!target)
		die("%s: no ptyctl address", path);

	return target;
}

static void split_target(const char *target, char *host, size_t hostlen,
			 char *port, size_t portlen)
{
	const char *colon;

	snprintf(port, portlen, "%s", AGENT_PORT);

	if (target[0] == '[') {
		const char *end = strchr(target, ']');

		if (!end)
			die("register.conf: bad address: %s", target);

		snprintf(host, hostlen, "%.*s", (int)(end - target - 1),
			 target + 1);

		if (end[1] == ':')
			snprintf(port, portlen, "%s", end + 2);

		return;
	}

	colon = strrchr(target, ':');

	if (!colon || strchr(target, ':') != colon) {
		snprintf(host, hostlen, "%s", target);
		return;
	}

	snprintf(host, hostlen, "%.*s", (int)(colon - target), target);
	snprintf(port, portlen, "%s", colon + 1);
}

static int connect_target(const char *target)
{
	struct addrinfo hints;
	struct addrinfo *res;
	char host[256];
	char port[16];
	int fd = -1;
	int rc;

	split_target(target, host, sizeof(host), port, sizeof(port));

	memset(&hints, 0, sizeof(hints));
	hints.ai_family = AF_UNSPEC;
	hints.ai_socktype = SOCK_STREAM;

	rc = getaddrinfo(host, port, &hints, &res);

	if (rc != 0) {
		warnx("%s: %s", target, gai_strerror(rc));
		return -1;
	}

	for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
		fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);

		if (fd < 0)
			continue;

		if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) {
			fcntl(fd, F_SETFD, FD_CLOEXEC);
			break;
		}

		close(fd);
		fd = -1;
	}

	freeaddrinfo(res);

	return fd;
}

/* ------------------------------------------------------------- 行读写 */

static int send_all(int fd, const char *p, size_t n)
{
	while (n > 0) {
		ssize_t w = write(fd, p, n);

		if (w < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}

		p += w;
		n -= (size_t)w;
	}

	return 0;
}

/*
 * 成功返回 0，连接结束返回 -1，行过长返回 -2。调用者负责 free(*out)。
 * 剩余字节留在 l 里，命令执行期间继续读控制消息时不会丢半行。
 */
static int read_line(int fd, struct lines *l, char **out)
{
	for (;;) {
		char *nl = memchr(l->buf, '\n', l->len);

		if (nl) {
			size_t n = (size_t)(nl - l->buf);
			size_t rest;
			char *copy;

			if (n > 0 && l->buf[n - 1] == '\r')
				n--;

			copy = xstrndup(l->buf, n);
			rest = l->len - (size_t)(nl - l->buf) - 1;
			memmove(l->buf, nl + 1, rest);
			l->len = rest;
			*out = copy;

			return 0;
		}

		if (l->len >= AGENT_MAX_LINE)
			return -2;

		if (l->len == l->cap) {
			l->cap = l->cap ? l->cap * 2 : 4096;
			l->buf = xrealloc(l->buf, l->cap + 1);
		}

		ssize_t n = read(fd, l->buf + l->len, l->cap - l->len);

		if (n < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}

		if (n == 0)
			return -1;

		l->len += (size_t)n;
	}
}

/* --------------------------------------------------------------- base64 */

static const char b64_tab[] =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static char *b64_encode(const char *src, size_t n, size_t *out_len)
{
	const unsigned char *p = (const unsigned char *)src;
	size_t len = (n + 2) / 3 * 4;
	char *out = xmalloc(len + 1);
	char *q = out;

	for (; n >= 3; n -= 3, p += 3) {
		*q++ = b64_tab[p[0] >> 2];
		*q++ = b64_tab[((p[0] & 0x03) << 4) | (p[1] >> 4)];
		*q++ = b64_tab[((p[1] & 0x0f) << 2) | (p[2] >> 6)];
		*q++ = b64_tab[p[2] & 0x3f];
	}

	if (n == 1) {
		*q++ = b64_tab[p[0] >> 2];
		*q++ = b64_tab[(p[0] & 0x03) << 4];
		*q++ = '=';
		*q++ = '=';
	}

	if (n == 2) {
		*q++ = b64_tab[p[0] >> 2];
		*q++ = b64_tab[((p[0] & 0x03) << 4) | (p[1] >> 4)];
		*q++ = b64_tab[(p[1] & 0x0f) << 2];
		*q++ = '=';
	}

	*q = '\0';
	*out_len = (size_t)(q - out);

	return out;
}

static int b64_value(char c)
{
	if (c >= 'A' && c <= 'Z')
		return c - 'A';

	if (c >= 'a' && c <= 'z')
		return c - 'a' + 26;

	if (c >= '0' && c <= '9')
		return c - '0' + 52;

	if (c == '+')
		return 62;

	if (c == '/')
		return 63;

	return -1;
}

static char *b64_decode(const char *src, size_t *out_len)
{
	size_t n = strlen(src);
	char *out = xmalloc(n / 4 * 3 + 3);
	unsigned int acc = 0;
	int bits = 0;
	size_t len = 0;

	for (const char *p = src; *p; p++) {
		int v = b64_value(*p);

		if (v < 0) {
			if (*p == '=')
				break;

			free(out);
			return NULL;
		}

		acc = (acc << 6) | (unsigned int)v;
		bits += 6;

		if (bits >= 8) {
			bits -= 8;
			out[len++] = (char)((acc >> bits) & 0xff);
		}
	}

	*out_len = len;

	return out;
}

/* ------------------------------------------------------------- 帧发送 */

static int send_out(int fd, const char *id, const char *buf, size_t n)
{
	size_t enc_len = 0;
	char *enc = b64_encode(buf, n, &enc_len);
	struct strbuf s;
	int rc;

	str_init(&s);
	str_puts(&s, "OUT ");
	str_puts(&s, id);
	str_putc(&s, ' ');
	str_putn(&s, enc, enc_len);
	str_putc(&s, '\n');

	rc = send_all(fd, s.buf, s.len);

	free(s.buf);
	free(enc);

	return rc;
}

static int send_done(int fd, const char *id, int status)
{
	char num[16];
	struct strbuf s;
	int rc;

	snprintf(num, sizeof(num), "%d", status);
	str_init(&s);
	str_puts(&s, "DONE ");
	str_puts(&s, id);
	str_putc(&s, ' ');
	str_puts(&s, num);
	str_putc(&s, '\n');

	rc = send_all(fd, s.buf, s.len);
	free(s.buf);

	return rc;
}

/* --------------------------------------------------------------- 执行 */

/* 连接仍在时收到的控制消息。命令没跑完时，EXEC 不应出现。 */
static void handle_control(int fd, const char *line)
{
	if (strcmp(line, "PING") == 0)
		send_all(fd, "PONG\n", 5);
}

static int run_remote(int fd, struct lines *in, const char *id,
		      const char *src)
{
	int fds[2];
	pid_t pid;
	int st = 0;
	bool eof = false;
	bool lost = false;

	if (pipe(fds) != 0) {
		warnx("pipe: %s", strerror(errno));
		return -1;
	}

	pid = fork();

	if (pid < 0) {
		warnx("fork: %s", strerror(errno));
		close(fds[0]);
		close(fds[1]);
		return -1;
	}

	if (pid == 0) {
		int devnull;

		close(fds[0]);
		dup2(fds[1], STDOUT_FILENO);
		dup2(fds[1], STDERR_FILENO);

		if (fds[1] > STDERR_FILENO)
			close(fds[1]);

		close(fd);

		devnull = open("/dev/null", O_RDONLY);

		if (devnull >= 0) {
			dup2(devnull, STDIN_FILENO);
			close(devnull);
		}

		setpgid(0, 0);
		_exit(ptyc_exec(src) & 0xff);
	}

	close(fds[1]);
	setpgid(pid, pid);
	g_active_pid = pid;

	for (;;) {
		struct pollfd pfd[2];

		pfd[0].fd = eof ? -1 : fds[0];
		pfd[0].events = POLLIN;
		pfd[1].fd = fd;
		pfd[1].events = POLLIN;

		if (poll(pfd, 2, -1) < 0) {
			if (errno == EINTR)
				continue;

			lost = true;
			break;
		}

		if (pfd[1].revents & (POLLIN | POLLHUP | POLLERR)) {
			char *line = NULL;
			int rc = read_line(fd, in, &line);

			if (rc < 0) {
				lost = true;
				break;
			}

			handle_control(fd, line);
			free(line);
		}

		if (pfd[0].revents & (POLLIN | POLLHUP | POLLERR)) {
			char buf[4096];
			ssize_t n = read(fds[0], buf, sizeof(buf));

			if (n < 0) {
				if (errno == EINTR)
					continue;

				eof = true;
				break;
			}

			if (n == 0) {
				eof = true;
				break;
			}

			if (send_out(fd, id, buf, (size_t)n) != 0) {
				lost = true;
				break;
			}
		}
	}

	close(fds[0]);

	if (lost)
		kill(-pid, SIGKILL);

	while (waitpid(pid, &st, 0) < 0) {
		if (errno != EINTR)
			break;
	}

	g_active_pid = 0;

	if (lost)
		return -1;

	if (WIFEXITED(st))
		return WEXITSTATUS(st);

	if (WIFSIGNALED(st))
		return 128 + WTERMSIG(st);

	return 1;
}

static bool valid_id(const char *id)
{
	size_t n = strlen(id);

	if (n == 0 || n > 20)
		return false;

	for (const char *p = id; *p; p++)
		if (*p < '0' || *p > '9')
			return false;

	return true;
}

static bool handle_line(int fd, struct lines *in, char *line)
{
	char *save = NULL;
	char *verb = strtok_r(line, " ", &save);
	char *id;
	char *arg;
	char *src;
	size_t len = 0;
	int status;

	if (!verb)
		return true;

	if (strcmp(verb, "PING") == 0)
		return send_all(fd, "PONG\n", 5) == 0;

	if (strcmp(verb, "EXEC") != 0)
		return true;

	id = strtok_r(NULL, " ", &save);
	arg = strtok_r(NULL, " ", &save);

	if (!id || !arg || !valid_id(id))
		return true;

	src = b64_decode(arg, &len);

	if (!src)
		return true;

	status = run_remote(fd, in, id, src);
	free(src);

	if (status < 0)
		return false;

	return send_done(fd, id, status) == 0;
}

/* --------------------------------------------------------------- 注册 */

static char *policy_snapshot(void)
{
	struct strbuf s;

	str_init(&s);
	policy_text(&s);

	return str_take(&s);
}

static bool say_hello(int fd)
{
	char host[256];
	char *policy;
	size_t len = 0;
	char *eh;
	char *ep;
	struct strbuf s;
	int rc;

	if (gethostname(host, sizeof(host)) != 0)
		snprintf(host, sizeof(host), "unknown");

	host[sizeof(host) - 1] = '\0';

	policy = policy_snapshot();
	eh = b64_encode(host, strlen(host), &len);
	ep = b64_encode(policy, strlen(policy), &len);

	str_init(&s);
	str_puts(&s, "HELLO 1 ");
	str_puts(&s, eh);
	str_putc(&s, ' ');
	str_puts(&s, ep);
	str_putc(&s, '\n');

	rc = send_all(fd, s.buf, s.len);

	free(s.buf);
	free(eh);
	free(ep);
	free(policy);

	return rc == 0;
}

static void agent_loop(int fd)
{
	struct lines in = {0};

	if (!say_hello(fd)) {
		free(in.buf);
		return;
	}

	for (;;) {
		char *line = NULL;
		int rc = read_line(fd, &in, &line);

		if (rc < 0)
			break;

		bool alive = handle_line(fd, &in, line);

		free(line);

		if (!alive)
			break;
	}

	free(in.buf);
}

void agent_run(const char *path)
{
	struct sigaction sa;
	char *target = read_target(path);

	memset(&sa, 0, sizeof(sa));
	sa.sa_handler = on_signal;
	sigaction(SIGINT, &sa, NULL);
	sigaction(SIGTERM, &sa, NULL);
	sigaction(SIGHUP, &sa, NULL);

	for (;;) {
		int fd = connect_target(target);

		if (fd < 0) {
			warnx("cannot reach ptyctl at %s; retrying", target);
			sleep(2 + (unsigned)(getpid() % 5));
			continue;
		}

		warnx("registered with ptyctl at %s", target);
		agent_loop(fd);
		close(fd);
		warnx("lost ptyctl at %s; reconnecting", target);
		sleep(2 + (unsigned)(getpid() % 5));
	}
}
