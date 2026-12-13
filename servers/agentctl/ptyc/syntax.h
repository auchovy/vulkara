// SPDX-License-Identifier: MIT
#ifndef PTYC_SYNTAX_H
#define PTYC_SYNTAX_H

/* 词法分析产生的 token 类型，解析完成后仍用于表示重定向操作。 */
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

struct list syntax_parse(const char *src);

/* 跳到括号或反引号包围的片段之后，展开代码用它取命令替换的边界。 */
const char *syntax_skip_paren(const char *p);
const char *syntax_skip_backtick(const char *p);

#endif /* PTYC_SYNTAX_H */
