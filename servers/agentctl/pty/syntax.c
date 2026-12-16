// SPDX-License-Identifier: MIT
/*
 * 词法分析与语法树构建。
 */

#include <ctype.h>
#include <setjmp.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "syntax.h"
#include "util.h"


static jmp_buf g_parse_jmp;
static bool g_parse_active;
static void **g_allocs;
static size_t g_nallocs;
static size_t g_alloc_cap;

static void alloc_track(void *p)
{
        if (g_nallocs == g_alloc_cap) {
                g_alloc_cap = g_alloc_cap ? g_alloc_cap * 2 : 64;
                g_allocs = xrealloc(g_allocs, sizeof(*g_allocs) * g_alloc_cap);
        }

        g_allocs[g_nallocs++] = p;
}

static void *s_malloc(size_t n)
{
        void *p = xmalloc(n);

        alloc_track(p);

        return p;
}

static void *s_realloc(void *old, size_t n)
{
        void *p = xrealloc(old, n);

        for (size_t i = 0; i < g_nallocs; i++) {
                if (g_allocs[i] == old) {
                        g_allocs[i] = p;
                        return p;
                }
        }

        alloc_track(p);

        return p;
}

static char *s_strndup(const char *s, size_t n)
{
        char *p = xstrndup(s, n);

        alloc_track(p);

        return p;
}

static void syntax_fail(const char *fmt, ...)
        __attribute__((noreturn, format(printf, 1, 2)));

static void syntax_fail(const char *fmt, ...)
{
        va_list ap;

        va_start(ap, fmt);
        fputs("pty: ", stderr);
        vfprintf(stderr, fmt, ap);
        fputc('\n', stderr);
        va_end(ap);

        if (g_parse_active)
                longjmp(g_parse_jmp, 1);

        exit(2);
}

struct token {
        enum token_kind kind;
        char *text; /* T_WORD 的内容，由本结构拥有 */
        int fd;     /* 重定向 fd，未指定时为 -1 */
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
                        syntax_fail("unexpected %d before operator", fd);
                }

                /*
                 * 白名单里的命令不能绕过策略写文件，因此文件输出不属于这门
                 * 语言。描述符复制仍然保留：2>&1 不写任何文件。
                 */
                if (kind == T_REDIR_OUT || kind == T_REDIR_APPEND)
                        syntax_fail("output redirection is disabled");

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
                                syntax_fail("unterminated single quote");
                        continue;
                }

                if (c == '"') {
                        p = skip_dquote(p + 1);
                        if (!p)
                                syntax_fail("unterminated double quote");
                        continue;
                }

                if (c == '$' && p[1] == '(') {
                        p = syntax_skip_paren(p + 2);
                        if (!p)
                                syntax_fail("unterminated command substitution");
                        continue;
                }

                if (c == '`') {
                        p = syntax_skip_backtick(p + 1);
                        if (!p)
                                syntax_fail("unterminated backquote");
                        continue;
                }

                p++;
        }

        l->tok = (struct token){.kind = T_WORD,
                                .text = s_strndup(start, (size_t)(p - start)),
                                .fd = -1};
        l->p = p;
}

static void lex_skip_newlines(struct lexer *l)
{
        while (l->tok.kind == T_NEWLINE)
                lex_next(l);
}

/* ------------------------------------------------------------------ 语法树 */

static struct node *parse_list(struct lexer *l, const char *const *stops,
                               int nstops);

static bool tok_is(const struct lexer *l, const char *word)
{
        return l->tok.kind == T_WORD && strcmp(l->tok.text, word) == 0;
}

static bool at_stop(const struct lexer *l, const char *const *stops, int nstops)
{
        if (l->tok.kind != T_WORD)
                return false;

        for (int i = 0; i < nstops; i++)
                if (strcmp(l->tok.text, stops[i]) == 0)
                        return true;

        return false;
}

static struct node *node_new(enum node_kind kind)
{
        struct node *n = s_malloc(sizeof(*n));

        memset(n, 0, sizeof(*n));
        n->kind = kind;

        return n;
}

static void list_append(struct node *list, struct node *item, int conn)
{
        list->u.list.items =
                s_realloc(list->u.list.items,
                         sizeof(struct node_item) * (size_t)(list->u.list.n + 1));
        list->u.list.items[list->u.list.n++] =
                (struct node_item){.node = item, .conn = conn};
}

static struct node *parse_pipeline_node(struct lexer *l)
{
        struct node *node = node_new(NODE_PIPELINE);
        struct pipeline pl = {0};

        for (;;) {
                struct command cmd = {0};

                while (l->tok.kind == T_WORD || l->tok.kind == T_REDIR_OUT ||
                       l->tok.kind == T_REDIR_APPEND ||
                       l->tok.kind == T_REDIR_IN ||
                       l->tok.kind == T_REDIR_DUP_OUT ||
                       l->tok.kind == T_REDIR_DUP_IN) {
                        if (l->tok.kind == T_WORD) {
                                cmd.argv = s_realloc(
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
                                syntax_fail("redirection is missing a target");

                        cmd.redirs =
                                s_realloc(cmd.redirs,
                                         sizeof(struct redir) *
                                                 (size_t)(cmd.nredirs + 1));
                        cmd.redirs[cmd.nredirs++] = (struct redir){
                                .fd = fd, .op = op.kind, .target = l->tok.text};
                        lex_next(l);
                }

                cmd.argv = s_realloc(cmd.argv,
                                    sizeof(char *) * (size_t)(cmd.argc + 1));
                cmd.argv[cmd.argc] = NULL;

                pl.cmds = s_realloc(pl.cmds,
                                   sizeof(struct command) *
                                           (size_t)(pl.ncmds + 1));
                pl.cmds[pl.ncmds++] = cmd;

                if (l->tok.kind != T_PIPE)
                        break;

                lex_next(l);
                lex_skip_newlines(l);
        }

        node->u.pipeline = pl;

        return node;
}

static bool is_name(const char *s)
{
        if (!(isalpha((unsigned char)*s) || *s == '_'))
                return false;

        for (s++; *s; s++)
                if (!(isalnum((unsigned char)*s) || *s == '_'))
                        return false;

        return true;
}

static struct node *parse_for(struct lexer *l)
{
        static const char *const stops[] = {"done"};
        struct node *node = node_new(NODE_FOR);

        lex_next(l); /* 吃掉 for */

        if (l->tok.kind != T_WORD)
                syntax_fail("for: missing loop variable");

        if (!is_name(l->tok.text))
                syntax_fail("for: invalid loop variable '%s'", l->tok.text);

        node->u.for_.var = l->tok.text;
        lex_next(l);

        if (tok_is(l, "in")) {
                lex_next(l);

                while (l->tok.kind == T_WORD) {
                        node->u.for_.words =
                                s_realloc(node->u.for_.words,
                                         sizeof(char *) *
                                                 (size_t)(node->u.for_.nwords + 1));
                        node->u.for_.words[node->u.for_.nwords++] = l->tok.text;
                        lex_next(l);
                }
        }

        if (l->tok.kind != T_SEMI && l->tok.kind != T_NEWLINE)
                syntax_fail("for: expected ';' or newline before 'do'");

        while (l->tok.kind == T_SEMI || l->tok.kind == T_NEWLINE)
                lex_next(l);

        if (!tok_is(l, "do"))
                syntax_fail("for: expected 'do'");

        lex_next(l);
        node->u.for_.body = parse_list(l, stops, 1);

        if (!tok_is(l, "done"))
                syntax_fail("for: missing 'done'");

        lex_next(l);

        return node;
}

static struct node *parse_else_chain(struct lexer *l)
{
        if (tok_is(l, "elif")) {
                static const char *const then_stops[] = {"then"};
                static const char *const body_stops[] = {"elif", "else", "fi"};
                struct node *node = node_new(NODE_IF);

                lex_next(l);
                node->u.if_.cond = parse_list(l, then_stops, 1);

                if (!tok_is(l, "then"))
                        syntax_fail("elif: expected 'then'");

                lex_next(l);
                node->u.if_.then_body = parse_list(l, body_stops, 3);
                node->u.if_.else_body = parse_else_chain(l);

                return node;
        }

        if (tok_is(l, "else")) {
                static const char *const fi_stops[] = {"fi"};

                lex_next(l);

                return parse_list(l, fi_stops, 1);
        }

        return NULL;
}

static struct node *parse_if(struct lexer *l)
{
        static const char *const then_stops[] = {"then"};
        static const char *const body_stops[] = {"elif", "else", "fi"};
        struct node *node = node_new(NODE_IF);

        lex_next(l); /* 吃掉 if */

        node->u.if_.cond = parse_list(l, then_stops, 1);

        if (!tok_is(l, "then"))
                syntax_fail("if: expected 'then'");

        lex_next(l);
        node->u.if_.then_body = parse_list(l, body_stops, 3);
        node->u.if_.else_body = parse_else_chain(l);

        if (!tok_is(l, "fi"))
                syntax_fail("if: missing 'fi'");

        lex_next(l);

        return node;
}

static struct node *parse_statement(struct lexer *l)
{
        if (tok_is(l, "for"))
                return parse_for(l);

        if (tok_is(l, "if"))
                return parse_if(l);

        return parse_pipeline_node(l);
}

static struct node *parse_list(struct lexer *l, const char *const *stops,
                               int nstops)
{
        struct node *list = node_new(NODE_LIST);
        int conn = CONN_ALWAYS;

        for (;;) {
                while (l->tok.kind == T_NEWLINE || l->tok.kind == T_SEMI) {
                        conn = CONN_ALWAYS;
                        lex_next(l);
                }

                if (l->tok.kind == T_EOF || at_stop(l, stops, nstops))
                        break;

                if (l->tok.kind == T_AND || l->tok.kind == T_OR)
                        syntax_fail("unexpected operator");

                list_append(list, parse_statement(l), conn);
                conn = CONN_ALWAYS;

                if (l->tok.kind == T_AND || l->tok.kind == T_OR) {
                        conn = l->tok.kind == T_AND ? CONN_AND : CONN_OR;
                        lex_next(l);
                        lex_skip_newlines(l);
                        continue;
                }

                if (l->tok.kind == T_SEMI || l->tok.kind == T_NEWLINE) {
                        lex_next(l);
                        continue;
                }

                if (l->tok.kind == T_EOF || at_stop(l, stops, nstops))
                        break;

                syntax_fail("unexpected token");
        }

        return list;
}

struct node *syntax_parse(const char *src)
{
        struct lexer l = {.src = src, .p = src};
        struct node *n;

        if (setjmp(g_parse_jmp)) {
                for (size_t i = 0; i < g_nallocs; i++)
                        free(g_allocs[i]);

                g_nallocs = 0;
                g_parse_active = false;
                return NULL;
        }

        g_parse_active = true;
        lex_next(&l);
        n = parse_list(&l, NULL, 0);
        g_nallocs = 0;
        g_parse_active = false;

        return n;
}

/* 语法树独占每个 T_WORD 的文本，节点析构时一并释放。for/do/done 这类保留字
 * 的文本在解析时就丢掉了引用，每次几个字节，不在这里处理。
 */
void syntax_free(struct node *n)
{
        if (!n)
                return;

        switch (n->kind) {
        case NODE_LIST:
                for (int i = 0; i < n->u.list.n; i++)
                        syntax_free(n->u.list.items[i].node);

                free(n->u.list.items);
                break;

        case NODE_PIPELINE:
                for (int i = 0; i < n->u.pipeline.ncmds; i++) {
                        struct command *cmd = &n->u.pipeline.cmds[i];

                        for (int j = 0; j < cmd->argc; j++)
                                free(cmd->argv[j]);

                        free(cmd->argv);

                        for (int j = 0; j < cmd->nredirs; j++)
                                free(cmd->redirs[j].target);

                        free(cmd->redirs);
                }

                free(n->u.pipeline.cmds);
                break;

        case NODE_FOR:
                free(n->u.for_.var);

                for (int i = 0; i < n->u.for_.nwords; i++)
                        free(n->u.for_.words[i]);

                free(n->u.for_.words);
                syntax_free(n->u.for_.body);
                break;

        case NODE_IF:
                syntax_free(n->u.if_.cond);
                syntax_free(n->u.if_.then_body);
                syntax_free(n->u.if_.else_body);
                break;
        }

        free(n);
}
