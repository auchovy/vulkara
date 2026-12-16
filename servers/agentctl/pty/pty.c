// SPDX-License-Identifier: MIT
/*
 * pty —— 受策略约束的命令执行器，为每个子进程分配真实 PTY。
 *
 * 这个程序的重点不是转发 shell。若把整行交给 /bin/sh -c，白名单就是摆设：
 * `$(...)`、`env`、`sh -c`、`xargs` 之类都能直接穿透。所以语言由本程序自己
 * 拥有：词法、语法、展开、执行全部自己做，并在运行前按策略检查每条简单命令
 * 的 argv[0]——包括命令替换里出现的命令。
 *
 * 支持的语法：单词、'...' "..." \转义、$VAR、${VAR}、$?、$(...)、
 * `...`、; && || | < 2>&1、for VAR in WORDS; do ...; done、
 * if LIST; then LIST; [elif ...] [else ...] fi，以及换行分隔。
 * 词首未加引号的 ~ 与 ~/ 展开成 HOME（`~user` 不支持），未加引号的
 * * ? [ 按 glob(3) 展开。
 *
 * 刻意不支持：输出重定向（`>`、`>>`、`N>`）、单词拆分、while/until、
 * 作业控制和 heredoc。禁止写文件，是因为白名单里的命令不能绕过策略落盘；
 * 不做单词拆分，是为了让一个值永远不会悄悄变成另一个参数向量。
 *
 * 命令前的赋值（`FOO=bar cmd`）同样不支持：它会把变量 setenv 进子进程，
 * `LD_PRELOAD`、`PTY_PATH` 这类变量能直接绕过白名单。单独成句的赋值
 * （`PIDS=$(...)`）仍然可用，它只写 pty 自己的变量表，不碰子进程环境。
 */

#if !defined(__APPLE__)
#define _GNU_SOURCE 1
#endif

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <glob.h>
#include <limits.h>
#include <signal.h>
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
#include "agent.h"
#include "complete.h"
#include "policy.h"
#include "readline.h"
#include "syntax.h"
#include "util.h"

extern char **environ;

/*
 * 裸名字在固定 PATH 中查找。带斜杠的名字不查 PATH，直接执行父进程解析好的
 * 绝对路径，所以 `./ls`、`/tmp/ls` 里的木马换不来放行：那条路径本身必须
 * 出现在策略里。PTY_PATH 只能由启动环境设置，命令语言不能修改它；其中
 * 每个目录都必须对提供命令的人不可写。
 */
static const char *exec_path(void)
{
        const char *p = getenv("PTY_PATH");

        return p && *p ? p : "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
}

/*
 * PATH 目录和其中的可执行文件必须由 root 或当前用户拥有，且组、其他用户
 * 不可写。裸命令只从这样的目录里解析，避免 PATH 前面出现可被第三方替换的
 * 目录时绕过策略。
 */
static bool trusted_path_entry(const char *dir, const struct stat *file)
{
        uid_t euid = geteuid();
        bool dir_ok;
        bool file_ok;
        char *resolved = realpath(dir, NULL);
        struct stat dst;

        if (!resolved)
                return false;

        dir_ok = stat(resolved, &dst) == 0 && S_ISDIR(dst.st_mode) &&
                 (dst.st_uid == 0 || dst.st_uid == euid) &&
                 (dst.st_mode & (S_IWGRP | S_IWOTH)) == 0;
        free(resolved);

        if (!dir_ok)
                return false;

        file_ok = S_ISREG(file->st_mode) &&
                  (file->st_uid == 0 || file->st_uid == euid) &&
                  (file->st_mode & (S_IWGRP | S_IWOTH)) == 0;

        return file_ok;
}

static char *resolve_bare_name(const char *name)
{
        char *path = xstrdup(exec_path());
        char *save = NULL;
        char *found = NULL;

        /* strtok_r 会跳过空项，相当于不接受 PATH 里隐含的当前目录。 */
        for (char *dir = strtok_r(path, ":", &save); dir;
             dir = strtok_r(NULL, ":", &save)) {
                struct strbuf candidate;
                struct stat st;

                str_init(&candidate);
                str_puts(&candidate, dir);
                if (candidate.len == 0 ||
                    candidate.buf[candidate.len - 1] != '/')
                        str_putc(&candidate, '/');
                str_puts(&candidate, name);

                if (stat(candidate.buf, &st) == 0 &&
                    trusted_path_entry(dir, &st) &&
                    access(candidate.buf, X_OK) == 0) {
                        found = str_take(&candidate);
                        break;
                }

                free(str_take(&candidate));
        }

        free(path);

        return found;
}

/* 调用前已经把所有命令解析成绝对路径，这里只负责执行。 */
static void
exec_command(const char *path, char *const argv[], char *const envp[])
{
        execve(path, argv, envp);

        warnx("cannot execute %s: %s", path, strerror(errno));
        _exit(127);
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
static int g_subst_status;
static bool g_subst_seen;
static int g_depth;

/* 节点模式下整行在独立子进程里跑，所有后代必须留在同一个进程组，
 * agent.c 在 ptyctl 断开时才能一次杀掉整组。 */
static bool g_group_whole;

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

        int st = 0;
        int status = 1;

        while (waitpid(pid, &st, 0) < 0) {
                if (errno != EINTR)
                        break;
        }

        if (WIFEXITED(st))
                status = WEXITSTATUS(st);
        else if (WIFSIGNALED(st))
                status = 128 + WTERMSIG(st);

        g_subst_status = status;
        g_subst_seen = true;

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

struct wordlist {
        char **items;
        int n;
};

/* 展开后的一个词。quoted[i] 为 1 表示这个字符来自引号或转义，
 * 通配展开时不能再被当作元字符。
 */
struct qword {
        char *s;
        unsigned char *quoted;
        size_t len;
        size_t cap;
};

static void qword_putc(struct qword *w, char c, bool quoted)
{
        if (w->len + 1 > w->cap) {
                w->cap = w->cap ? w->cap * 2 : 32;
                w->s = xrealloc(w->s, w->cap);
                w->quoted = xrealloc(w->quoted, w->cap);
        }

        w->s[w->len] = c;
        w->quoted[w->len] = (unsigned char)quoted;
        w->len++;
}

static void wordlist_add(struct wordlist *wl, char *s)
{
        wl->items = xrealloc(wl->items, sizeof(char *) * (size_t)(wl->n + 1));
        wl->items[wl->n++] = s;
}

static char *qword_plain(const struct qword *w)
{
        char *s = xmalloc(w->len + 1);

        memcpy(s, w->s, w->len);
        s[w->len] = '\0';

        return s;
}

static bool qword_needs_glob(const struct qword *w)
{
        for (size_t i = 0; i < w->len; i++)
                if (!w->quoted[i] &&
                    (w->s[i] == '*' || w->s[i] == '?' || w->s[i] == '['))
                        return true;

        return false;
}

static void expand_glob(const struct qword *w, struct wordlist *out)
{
        struct strbuf pat;
        glob_t g = {0};

        str_init(&pat);

        /* 引号里的字符逐个转义，其余原样交给 glob(3)。没有匹配时保留
         * 未转义的原文，和 shell 的默认行为一致。
         */
        for (size_t i = 0; i < w->len; i++) {
                if (w->quoted[i])
                        str_putc(&pat, '\\');
                str_putc(&pat, w->s[i]);
        }

        int rc = glob(pat.buf, 0, NULL, &g);

        if (rc == 0)
                for (size_t i = 0; i < g.gl_pathc; i++)
                        wordlist_add(out, xstrdup(g.gl_pathv[i]));
        else
                wordlist_add(out, qword_plain(w));

        /* 失败路径也可能分配过一部分内容，统一释放；gl_pathv 为空是合法的。 */
        globfree(&g);
        free(str_take(&pat));
}

static void expand_word_into(struct wordlist *out, const char *raw,
                             bool allow_glob)
{
        struct qword w = {0};
        bool in_single = false, in_double = false;
        const char *p = raw;

        /* 词首未加引号的 ~ 或 ~/ 换成 HOME，和 shell 一致：`~user` 不处理，
         * HOME 未设置时保留字面。展开出的字符标成已引用，HOME 里的 * 不会
         * 回头被当成通配符。
         */
        if (raw[0] == '~' && (raw[1] == '\0' || raw[1] == '/')) {
                const char *home = var_get("HOME");

                if (home) {
                        for (const char *q = home; *q; q++)
                                qword_putc(&w, *q, true);
                        p++;
                }
        }

        while (*p) {
                char c = *p;

                if (in_single) {
                        if (c == '\'') {
                                in_single = false;
                                p++;
                                continue;
                        }

                        qword_putc(&w, c, true);
                        p++;
                        continue;
                }

                if (c == '\\') {
                        if (in_double) {
                                char n = p[1];

                                if (n == '$' || n == '"' || n == '\\' ||
                                    n == '`' || n == '\n') {
                                        if (n != '\n')
                                                qword_putc(&w, n, true);
                                        p += 2;
                                        continue;
                                }

                                qword_putc(&w, c, true);
                                p++;
                                continue;
                        }

                        if (p[1]) {
                                qword_putc(&w, p[1], true);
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
                                const char *end = syntax_skip_paren(p + 2);

                                if (!end)
                                        die("unterminated command substitution");

                                char *inner = xstrndup(
                                        p + 2, (size_t)(end - 1 - (p + 2)));
                                char *repl = capture_command(inner);

                                for (const char *q = repl; *q; q++)
                                        qword_putc(&w, *q, in_double);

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
                                        for (const char *q = val; *q; q++)
                                                qword_putc(&w, *q, in_double);

                                free(name);
                                p = end + 1;
                                continue;
                        }

                        if (p[1] == '?') {
                                char num[16];

                                snprintf(num, sizeof(num), "%d", g_last_status);
                                for (const char *q = num; *q; q++)
                                        qword_putc(&w, *q, in_double);
                                p += 2;
                                continue;
                        }

                        if (p[1] == '$') {
                                char num[16];

                                snprintf(num, sizeof(num), "%d", (int)getpid());
                                for (const char *q = num; *q; q++)
                                        qword_putc(&w, *q, in_double);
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
                                        for (const char *r = val; *r; r++)
                                                qword_putc(&w, *r, in_double);

                                free(name);
                                p = q;
                                continue;
                        }

                        qword_putc(&w, '$', in_double);
                        p++;
                        continue;
                }

                if (c == '`') {
                        const char *end = syntax_skip_backtick(p + 1);

                        if (!end)
                                die("unterminated backquote");

                        char *inner =
                                xstrndup(p + 1, (size_t)(end - 1 - (p + 1)));
                        char *unescaped = unescape_backtick(inner);
                        char *repl = capture_command(unescaped);

                        for (const char *q = repl; *q; q++)
                                qword_putc(&w, *q, in_double);

                        free(repl);
                        free(unescaped);
                        free(inner);
                        p = end;
                        continue;
                }

                qword_putc(&w, c, in_double);
                p++;
        }

        if (in_single || in_double)
                die("unterminated quote");

        if (allow_glob && qword_needs_glob(&w))
                expand_glob(&w, out);
        else
                wordlist_add(out, qword_plain(&w));

        free(w.s);
        free(w.quoted);
}

static char *expand_word_single(const char *raw)
{
        struct wordlist wl = {0};
        char *word;

        expand_word_into(&wl, raw, false);

        word = wl.items[0];
        free(wl.items);

        return word;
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
        struct wordlist wl = {0};
        int start = 0;

        g_subst_seen = false;
        g_subst_status = 0;

        /* 只有命令前的赋值不参与通配，和 shell 一致：FOO=* 是字面量的星号，
         * 而 echo A=* 里的星号照常展开。
         */
        while (start < cmd->argc && is_assignment(cmd->argv[start]))
                start++;

        for (int i = 0; i < cmd->argc; i++)
                expand_word_into(&wl, cmd->argv[i], i >= start);

        wl.items = xrealloc(wl.items, sizeof(char *) * (size_t)(wl.n + 1));
        wl.items[wl.n] = NULL;

        ex->argv = wl.items;
        ex->argc = wl.n;

        ex->redirs = xmalloc(sizeof(struct redir) *
                             (size_t)(cmd->nredirs ? cmd->nredirs : 1));

        for (int i = 0; i < cmd->nredirs; i++) {
                ex->redirs[i] = cmd->redirs[i];
                ex->redirs[i].target = expand_word_single(cmd->redirs[i].target);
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
 * cd 必须改 pty 自己的目录。交给子进程执行只会改子进程，`cd / && ls -l`
 * 里的 ls 看到的还是原目录。它因此只在父进程里跑：不参与管道，也不接受
 * 重定向——那两者都没有一条命令可用的语义。
 *
 * 赋值前缀在 exec_pipeline 里已经被拒绝，这里不会再遇到。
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

/* [ / test 由解释器直接求值，不进策略：它们只读文件元数据，不执行程序。
 * 优先级按 POSIX：! 高于 -a，-a 高于 -o。
 */

struct test_parser {
        char **av;
        int n;
        int i;
        bool error;
};

static bool test_or(struct test_parser *p);

static bool test_int(const char *s, long long *out)
{
        char *end;

        errno = 0;
        *out = strtoll(s, &end, 10);

        return errno == 0 && end != s && *end == '\0';
}

static bool test_is_unary(const char *op)
{
        static const char *const ops[] = {
                "-a", "-e", "-f", "-d", "-r", "-w", "-x", "-s", "-L", "-h",
                "-p", "-S", "-b", "-c", "-t", "-n", "-z", "-u", "-g", "-k",
        };

        for (size_t i = 0; i < sizeof(ops) / sizeof(ops[0]); i++)
                if (strcmp(op, ops[i]) == 0)
                        return true;

        return false;
}

static bool test_is_binary(const char *op)
{
        static const char *const ops[] = {
                "=", "==", "!=", "<", ">",
                "-eq", "-ne", "-lt", "-le", "-gt", "-ge",
        };

        for (size_t i = 0; i < sizeof(ops) / sizeof(ops[0]); i++)
                if (strcmp(op, ops[i]) == 0)
                        return true;

        return false;
}

static bool test_unary(struct test_parser *p, const char *op, const char *arg)
{
        struct stat st;

        if (strcmp(op, "-n") == 0)
                return arg[0] != '\0';

        if (strcmp(op, "-z") == 0)
                return arg[0] == '\0';

        if (strcmp(op, "-t") == 0) {
                long long fd;

                if (!test_int(arg, &fd) || fd < 0 || fd > INT_MAX) {
                        p->error = true;
                        return false;
                }

                return isatty((int)fd);
        }

        if (strcmp(op, "-L") == 0 || strcmp(op, "-h") == 0) {
                if (lstat(arg, &st) != 0)
                        return false;

                return S_ISLNK(st.st_mode);
        }

        if (stat(arg, &st) != 0)
                return false;

        if (strcmp(op, "-a") == 0 || strcmp(op, "-e") == 0)
                return true;
        if (strcmp(op, "-f") == 0)
                return S_ISREG(st.st_mode);
        if (strcmp(op, "-d") == 0)
                return S_ISDIR(st.st_mode);
        if (strcmp(op, "-p") == 0)
                return S_ISFIFO(st.st_mode);
        if (strcmp(op, "-S") == 0)
                return S_ISSOCK(st.st_mode);
        if (strcmp(op, "-b") == 0)
                return S_ISBLK(st.st_mode);
        if (strcmp(op, "-c") == 0)
                return S_ISCHR(st.st_mode);
        if (strcmp(op, "-s") == 0)
                return st.st_size > 0;
        if (strcmp(op, "-u") == 0)
                return (st.st_mode & S_ISUID) != 0;
        if (strcmp(op, "-g") == 0)
                return (st.st_mode & S_ISGID) != 0;
        if (strcmp(op, "-k") == 0)
                return (st.st_mode & S_ISVTX) != 0;
        if (strcmp(op, "-r") == 0)
                return access(arg, R_OK) == 0;
        if (strcmp(op, "-w") == 0)
                return access(arg, W_OK) == 0;
        if (strcmp(op, "-x") == 0)
                return access(arg, X_OK) == 0;

        p->error = true;
        return false;
}

static bool test_binary(struct test_parser *p, const char *l, const char *op,
                        const char *r)
{
        long long a, b;

        if (strcmp(op, "=") == 0 || strcmp(op, "==") == 0)
                return strcmp(l, r) == 0;
        if (strcmp(op, "!=") == 0)
                return strcmp(l, r) != 0;
        if (strcmp(op, "<") == 0)
                return strcmp(l, r) < 0;
        if (strcmp(op, ">") == 0)
                return strcmp(l, r) > 0;

        if (!test_int(l, &a) || !test_int(r, &b)) {
                p->error = true;
                return false;
        }

        if (strcmp(op, "-eq") == 0)
                return a == b;
        if (strcmp(op, "-ne") == 0)
                return a != b;
        if (strcmp(op, "-lt") == 0)
                return a < b;
        if (strcmp(op, "-le") == 0)
                return a <= b;
        if (strcmp(op, "-gt") == 0)
                return a > b;
        if (strcmp(op, "-ge") == 0)
                return a >= b;

        p->error = true;
        return false;
}

static bool test_primary(struct test_parser *p)
{
        const char *tok;

        if (p->i >= p->n) {
                p->error = true;
                return false;
        }

        tok = p->av[p->i];

        if (strcmp(tok, ")") == 0) {
                p->error = true;
                return false;
        }

        if (strcmp(tok, "(") == 0) {
                bool v;

                p->i++;
                v = test_or(p);

                if (p->error || p->i >= p->n ||
                    strcmp(p->av[p->i], ")") != 0) {
                        p->error = true;
                        return false;
                }

                p->i++;
                return v;
        }

        if (p->i + 2 < p->n && test_is_binary(p->av[p->i + 1])) {
                const char *l = p->av[p->i];
                const char *op = p->av[p->i + 1];
                const char *r = p->av[p->i + 2];

                p->i += 3;
                return test_binary(p, l, op, r);
        }

        if (test_is_unary(tok) && p->i + 1 < p->n) {
                const char *arg = p->av[p->i + 1];

                p->i += 2;
                return test_unary(p, tok, arg);
        }

        p->i++;
        return tok[0] != '\0';
}

static bool test_not(struct test_parser *p)
{
        if (p->i < p->n && strcmp(p->av[p->i], "!") == 0) {
                p->i++;
                return !test_not(p);
        }

        return test_primary(p);
}

static bool test_and(struct test_parser *p)
{
        bool v = test_not(p);

        while (!p->error && p->i < p->n && strcmp(p->av[p->i], "-a") == 0) {
                bool r;

                p->i++;
                r = test_not(p);
                v = v && r;
        }

        return v;
}

static bool test_or(struct test_parser *p)
{
        bool v = test_and(p);

        while (!p->error && p->i < p->n && strcmp(p->av[p->i], "-o") == 0) {
                bool r;

                p->i++;
                r = test_and(p);
                v = v || r;
        }

        return v;
}

static int run_test(char **argv, int argc)
{
        const char *name = argv[0];
        char **av = argv + 1;
        int n = argc - 1;

        if (strcmp(name, "[") == 0) {
                if (n == 0 || strcmp(av[n - 1], "]") != 0) {
                        warnx("%s: missing ']'", name);
                        return 2;
                }

                n--;
        }

        if (n == 0)
                return 1;

        if (n == 1)
                return av[0][0] ? 0 : 1;

        struct test_parser p = {.av = av, .n = n};
        bool v = test_or(&p);

        if (p.error || p.i != p.n) {
                warnx("%s: invalid expression", name);
                return 2;
        }

        return v ? 0 : 1;
}

static void free_expanded(struct expanded *ex)
{
        for (int i = 0; i < ex->argc; i++)
                free(ex->argv[i]);

        free(ex->argv);

        for (int i = 0; i < ex->nredirs; i++)
                free(ex->redirs[i].target);

        free(ex->redirs);
}

static int exec_pipeline(struct pipeline *pl, bool child_mode)
{
        struct expanded *ex =
                xmalloc(sizeof(struct expanded) * (size_t)pl->ncmds);
        char **direct = xmalloc(sizeof(char *) * (size_t)pl->ncmds);
        int status;

        memset(ex, 0, sizeof(struct expanded) * (size_t)pl->ncmds);
        memset(direct, 0, sizeof(char *) * (size_t)pl->ncmds);

        /* 启动任何进程之前先把整条管道展开并检查完，避免被拒绝的后半段
         * 留下半条正在运行的管道。提前返回一律走 out 释放展开结果。
         */
        for (int i = 0; i < pl->ncmds; i++) {
                expand_cmd(&pl->cmds[i], &ex[i]);

                int start = 0;

                while (start < ex[i].argc && is_assignment(ex[i].argv[start]))
                        start++;

                if (ex[i].argc == 0) {
                        warnx("denied: empty command");
                        status = 126;
                        goto out;
                }

                if (start == ex[i].argc) {
                        if (pl->ncmds != 1) {
                                warnx("denied: assignments must stand alone");
                                status = 126;
                                goto out;
                        }

                        for (int j = 0; j < start; j++)
                                run_assignment(ex[i].argv[j]);

                        status = g_subst_seen ? g_subst_status : 0;
                        goto out;
                }

                /* 前缀赋值会把变量 setenv 进子进程，LD_PRELOAD、PTY_PATH
                 * 这类变量能直接绕过白名单。只保留单独成句的赋值。
                 */
                if (start > 0) {
                        warnx("denied: assignments cannot prefix a command");
                        status = 126;
                        goto out;
                }

                const char *name = ex[i].argv[0];

                /* [ / test 是内建，不查策略；带斜杠的路径仍按普通命令解析。 */
                if (!strchr(name, '/') &&
                    (strcmp(name, "[") == 0 || strcmp(name, "test") == 0)) {
                        if (pl->ncmds != 1 || ex[i].nredirs) {
                                warnx("denied: '%s' must stand alone", name);
                                status = 126;
                                goto out;
                        }

                        status = run_test(ex[i].argv, ex[i].argc);
                        goto out;
                }

                /* 带斜杠的命令按 realpath 解析成规范绝对路径，再与策略比对；
                 * 只由路径决定的执行文件不会落到 cwd 或 PATH 里。
                 */
                if (strchr(name, '/')) {
                        direct[i] = realpath(name, NULL);

                        if (!direct[i]) {
                                warnx("denied: cannot resolve %s: %s",
                                      name,
                                      strerror(errno));
                                status = 126;
                                goto out;
                        }

                        name = direct[i];
                }

                if (!policy_allows(name)) {
                        warnx("denied: '%s' is not in the policy", name);
                        status = 126;
                        goto out;
                }

                const char *denied =
                        policy_denied_flag(name, ex[i].argv, 0);
                size_t maxargs;

                if (denied) {
                        warnx("denied: '%s' does not take %s", name, denied);
                        status = 126;
                        goto out;
                }

                if (policy_too_many_args(name, ex[i].argv, 0, &maxargs)) {
                        warnx("denied: '%s' takes at most %zu positional "
                              "argument%s",
                              name,
                              maxargs,
                              maxargs == 1 ? "" : "s");
                        status = 126;
                        goto out;
                }

                if (strcmp(name, "cd") == 0) {
                        if (pl->ncmds != 1 || ex[i].nredirs) {
                                warnx("denied: 'cd' must stand alone");
                                status = 126;
                                goto out;
                        }

                        status = run_cd(ex[i].argv, ex[i].argc);
                        goto out;
                }

                if (!strchr(name, '/')) {
                        direct[i] = resolve_bare_name(name);

                        if (!direct[i]) {
                                warnx("denied: cannot find %s in a trusted "
                                      "PATH directory",
                                      name);
                                status = 126;
                                goto out;
                        }
                }
        }

        int n = pl->ncmds;
        pid_t *pids = xmalloc(sizeof(pid_t) * (size_t)n);

        bool use_pty = want_pty(child_mode);
        int master = -1;
        int slave = -1;
        int prev_read = -1;

        status = 0;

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

                        if (!g_group_whole)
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

                        /* 是 tty，但不支持颜色：纯文本输出，不带转义序列。
                         */
                        setenv("TERM", "dumb", 1);
                        setenv("NO_COLOR", "1", 1);

                        exec_command(direct[i] ? direct[i] : ex[i].argv[0],
                                     ex[i].argv,
                                     environ);
                }

                if (!g_group_whole)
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

out:
        for (int i = 0; i < pl->ncmds; i++) {
                free_expanded(&ex[i]);
                free(direct[i]);
        }

        free(ex);
        free(direct);

        return status;
}

static int run_node(struct node *n, bool child_mode)
{
        switch (n->kind) {
        case NODE_LIST: {
                int status = 0;

                for (int i = 0; i < n->u.list.n; i++) {
                        struct node_item *item = &n->u.list.items[i];

                        if (item->conn == CONN_AND && status != 0)
                                continue;

                        if (item->conn == CONN_OR && status == 0)
                                continue;

                        status = run_node(item->node, child_mode);
                        g_last_status = status;
                }

                return status;
        }

        case NODE_PIPELINE:
                return exec_pipeline(&n->u.pipeline, child_mode);

        case NODE_FOR: {
                struct wordlist words = {0};
                int status = 0;

                /* 词表在循环开始前一次性展开，循环体内改不了它。 */
                for (int i = 0; i < n->u.for_.nwords; i++)
                        expand_word_into(&words, n->u.for_.words[i], true);

                for (int i = 0; i < words.n; i++) {
                        var_set(n->u.for_.var, words.items[i]);
                        status = run_node(n->u.for_.body, child_mode);
                        g_last_status = status;
                }

                for (int i = 0; i < words.n; i++)
                        free(words.items[i]);

                free(words.items);

                return status;
        }

        case NODE_IF: {
                int status = run_node(n->u.if_.cond, child_mode);

                g_last_status = status;

                if (status == 0)
                        return run_node(n->u.if_.then_body, child_mode);

                if (n->u.if_.else_body)
                        return run_node(n->u.if_.else_body, child_mode);

                return 0;
        }
        }

        return 0;
}

static int run_source(const char *src, bool child_mode)
{
        struct node *n = syntax_parse(src);

        if (!n) {
                g_last_status = 2;
                return 2;
        }

        int status = run_node(n, child_mode);

        syntax_free(n);

        return status;
}

/* agent.c 在子进程里调用；child_mode 关掉 PTY，回传的必须是纯文本。 */
int pty_exec(const char *src)
{
        g_group_whole = true;

        return run_source(src, true);
}

/* ------------------------------------------------------------------- 主程序 */

static void show_help(FILE *out)
{
        fprintf(out,
                "usage: pty [-c COMMAND] [--policy SOURCE] [--pty=auto|always|never]\n"
                "            [--register | --gettok]\n"
                "\n"
                "Runs COMMAND (or stdin) through a policy-gated mini-shell backed by a PTY.\n"
                "Only commands named in the policy may run.  SOURCE is a policy file or\n"
                "';'-separated rules, layered over policy.conf and PTY_POLICY.  Commands\n"
                "inside $(...) and `...` are checked against the same policy.\n"
                "\n"
                "--register turns pty into a ptyctl node: it reads register.conf for\n"
                "the ptyctl address and node token, then serves remote commands.\n"
                "--gettok writes a fresh node token to register.conf and prints it.\n");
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
        struct option *opt_register = NULL;
        struct option *opt_gettok = NULL;
        struct option *opt_help = NULL;
        const char *command;
        const char *external;
        const char *env_policy;
        const char *pty;
        bool reg;
        bool gettok;

        ap = argparse_create("pty", "0.1");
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
                          "policy file, or ';'-separated rules", "SOURCE",
                          NULL, O_REQUIRED) != 0 ||
            argparse_add1(ap, &opt_pty, NULL, "pty",
                          "pty mode: auto, always, never", "MODE", NULL,
                          O_REQUIRED) != 0 ||
            argparse_add0(ap, &opt_register, NULL, "register",
                          "run as a ptyctl node; read register.conf", NULL,
                          0) != 0 ||
            argparse_add0(ap, &opt_gettok, NULL, "gettok",
                          "write a node token to register.conf and print it",
                          NULL, 0) != 0 ||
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
        external = opt_policy ? opt_policy->sval : NULL;
        env_policy = getenv("PTY_POLICY");
        pty = opt_pty ? opt_pty->sval : NULL;
        reg = opt_register != NULL;
        gettok = opt_gettok != NULL;

        argparse_destroy(ap);

        if (gettok) {
                if (command || reg)
                        die("--gettok cannot be combined with -c or --register");

                agent_new_token("register.conf");
                return 0;
        }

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

        /*
         * policy.conf 是默认基础；外部来源叠加在上面，同名命令的 flag 禁令
         * 只增不减。外部值是已存在的普通文件时读文件，否则按内联规则解析。
         */
        policy_load_default("policy.conf");

        if (env_policy)
                policy_load_source(env_policy);

        if (external)
                policy_load_source(external);

        if (policy_empty())
                die("no policy rules; refusing to run anything");

        signal(SIGPIPE, SIG_IGN);

        if (reg) {
                if (command)
                        die("--register cannot be combined with -c");

                agent_run("register.conf");
        }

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
                char *line = readline("pty> ");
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
