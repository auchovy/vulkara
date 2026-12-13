// SPDX-License-Identifier: MIT
/*
 * ptyc —— 受策略约束的命令执行器，为每个子进程分配真实 PTY。
 *
 * 这个程序的重点不是转发 shell。若把整行交给 /bin/sh -c，白名单就是摆设：
 * `$(...)`、`env`、`sh -c`、`xargs` 之类都能直接穿透。所以语言由本程序自己
 * 拥有：词法、语法、展开、执行全部自己做，并在运行前按策略检查每条简单命令
 * 的 argv[0]——包括命令替换里出现的命令。
 *
 * 支持的语法：单词、'...' "..." \转义、$VAR、${VAR}、$?、$(...)、
 * `...`、; && || | < 2>&1，以及换行分隔。
 *
 * 刻意不支持：输出重定向（`>`、`>>`、`N>`）、单词拆分、通配、作业控制和
 * heredoc。禁止写文件，是因为白名单里的命令不能绕过策略落盘；不做单词拆分
 * 和通配，是为了让一个值永远不会悄悄变成另一个参数向量。
 */

#if !defined(__APPLE__)
#define _GNU_SOURCE 1
#endif

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>
#include <unistd.h>

#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>

#if defined(__APPLE__)
#include <util.h>
#else
#include <pty.h>
#endif

#include "argparse.h"
#include "readline.h"

extern char **environ;

/* ------------------------------------------------------------------ 工具 */

static void die(const char *fmt, ...)
	__attribute__((noreturn, format(printf, 1, 2)));

static void die(const char *fmt, ...)
{
	va_list ap;

	va_start(ap, fmt);

	fputs("ptyc: ", stderr);
	vfprintf(stderr, fmt, ap);
	fputc('\n', stderr);

	va_end(ap);
	exit(2);
}

static void warnx(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

static void warnx(const char *fmt, ...)
{
	va_list ap;

	va_start(ap, fmt);

	fputs("ptyc: ", stderr);
	vfprintf(stderr, fmt, ap);
	fputc('\n', stderr);

	va_end(ap);
}

static void *xmalloc(size_t n)
{
	void *p = malloc(n ? n : 1);

	if (!p)
		die("out of memory");

	return p;
}

static void *xrealloc(void *p, size_t n)
{
	void *q = realloc(p, n ? n : 1);

	if (!q)
		die("out of memory");

	return q;
}

static char *xstrndup(const char *s, size_t n)
{
	char *p = xmalloc(n + 1);

	memcpy(p, s, n);
	p[n] = '\0';

	return p;
}

static char *xstrdup(const char *s)
{
	return xstrndup(s, strlen(s));
}

struct strbuf {
	char *buf;
	size_t len, cap;
};

static void str_init(struct strbuf *s)
{
	s->cap = 32;
	s->buf = xmalloc(s->cap);
	s->buf[0] = '\0';
	s->len = 0;
}

static void str_reserve(struct strbuf *s, size_t extra)
{
	if (s->len + extra + 1 <= s->cap)
		return;

	while (s->cap < s->len + extra + 1)
		s->cap *= 2;

	s->buf = xrealloc(s->buf, s->cap);
}

static void str_putc(struct strbuf *s, char c)
{
	str_reserve(s, 1);
	s->buf[s->len++] = c;
	s->buf[s->len] = '\0';
}

static void str_putn(struct strbuf *s, const char *p, size_t n)
{
	str_reserve(s, n);
	memcpy(s->buf + s->len, p, n);
	s->len += n;
	s->buf[s->len] = '\0';
}

static void str_puts(struct strbuf *s, const char *p)
{
	str_putn(s, p, strlen(p));
}

static char *str_take(struct strbuf *s)
{
	char *out = s->buf;

	s->buf = NULL;
	s->len = s->cap = 0;

	return out;
}

static void write_all(int fd, const char *p, size_t n)
{
	while (n > 0) {
		ssize_t w = write(fd, p, n);

		if (w < 0) {
			if (errno == EINTR)
				continue;
			return;
		}

		p += w;
		n -= (size_t)w;
	}
}

/* ---------------------------------------------------------------- 策略 */

struct policy_rule {
	char *name;
	char **deny;
	size_t ndeny;
};

static struct policy_rule *g_policy;
static size_t g_policy_n;

static struct policy_rule *policy_find(const char *name)
{
	for (size_t i = 0; i < g_policy_n; i++)
		if (strcmp(g_policy[i].name, name) == 0)
			return &g_policy[i];

	return NULL;
}

static struct policy_rule *policy_add(const char *name)
{
	struct policy_rule *rule;

	g_policy = xrealloc(g_policy, sizeof(*g_policy) * (g_policy_n + 1));
	rule = &g_policy[g_policy_n++];
	*rule = (struct policy_rule){.name = xstrdup(name)};

	return rule;
}

/* 读一行里的 flag，到行尾或注释为止。 */
static void parse_flags(struct policy_rule *rule, char *p)
{
	char *end;

	for (;;) {
		while (*p == ' ' || *p == '\t')
			p++;

		if (*p == '#' || *p == '\n' || *p == '\0')
			break;

		end = p;
		while (*end && *end != '\n' && *end != ' ' && *end != '\t')
			end++;

		if (end - p < 2 || *p != '-')
			die("policy: expected a flag, got '%.*s'",
			    (int)(end - p),
			    p);

		rule->deny = xrealloc(rule->deny,
				      sizeof(char *) * (rule->ndeny + 1));
		rule->deny[rule->ndeny++] = xstrndup(p, (size_t)(end - p));

		p = end;
	}
}

static void load_policy(const char *path)
{
	FILE *f = fopen(path, "r");
	struct policy_rule *rule = NULL;

	if (!f)
		die("cannot open policy %s: %s", path, strerror(errno));

	char *line = NULL;
	size_t cap = 0;

	while (getline(&line, &cap, f) != -1) {
		char *p = line;
		char *end;

		while (*p == ' ' || *p == '\t')
			p++;

		if (*p == '#' || *p == '\n' || *p == '\0')
			continue;

		/* 以 - 开头的行是上一条命令的 flag 续行。 */
		if (*p == '-') {
			if (!rule)
				die("policy: flag before any command: %.*s",
				    (int)strcspn(p, "\n"),
				    p);

			parse_flags(rule, p);
			continue;
		}

		end = p;
		while (*end && *end != '\n' && *end != ' ' && *end != '\t')
			end++;

		char saved = *end;

		*end = '\0';

		rule = policy_find(p);
		if (!rule)
			rule = policy_add(p);

		*end = saved;
		parse_flags(rule, end);
	}

	free(line);
	fclose(f);

	if (g_policy_n == 0)
		die("policy %s is empty; refusing to run anything", path);
}

/*
 * 策略里的 flag 按 getopt 的视角匹配实参，取值偏保守：短选项同时匹配粘连
 * 值（-oFILE）和捆绑形式（-ro）；长选项同时匹配等号形式和唯一前缀。
 * `--` 之后的参数不是选项，不检查。
 */
static bool flag_matches(const char *rule, const char *arg)
{
	size_t len = strlen(rule);

	if (rule[1] == '-') {
		const char *eq = strchr(arg, '=');
		size_t alen = eq ? (size_t)(eq - arg) : strlen(arg);

		/* getopt_long 接受长选项的唯一前缀。 */
		return alen > 2 && alen <= len && strncmp(arg, rule, alen) == 0;
	}

	if (rule[2] == '\0') {
		if (strncmp(arg, rule, 2) == 0)
			return true;

		if (arg[0] == '-' && arg[1] != '-')
			for (const char *p = arg + 1; *p; p++)
				if (*p == rule[1])
					return true;

		return false;
	}

	return strncmp(arg, rule, len) == 0 &&
	       (arg[len] == '\0' || arg[len] == '=');
}

static bool policy_allows(const char *name)
{
	return policy_find(name) != NULL;
}

/* 返回命中的策略 flag；argv 可接受时返回 NULL。 */
static const char *
policy_denied_flag(const char *name, char *const argv[], int start)
{
	struct policy_rule *rule = policy_find(name);

	if (!rule)
		return NULL;

	for (int i = start + 1; argv[i]; i++) {
		if (strcmp(argv[i], "--") == 0)
			break;

		for (size_t j = 0; j < rule->ndeny; j++)
			if (flag_matches(rule->deny[j], argv[i]))
				return rule->deny[j];
	}

	return NULL;
}

/*
 * 补全基于单词，而不是语法树。按词法器相同的分隔符切分当前行，光标所在的
 * 单词要么是命令，要么是参数。命令词从策略里取；参数按路径补全，cd 例外，
 * 只补目录。
 *
 * 路径候选来自真实的目录项；目录以 '/' 结尾，再按一次 Tab 就能进去。词法器
 * 会特殊处理的字符用反斜杠转义。`~` 在这里不展开，因为词法器也不展开它；
 * 补全同样不会看引号内部。
 */
static bool is_word_sep(char c)
{
	if (!c)
		return true;

	return isspace((unsigned char)c) || strchr(";|&<>()", c) != NULL;
}

/* 复制一段切片并去掉反斜杠，与词法器的转义规则一致。 */
static char *unescape(const char *s, size_t len)
{
	char *out = xmalloc(len + 1);
	size_t n = 0;

	for (size_t i = 0; i < len; i++) {
		if (s[i] == '\\' && i + 1 < len)
			i++;

		out[n++] = s[i];
	}

	out[n] = '\0';

	return out;
}

static bool needs_escape(char c)
{
	return c == ' ' || c == '\t' || c == '\\' || c == '\'' || c == '"' ||
	       c == '$' || c == '`' || c == ';' || c == '&' || c == '|' ||
	       c == '<' || c == '>' || c == '(' || c == ')' || c == '#';
}

static void put_escaped(struct strbuf *s, const char *name)
{
	for (; *name; name++) {
		if (needs_escape(*name))
			str_putc(s, '\\');

		str_putc(s, *name);
	}
}

static bool printable_name(const char *name)
{
	for (; *name; name++) {
		unsigned char c = (unsigned char)*name;

		if (c < 0x20 || c == 0x7f)
			return false;
	}

	return true;
}

static int cmp_str(const void *a, const void *b)
{
	return strcmp(*(char *const *)a, *(char *const *)b);
}

static char **complete_policy(void)
{
	char **out = xmalloc(sizeof(*out) * (g_policy_n + 1));
	size_t n = 0;

	for (size_t i = 0; i < g_policy_n; i++)
		out[n++] = xstrdup(g_policy[i].name);

	out[n] = NULL;

	return out;
}

static char **complete_path(const char *word, bool dirs_only)
{
	const char *slash = strrchr(word, '/');
	size_t dirlen = slash ? (size_t)(slash - word) + 1 : 0;
	const char *base = word + dirlen;
	char *dir = unescape(word, dirlen);
	char *prefix = unescape(base, strlen(base));
	size_t prefix_len = strlen(prefix);
	size_t cap = 16;
	char **out;
	size_t n = 0;
	DIR *d;
	struct dirent *de;

	if (!*dir) {
		free(dir);
		dir = xstrdup("./");
	}

	d = opendir(dir);
	if (!d) {
		free(dir);
		free(prefix);
		return NULL;
	}

	out = xmalloc(sizeof(*out) * cap);

	while ((de = readdir(d)) != NULL) {
		struct strbuf full;
		struct strbuf cand;
		struct stat st;
		const char *name = de->d_name;
		bool is_dir;

		if (name[0] == '.' && prefix[0] != '.')
			continue;

		if (strncmp(name, prefix, prefix_len) != 0)
			continue;

		if (!printable_name(name))
			continue;

		str_init(&full);
		str_puts(&full, dir);
		str_puts(&full, name);
		is_dir = stat(full.buf, &st) == 0 && S_ISDIR(st.st_mode);
		free(full.buf);

		if (dirs_only && !is_dir)
			continue;

		str_init(&cand);
		str_putn(&cand, word, dirlen);
		put_escaped(&cand, name);

		if (is_dir)
			str_putc(&cand, '/');

		if (n + 1 >= cap) {
			cap *= 2;
			out = xrealloc(out, sizeof(*out) * cap);
		}

		out[n++] = cand.buf;
	}

	closedir(d);
	free(dir);
	free(prefix);

	if (n == 0) {
		free(out);
		return NULL;
	}

	qsort(out, n, sizeof(*out), cmp_str);
	out[n] = NULL;

	return out;
}

static bool command_is(const char *line, int start, const char *name)
{
	size_t len = strlen(name);

	if (strncmp(line + start, name, len) != 0)
		return false;

	return is_word_sep(line[start + len]);
}

static char **complete_command(const char *line, int cursor)
{
	char **cands;
	char *word;
	int start = cursor;
	int cmd;
	int prev;
	bool at_command;

	while (start > 0 && !is_word_sep(line[start - 1]))
		start--;

	/* `>` 会被词法器拒绝，不要给出写入目标。 */
	prev = start;

	while (prev > 0 && isspace((unsigned char)line[prev - 1]))
		prev--;

	if (prev > 0 && line[prev - 1] == '>')
		return NULL;

	/* 当前单词所属简单命令的起点。 */
	cmd = start;

	while (cmd > 0 && !strchr(";|&(", line[cmd - 1]))
		cmd--;

	while (isspace((unsigned char)line[cmd]))
		cmd++;

	at_command = cmd == start;

	if (at_command)
		return complete_policy();

	word = xstrndup(line + start, (size_t)(cursor - start));
	cands = complete_path(word, command_is(line, cmd, "cd"));
	free(word);

	return cands;
}

/*
 * 命令在固定 PATH 中查找，argv[0] 不允许带斜杠。否则 `./ls` 或 `/tmp/ls`
 * 就能用一个木马绕过按名字的白名单。PTYC_PATH 可以扩大搜索范围，但其中
 * 每个目录都必须对提供命令的人不可写。
 */
static const char *exec_path(void)
{
	const char *p = getenv("PTYC_PATH");

	return p && *p ? p : "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
}

static void
exec_command(const char *name, char *const argv[], char *const envp[])
{
	if (strchr(name, '/')) {
		warnx("denied: command paths are not allowed: %s", name);
		_exit(126);
	}

	char *path = xstrdup(exec_path());
	char *save = NULL;

	for (char *dir = strtok_r(path, ":", &save); dir;
	     dir = strtok_r(NULL, ":", &save)) {
		struct strbuf candidate;

		str_init(&candidate);
		str_puts(&candidate, dir);
		str_putc(&candidate, '/');
		str_puts(&candidate, name);
		execve(candidate.buf, argv, envp);
	}

	warnx("cannot execute %s: %s", name, strerror(errno));
	_exit(127);
}

/* ----------------------------------------------------------------- 词法 */

enum token_kind {
	T_EOF,
	T_NEWLINE,
	T_WORD,
	T_SEMI,
	T_AND,
	T_OR,
	T_PIPE,
	T_REDIR_OUT,
	T_REDIR_APPEND,
	T_REDIR_IN,
	T_REDIR_DUP_OUT,
	T_REDIR_DUP_IN,
};

struct token {
	enum token_kind kind;
	char *text; /* T_WORD 的内容，由本结构拥有 */
	int fd;	    /* 重定向 fd，未指定时为 -1 */
};

struct lexer {
	const char *src;
	const char *p;
	struct token tok;
};

static const char *skip_squote(const char *p)
{
	const char *q = strchr(p, '\'');

	return q ? q + 1 : NULL;
}

static const char *skip_paren(const char *p);
static const char *skip_backtick(const char *p);

static const char *skip_dquote(const char *p)
{
	while (*p) {
		if (*p == '\\') {
			p += p[1] ? 2 : 1;
			continue;
		}

		if (*p == '"')
			return p + 1;

		if (*p == '$' && p[1] == '(') {
			p = skip_paren(p + 2);
			if (!p)
				return NULL;
			continue;
		}

		if (*p == '`') {
			p = skip_backtick(p + 1);
			if (!p)
				return NULL;
			continue;
		}

		p++;
	}

	return NULL;
}

static const char *skip_paren(const char *p)
{
	int depth = 1;

	while (*p) {
		if (*p == '\\') {
			p += p[1] ? 2 : 1;
			continue;
		}

		if (*p == '\'') {
			p = skip_squote(p + 1);
			if (!p)
				return NULL;
			continue;
		}

		if (*p == '"') {
			p = skip_dquote(p + 1);
			if (!p)
				return NULL;
			continue;
		}

		if (*p == '`') {
			p = skip_backtick(p + 1);
			if (!p)
				return NULL;
			continue;
		}

		if (*p == '(')
			depth++;

		if (*p == ')') {
			if (--depth == 0)
				return p + 1;
		}

		p++;
	}

	return NULL;
}

static const char *skip_backtick(const char *p)
{
	while (*p) {
		if (*p == '\\') {
			p += p[1] ? 2 : 1;
			continue;
		}

		if (*p == '`')
			return p + 1;

		p++;
	}

	return NULL;
}

static const struct {
	const char *text;
	enum token_kind kind;
} lex_ops[] = {
	{"&&", T_AND},
	{"||", T_OR},
	{">>", T_REDIR_APPEND},
	{">&", T_REDIR_DUP_OUT},
	{"<&", T_REDIR_DUP_IN},
	{";", T_SEMI},
	{"|", T_PIPE},
	{">", T_REDIR_OUT},
	{"<", T_REDIR_IN},
	{NULL, T_EOF},
};

static bool lex_operator(const char *p, enum token_kind *kind, size_t *len)
{
	for (size_t i = 0; lex_ops[i].text; i++) {
		size_t n = strlen(lex_ops[i].text);

		if (strncmp(p, lex_ops[i].text, n) != 0)
			continue;

		*kind = lex_ops[i].kind;
		*len = n;
		return true;
	}

	if (*p != '&')
		return false;

	warnx("background jobs are not supported");
	*kind = T_SEMI;
	*len = 1;
	return true;
}

static void lex_next(struct lexer *l)
{
	const char *p = l->p;

	for (;;) {
		while (*p == ' ' || *p == '\t' || *p == '\r')
			p++;

		if (*p == '\\' && p[1] == '\n') {
			p += 2;
			continue;
		}

		break;
	}

	if (*p == '#') {
		while (*p && *p != '\n')
			p++;
	}

	if (*p == '\n') {
		l->tok = (struct token){.kind = T_NEWLINE, .fd = -1};
		l->p = p + 1;
		return;
	}

	if (!*p) {
		l->tok = (struct token){.kind = T_EOF, .fd = -1};
		l->p = p;
		return;
	}

	int fd = -1;

	if (isdigit((unsigned char)*p)) {
		const char *q = p;

		while (isdigit((unsigned char)*q))
			q++;

		if (*q == '>' || *q == '<') {
			fd = atoi(p);
			p = q;
		}
	}

	enum token_kind kind;
	size_t len;

	if (lex_operator(p, &kind, &len)) {
		if (fd >= 0 && kind != T_REDIR_OUT && kind != T_REDIR_APPEND &&
		    kind != T_REDIR_IN && kind != T_REDIR_DUP_OUT &&
		    kind != T_REDIR_DUP_IN) {
			die("unexpected %d before operator", fd);
		}

		/*
		 * 白名单里的命令不能绕过策略写文件，因此文件输出不属于这门
		 * 语言。描述符复制仍然保留：2>&1 不写任何文件。
		 */
		if (kind == T_REDIR_OUT || kind == T_REDIR_APPEND)
			die("output redirection is disabled");

		l->tok = (struct token){.kind = kind, .fd = fd};
		l->p = p + len;
		return;
	}

	/* 单词：跨过引号、转义和命令替换扫描 */
	const char *start = p;

	while (*p) {
		unsigned char c = (unsigned char)*p;

		if (c == ' ' || c == '\t' || c == '\r' || c == '\n')
			break;

		if (c == ';' || c == '&' || c == '|' || c == '<' || c == '>' ||
		    c == '(' || c == ')')
			break;

		if (c == '\\') {
			p += p[1] ? 2 : 1;
			continue;
		}

		if (c == '\'') {
			p = skip_squote(p + 1);
			if (!p)
				die("unterminated single quote");
			continue;
		}

		if (c == '"') {
			p = skip_dquote(p + 1);
			if (!p)
				die("unterminated double quote");
			continue;
		}

		if (c == '$' && p[1] == '(') {
			p = skip_paren(p + 2);
			if (!p)
				die("unterminated command substitution");
			continue;
		}

		if (c == '`') {
			p = skip_backtick(p + 1);
			if (!p)
				die("unterminated backquote");
			continue;
		}

		p++;
	}

	l->tok = (struct token){.kind = T_WORD,
				.text = xstrndup(start, (size_t)(p - start)),
				.fd = -1};
	l->p = p;
}

static void lex_skip_newlines(struct lexer *l)
{
	while (l->tok.kind == T_NEWLINE)
		lex_next(l);
}

/* ------------------------------------------------------------------ 语法树 */

struct redir {
	int fd;
	enum token_kind op;
	char *target;
};

struct command {
	char **argv;
	int argc;
	struct redir *redirs;
	int nredirs;
};

enum connector { CONN_ALWAYS, CONN_AND, CONN_OR };

struct pipeline {
	struct command *cmds;
	int ncmds;
	int conn;
};

struct list {
	struct pipeline *items;
	int n;
};

static void parse_pipeline(struct lexer *l, int conn, struct list *lst)
{
	struct pipeline pl = {.conn = conn};

	for (;;) {
		struct command cmd = {0};

		while (l->tok.kind == T_WORD || l->tok.kind == T_REDIR_OUT ||
		       l->tok.kind == T_REDIR_APPEND ||
		       l->tok.kind == T_REDIR_IN ||
		       l->tok.kind == T_REDIR_DUP_OUT ||
		       l->tok.kind == T_REDIR_DUP_IN) {
			if (l->tok.kind == T_WORD) {
				cmd.argv = xrealloc(
					cmd.argv,
					sizeof(char *) *
						(size_t)(cmd.argc + 1));
				cmd.argv[cmd.argc++] = l->tok.text;
				lex_next(l);
				continue;
			}

			struct token op = l->tok;
			int fd = op.fd;

			if (fd < 0)
				fd = (op.kind == T_REDIR_IN ||
				      op.kind == T_REDIR_DUP_IN)
					     ? 0
					     : 1;

			lex_next(l);

			if (l->tok.kind != T_WORD)
				die("redirection is missing a target");

			cmd.redirs =
				xrealloc(cmd.redirs,
					 sizeof(struct redir) *
						 (size_t)(cmd.nredirs + 1));
			cmd.redirs[cmd.nredirs++] = (struct redir){
				.fd = fd, .op = op.kind, .target = l->tok.text};
			lex_next(l);
		}

		cmd.argv = xrealloc(cmd.argv,
				    sizeof(char *) * (size_t)(cmd.argc + 1));
		cmd.argv[cmd.argc] = NULL;

		pl.cmds = xrealloc(pl.cmds,
				   sizeof(struct command) *
					   (size_t)(pl.ncmds + 1));
		pl.cmds[pl.ncmds++] = cmd;

		if (l->tok.kind != T_PIPE)
			break;

		lex_next(l);
		lex_skip_newlines(l);
	}

	lst->items = xrealloc(lst->items,
			      sizeof(struct pipeline) * (size_t)(lst->n + 1));
	lst->items[lst->n++] = pl;
}

static struct list parse(const char *src)
{
	struct list lst = {0};
	struct lexer l = {.src = src, .p = src};
	int conn = CONN_ALWAYS;

	lex_next(&l);

	while (l.tok.kind != T_EOF) {
		if (l.tok.kind == T_NEWLINE || l.tok.kind == T_SEMI) {
			conn = CONN_ALWAYS;
			lex_next(&l);
			continue;
		}

		if (l.tok.kind == T_AND || l.tok.kind == T_OR)
			die("unexpected operator");

		parse_pipeline(&l, conn, &lst);
		conn = CONN_ALWAYS;

		if (l.tok.kind == T_AND) {
			conn = CONN_AND;
			lex_next(&l);
			lex_skip_newlines(&l);
			continue;
		}

		if (l.tok.kind == T_OR) {
			conn = CONN_OR;
			lex_next(&l);
			lex_skip_newlines(&l);
			continue;
		}

		if (l.tok.kind == T_SEMI || l.tok.kind == T_NEWLINE) {
			lex_next(&l);
			continue;
		}

		if (l.tok.kind != T_EOF)
			die("unexpected token");
	}

	return lst;
}

/* -------------------------------------------------------------- 展开 */

struct shell_var {
	struct shell_var *next;
	char *name;
	char *value;
};

static struct shell_var *g_vars;

static const char *var_get(const char *name)
{
	struct shell_var *v;

	for (v = g_vars; v; v = v->next)
		if (strcmp(v->name, name) == 0)
			return v->value;

	return getenv(name);
}

static void var_set(const char *name, const char *value)
{
	struct shell_var *v;

	for (v = g_vars; v; v = v->next) {
		if (strcmp(v->name, name) == 0) {
			free(v->value);
			v->value = xstrdup(value);
			return;
		}
	}

	v = xmalloc(sizeof(*v));
	v->name = xstrdup(name);
	v->value = xstrdup(value);
	v->next = g_vars;
	g_vars = v;
}

static int g_last_status;
static int g_depth;

static int run_source(const char *src, bool child_mode);

static char *capture_command(const char *src)
{
	if (++g_depth > 32)
		die("command substitution nested too deeply");

	int fds[2];

	if (pipe(fds) != 0)
		die("pipe: %s", strerror(errno));

	pid_t pid = fork();

	if (pid < 0)
		die("fork: %s", strerror(errno));

	if (pid == 0) {
		close(fds[0]);
		dup2(fds[1], STDOUT_FILENO);
		close(fds[1]);

		int rc = run_source(src, true);

		_exit(rc);
	}

	close(fds[1]);

	struct strbuf out;
	char buf[4096];

	str_init(&out);

	for (;;) {
		ssize_t n = read(fds[0], buf, sizeof(buf));

		if (n < 0) {
			if (errno == EINTR)
				continue;
			break;
		}

		if (n == 0)
			break;

		str_putn(&out, buf, (size_t)n);
	}

	close(fds[0]);

	int st;

	while (waitpid(pid, &st, 0) < 0 && errno == EINTR)
		continue;

	while (out.len > 0 && out.buf[out.len - 1] == '\n')
		out.buf[--out.len] = '\0';

	g_depth--;

	return str_take(&out);
}

static char *unescape_backtick(const char *s)
{
	struct strbuf out;

	str_init(&out);

	while (*s) {
		if (*s == '\\' &&
		    (s[1] == '`' || s[1] == '\\' || s[1] == '$')) {
			str_putc(&out, s[1]);
			s += 2;
			continue;
		}

		str_putc(&out, *s++);
	}

	return str_take(&out);
}

static char *expand_word(const char *raw)
{
	struct strbuf out;
	bool in_single = false, in_double = false;
	const char *p = raw;

	str_init(&out);

	while (*p) {
		char c = *p;

		if (in_single) {
			if (c == '\'') {
				in_single = false;
				p++;
				continue;
			}

			str_putc(&out, c);
			p++;
			continue;
		}

		if (c == '\\') {
			if (in_double) {
				char n = p[1];

				if (n == '$' || n == '"' || n == '\\' ||
				    n == '`' || n == '\n') {
					if (n != '\n')
						str_putc(&out, n);
					p += 2;
					continue;
				}

				str_putc(&out, c);
				p++;
				continue;
			}

			if (p[1]) {
				str_putc(&out, p[1]);
				p += 2;
				continue;
			}

			p++;
			continue;
		}

		if (c == '\'' && !in_double) {
			in_single = true;
			p++;
			continue;
		}

		if (c == '"') {
			in_double = !in_double;
			p++;
			continue;
		}

		if (c == '$') {
			if (p[1] == '(') {
				const char *end = skip_paren(p + 2);

				if (!end)
					die("unterminated command substitution");

				char *inner = xstrndup(
					p + 2, (size_t)(end - 1 - (p + 2)));
				char *repl = capture_command(inner);

				str_puts(&out, repl);
				free(repl);
				free(inner);
				p = end;
				continue;
			}

			if (p[1] == '{') {
				const char *end = strchr(p + 2, '}');

				if (!end)
					die("unterminated ${...}");

				char *name = xstrndup(p + 2,
						      (size_t)(end - (p + 2)));
				const char *val = var_get(name);

				if (val)
					str_puts(&out, val);
				free(name);
				p = end + 1;
				continue;
			}

			if (p[1] == '?') {
				char num[16];

				snprintf(num, sizeof(num), "%d", g_last_status);
				str_puts(&out, num);
				p += 2;
				continue;
			}

			if (p[1] == '$') {
				char num[16];

				snprintf(num, sizeof(num), "%d", (int)getpid());
				str_puts(&out, num);
				p += 2;
				continue;
			}

			if (isalpha((unsigned char)p[1]) || p[1] == '_') {
				const char *q = p + 1;

				while (isalnum((unsigned char)*q) || *q == '_')
					q++;

				char *name =
					xstrndup(p + 1, (size_t)(q - (p + 1)));
				const char *val = var_get(name);

				if (val)
					str_puts(&out, val);
				free(name);
				p = q;
				continue;
			}

			str_putc(&out, '$');
			p++;
			continue;
		}

		if (c == '`') {
			const char *end = skip_backtick(p + 1);

			if (!end)
				die("unterminated backquote");

			char *inner =
				xstrndup(p + 1, (size_t)(end - 1 - (p + 1)));
			char *unescaped = unescape_backtick(inner);
			char *repl = capture_command(unescaped);

			str_puts(&out, repl);
			free(repl);
			free(unescaped);
			free(inner);
			p = end;
			continue;
		}

		str_putc(&out, c);
		p++;
	}

	if (in_single || in_double)
		die("unterminated quote");

	return str_take(&out);
}

static bool is_assignment(const char *s)
{
	const char *eq = strchr(s, '=');

	if (!eq || eq == s)
		return false;

	if (isdigit((unsigned char)s[0]))
		return false;

	for (const char *p = s; p < eq; p++)
		if (!(isalnum((unsigned char)*p) || *p == '_'))
			return false;

	return true;
}

static void run_assignment(const char *assign)
{
	const char *eq = strchr(assign, '=');
	char *name;

	if (!eq)
		return;
	name = xstrndup(assign, (size_t)(eq - assign));
	var_set(name, eq + 1);
	free(name);
}

struct expanded {
	char **argv;
	int argc;
	struct redir *redirs;
	int nredirs;
};

static void expand_cmd(struct command *cmd, struct expanded *ex)
{
	ex->argv = xmalloc(sizeof(char *) * (size_t)(cmd->argc + 1));

	for (int i = 0; i < cmd->argc; i++)
		ex->argv[i] = expand_word(cmd->argv[i]);

	ex->argv[cmd->argc] = NULL;
	ex->argc = cmd->argc;

	ex->redirs = xmalloc(sizeof(struct redir) *
			     (size_t)(cmd->nredirs ? cmd->nredirs : 1));

	for (int i = 0; i < cmd->nredirs; i++) {
		ex->redirs[i] = cmd->redirs[i];
		ex->redirs[i].target = expand_word(cmd->redirs[i].target);
	}

	ex->nredirs = cmd->nredirs;
}

static bool has_redir(const struct expanded *ex, int fd)
{
	for (int i = 0; i < ex->nredirs; i++)
		if (ex->redirs[i].fd == fd)
			return true;

	return false;
}

/* -------------------------------------------------------------- 执行 */

static void set_pty_termios(int slave)
{
	struct termios t;

	if (tcgetattr(slave, &t) != 0)
		return;

	t.c_lflag &= ~(ECHO);
	t.c_oflag &= ~(ONLCR);
	tcsetattr(slave, TCSANOW, &t);
}

static pid_t open_pty(int *master_out)
{
	int master, slave;
	struct winsize ws;
	struct winsize cur;

	memset(&ws, 0, sizeof(ws));
	ws.ws_row = 24;
	ws.ws_col = 80;

	if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &cur) == 0 && cur.ws_row &&
	    cur.ws_col)
		ws = cur;

	if (openpty(&master, &slave, NULL, NULL, &ws) != 0)
		die("openpty: %s", strerror(errno));

	set_pty_termios(slave);
	*master_out = master;

	return slave;
}

/* 0 = 自动，1 = 总是（默认），2 = 从不 */
static int g_pty_mode = 1;

static bool want_pty(bool child_mode)
{
	if (child_mode)
		return false;

	if (g_pty_mode == 2)
		return false;

	if (g_pty_mode == 1)
		return true;

	return isatty(STDOUT_FILENO);
}

static void apply_redirs(const struct expanded *ex)
{
	for (int i = 0; i < ex->nredirs; i++) {
		const struct redir *r = &ex->redirs[i];

		if (r->op == T_REDIR_IN || r->op == T_REDIR_OUT ||
		    r->op == T_REDIR_APPEND) {
			int flags = O_WRONLY | O_CREAT;
			int fd;

			if (r->op == T_REDIR_IN)
				flags = O_RDONLY;

			if (r->op == T_REDIR_OUT)
				flags |= O_TRUNC;

			if (r->op == T_REDIR_APPEND)
				flags |= O_APPEND;

			fd = open(r->target, flags, 0666);

			if (fd < 0) {
				warnx("cannot open %s: %s",
				      r->target,
				      strerror(errno));
				_exit(1);
			}

			if (dup2(fd, r->fd) < 0)
				_exit(1);

			close(fd);
			continue;
		}

		if (strcmp(r->target, "-") == 0) {
			close(r->fd);
			continue;
		}

		char *end = NULL;
		long src = strtol(r->target, &end, 10);

		if (!end || *end != '\0' || src < 0 || src > 255) {
			warnx("invalid file descriptor: %s", r->target);
			_exit(1);
		}

		if (dup2((int)src, r->fd) < 0)
			_exit(1);
	}
}

static char *g_oldpwd;

/*
 * cd 必须改 ptyc 自己的目录。交给子进程执行只会改子进程，`cd / && ls -l`
 * 里的 ls 看到的还是原目录。它因此只在父进程里跑：不参与管道，也不接受
 * 重定向——那两者都没有一条命令可用的语义。
 *
 * 前面的 FOO=bar 前缀被忽略。cd 是普通内建，赋值本就只作用于这一次调用。
 */
static int run_cd(char *const argv[], int argc)
{
	const char *dir = argc > 1 ? argv[1] : getenv("HOME");
	char *prev;
	char *now;
	bool echo = false;

	if (argc > 2) {
		warnx("cd: too many arguments");
		return 1;
	}

	if (argc == 1 && (!dir || !*dir)) {
		warnx("cd: HOME is not set");
		return 1;
	}

	if (strcmp(dir, "-") == 0) {
		if (!g_oldpwd) {
			warnx("cd: OLDPWD is not set");
			return 1;
		}

		dir = g_oldpwd;
		echo = true;
	}

	prev = getcwd(NULL, 0);

	if (chdir(dir) != 0) {
		warnx("cd: %s: %s", dir, strerror(errno));
		free(prev);
		return 1;
	}

	now = getcwd(NULL, 0);

	if (now)
		setenv("PWD", now, 1);

	if (prev)
		setenv("OLDPWD", prev, 1);

	if (echo) {
		printf("%s\n", now ? now : dir);
		fflush(stdout);
	}

	free(g_oldpwd);
	g_oldpwd = prev;
	free(now);

	return 0;
}

static int exec_pipeline(struct pipeline *pl, bool child_mode)
{
	struct expanded *ex =
		xmalloc(sizeof(struct expanded) * (size_t)pl->ncmds);

	/* 启动任何进程之前先把整条管道展开并检查完，避免被拒绝的后半段
	 * 留下半条正在运行的管道。
	 */
	for (int i = 0; i < pl->ncmds; i++) {
		expand_cmd(&pl->cmds[i], &ex[i]);

		int start = 0;

		while (start < ex[i].argc && is_assignment(ex[i].argv[start]))
			start++;

		if (ex[i].argc == 0) {
			warnx("denied: empty command");
			return 126;
		}

		if (start == ex[i].argc) {
			if (pl->ncmds != 1) {
				warnx("denied: assignments must stand alone");
				return 126;
			}

			for (int j = 0; j < start; j++)
				run_assignment(ex[i].argv[j]);

			return 0;
		}

		const char *name = ex[i].argv[start];

		if (strchr(name, '/')) {
			warnx("denied: command paths are not allowed: %s",
			      name);
			return 126;
		}

		if (!policy_allows(name)) {
			warnx("denied: '%s' is not in the policy", name);
			return 126;
		}

		const char *denied =
			policy_denied_flag(name, ex[i].argv, start);

		if (denied) {
			warnx("denied: '%s' does not take %s", name, denied);
			return 126;
		}

		if (strcmp(name, "cd") == 0) {
			if (pl->ncmds != 1 || ex[i].nredirs) {
				warnx("denied: 'cd' must stand alone");
				return 126;
			}

			return run_cd(&ex[i].argv[start], ex[i].argc - start);
		}
	}

	int n = pl->ncmds;
	pid_t *pids = xmalloc(sizeof(pid_t) * (size_t)n);

	bool use_pty = want_pty(child_mode);
	int master = -1;
	int slave = -1;
	int prev_read = -1;
	int status = 0;

	if (use_pty)
		slave = open_pty(&master);

	for (int i = 0; i < n; i++) {
		int pfd[2] = {-1, -1};

		if (i < n - 1 && pipe(pfd) != 0)
			die("pipe: %s", strerror(errno));

		pid_t pid = fork();

		if (pid < 0)
			die("fork: %s", strerror(errno));

		if (pid == 0) {
			bool binds_slave = use_pty && i == n - 1 &&
					   !has_redir(&ex[i], STDOUT_FILENO);
			int start = 0;

			setpgid(0, 0);

			if (i > 0) {
				if (dup2(prev_read, STDIN_FILENO) < 0)
					_exit(1);
			}

			if (i == 0 && !has_redir(&ex[i], STDIN_FILENO)) {
				int devnull = open("/dev/null", O_RDONLY);

				if (devnull >= 0) {
					dup2(devnull, STDIN_FILENO);
					close(devnull);
				}
			}

			if (prev_read >= 0)
				close(prev_read);

			if (i < n - 1) {
				if (dup2(pfd[1], STDOUT_FILENO) < 0)
					_exit(1);
				close(pfd[0]);
				close(pfd[1]);
			}

			if (binds_slave) {
				if (dup2(slave, STDOUT_FILENO) < 0)
					_exit(1);
			}

			/* 每个子进程里都要关掉 PTY 描述符。残留的 slave 会让
			 * master 永远等不到 EOF，残留的 master 则毫无意义。
			 */
			if (use_pty && slave >= 0)
				close(slave);

			if (use_pty && master >= 0)
				close(master);

			apply_redirs(&ex[i]);

			while (start < ex[i].argc &&
			       is_assignment(ex[i].argv[start])) {
				char *eq = strchr(ex[i].argv[start], '=');
				*eq = '\0';
				setenv(ex[i].argv[start], eq + 1, 1);
				start++;
			}

			/* 是 tty，但不支持颜色：纯文本输出，不带转义序列。
			 */
			setenv("TERM", "dumb", 1);
			setenv("NO_COLOR", "1", 1);

			exec_command(
				ex[i].argv[start], &ex[i].argv[start], environ);
		}

		setpgid(pid, pid);
		pids[i] = pid;

		if (prev_read >= 0)
			close(prev_read);
		prev_read = -1;

		if (i < n - 1) {
			close(pfd[1]);
			prev_read = pfd[0];
		}
	}

	if (prev_read >= 0)
		close(prev_read);

	if (use_pty) {
		char buf[4096];

		close(slave);

		for (;;) {
			ssize_t nr = read(master, buf, sizeof(buf));

			if (nr < 0) {
				if (errno == EINTR)
					continue;
				break;
			}

			if (nr == 0)
				break;

			write_all(STDOUT_FILENO, buf, (size_t)nr);
		}

		close(master);
	}

	for (int i = 0; i < n; i++) {
		int st;

		while (waitpid(pids[i], &st, 0) < 0) {
			if (errno != EINTR)
				break;
		}

		if (i == n - 1) {
			if (WIFEXITED(st))
				status = WEXITSTATUS(st);

			if (WIFSIGNALED(st))
				status = 128 + WTERMSIG(st);
		}
	}

	free(pids);

	return status;
}

static int run_source(const char *src, bool child_mode)
{
	struct list lst = parse(src);
	int status = 0;

	for (int i = 0; i < lst.n; i++) {
		struct pipeline *pl = &lst.items[i];

		if (pl->conn == CONN_AND && status != 0)
			continue;

		if (pl->conn == CONN_OR && status == 0)
			continue;

		status = exec_pipeline(pl, child_mode);
		g_last_status = status;
	}

	return status;
}

/* ------------------------------------------------------------------- 主程序 */

static void show_help(FILE *out)
{
	fprintf(out,
		"usage: ptyc [-c COMMAND] [--policy FILE] [--pty=auto|always|never]\n"
		"\n"
		"Runs COMMAND (or stdin) through a policy-gated mini-shell backed by a PTY.\n"
		"Only commands named in the policy file may run.  Commands inside $(...)\n"
		"and `...` are checked against the same policy.\n");
}

/* ---------------------------------------------------------------- 交互 */

/*
 * 将整行与内建命令名比较，忽略首尾空白；其他内容交给解析器。
 */
static bool line_equals(const char *line, const char *word)
{
	size_t n = strlen(word);

	while (isspace((unsigned char)*line))
		line++;

	if (strncmp(line, word, n) != 0)
		return false;

	for (line += n; *line; line++)
		if (!isspace((unsigned char)*line))
			return false;

	return true;
}

/*
 * 两个内建命令只在提示符下有效。-c 和管道输入直接进入 run_source()，
 * 那里的 `exit` 只是普通命令名，由策略决定放行还是拒绝。
 *
 * REPL 需要停止时返回 true。
 */
static bool repl_line(char *line)
{
	if (!*line)
		return false;

	add_history(line);

	if (line_equals(line, "exit"))
		return true;

	if (line_equals(line, "clear")) {
		if (isatty(STDOUT_FILENO))
			clear();

		return false;
	}

	run_source(line, false);
	return false;
}

int main(int argc, char **argv)
{
	struct argparse *ap;
	struct option *opt_cmd = NULL;
	struct option *opt_policy = NULL;
	struct option *opt_pty = NULL;
	struct option *opt_help = NULL;
	const char *command;
	const char *policy;
	const char *pty;

	ap = argparse_create("ptyc", "0.1");
	if (!ap)
		die("out of memory");

	/*
	 * 一行一个选项，比 clang-format 在关闭 BinPackArguments 后强制的
	 * 一参一行更好读。
	 */
	/* clang-format off */
	if (argparse_add1(ap, &opt_cmd, "c", NULL,
			  "run COMMAND instead of reading stdin",
			  "COMMAND", NULL, O_REQUIRED) != 0 ||
	    argparse_add1(ap, &opt_policy, NULL, "policy",
			  "command allow-list", "FILE", NULL,
			  O_REQUIRED) != 0 ||
	    argparse_add1(ap, &opt_pty, NULL, "pty",
			  "pty mode: auto, always, never", "MODE", NULL,
			  O_REQUIRED) != 0 ||
	    argparse_add0(ap, &opt_help, "h", "help", "show this help",
			  NULL, 0) != 0)
		die("cannot define options: %s", argparse_error(ap));
	/* clang-format on */

	if (argparse_run(ap, argc, argv) != 0) {
		warnx("%s", argparse_error(ap));
		show_help(stderr);
		return 2;
	}

	if (opt_help) {
		show_help(stdout);
		return 0;
	}

	if (argparse_count(ap) > 0) {
		warnx("unexpected argument: %s", argparse_val(ap, 0));
		show_help(stderr);
		return 2;
	}

	/* 选项值指向 argv，destroy 之后仍然有效。 */
	command = opt_cmd ? opt_cmd->sval : NULL;
	policy = opt_policy ? opt_policy->sval : getenv("PTYC_POLICY");
	pty = opt_pty ? opt_pty->sval : NULL;

	argparse_destroy(ap);

	if (!policy)
		policy = "policy.conf";

	if (pty) {
		g_pty_mode = -1;

		if (strcmp(pty, "auto") == 0)
			g_pty_mode = 0;

		if (strcmp(pty, "always") == 0)
			g_pty_mode = 1;

		if (strcmp(pty, "never") == 0)
			g_pty_mode = 2;

		if (g_pty_mode < 0)
			die("invalid --pty value: %s", pty);
	}

	load_policy(policy);

	signal(SIGPIPE, SIG_IGN);

	if (command)
		return run_source(command, false) & 0xff;

	if (!isatty(STDIN_FILENO)) {
		struct strbuf src;
		char buf[4096];
		ssize_t n;
		int status;

		str_init(&src);

		while ((n = read(STDIN_FILENO, buf, sizeof(buf))) > 0)
			str_putn(&src, buf, (size_t)n);

		status = run_source(src.buf, false) & 0xff;

		free(src.buf);

		return status;
	}

	readline_set_completer(complete_command);

	for (;;) {
		char *line = readline("ptyc> ");
		bool stop;

		if (!line)
			break;

		stop = repl_line(line);

		free(line);

		if (stop)
			break;
	}

	return g_last_status & 0xff;
}
