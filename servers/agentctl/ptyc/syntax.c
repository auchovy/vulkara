// SPDX-License-Identifier: MIT
/*
 * 词法分析与语法树构建。
 */

#include <ctype.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#include "syntax.h"
#include "util.h"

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
			p = syntax_skip_paren(p + 2);
			if (!p)
				return NULL;
			continue;
		}

		if (*p == '`') {
			p = syntax_skip_backtick(p + 1);
			if (!p)
				return NULL;
			continue;
		}

		p++;
	}

	return NULL;
}

const char *syntax_skip_paren(const char *p)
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
			p = syntax_skip_backtick(p + 1);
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

const char *syntax_skip_backtick(const char *p)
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
			p = syntax_skip_paren(p + 2);
			if (!p)
				die("unterminated command substitution");
			continue;
		}

		if (c == '`') {
			p = syntax_skip_backtick(p + 1);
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

struct list syntax_parse(const char *src)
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
