// SPDX-License-Identifier: MIT
/*
 * Tab 补全的候选生成。
 */

#include <ctype.h>
#include <dirent.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#include <sys/stat.h>

#include "complete.h"
#include "policy.h"
#include "util.h"

/*
 * 补全基于单词，而不是语法树。按词法器相同的分隔符切分当前行，光标所在的
 * 单词要么是命令，要么是参数。命令词从策略里取；参数按路径补全，cd 例外，
 * 只补目录。
 *
 * 路径候选来自真实的目录项；目录以 '/' 结尾，再按一次 Tab 就能进去。词法器
 * 会特殊处理的字符用反斜杠转义。词首未加引号的 ~ 和解释器一样换成 HOME 再
 * 列目录，候选里仍写回 ~；引号内部同样不看。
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
        size_t n = policy_count();
        char **out = xmalloc(sizeof(*out) * (n + 1));

        for (size_t i = 0; i < n; i++)
                out[i] = xstrdup(policy_name(i));

        out[n] = NULL;

        return out;
}

static char **complete_path(const char *word, bool dirs_only)
{
        /* 词首未加引号的 ~ 与解释器一样换成 HOME；候选仍写回 ~，补全后看到
         * 的还是自己敲的写法。~ 单独成词时列 HOME 的内容。
         */
        const char *home = word[0] == '~' && (word[1] == '\0' || word[1] == '/')
                               ? getenv("HOME")
                               : NULL;
        const char *slash = strrchr(word, '/');
        size_t dirlen = slash ? (size_t)(slash - word) + 1 : 0;
        const char *base = word + dirlen;
        char *dir = unescape(word, dirlen);
        char *prefix = unescape(base, strlen(base));
        size_t prefix_len = strlen(prefix);
        const char *outp = word;
        size_t outlen = dirlen;
        size_t cap = 16;
        char **out;
        size_t n = 0;
        DIR *d;
        struct dirent *de;

        if (home) {
                struct strbuf real;

                str_init(&real);
                str_puts(&real, home);
                /* unescape 之后 dir 不再以 ~ 开头；单独的 ~ 没有斜杠 */
                str_puts(&real, *dir ? dir + 1 : "/");
                free(dir);
                dir = real.buf;

                if (word[1] == '\0') {
                        /* 单独一个 ~：列 HOME 的全部内容，前缀是空的 */
                        free(prefix);
                        prefix = xstrdup("");
                        prefix_len = 0;
                        outp = "~/";
                        outlen = 2;
                }
        } else if (!*dir) {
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
                str_putn(&cand, outp, outlen);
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

char **complete_command(const char *line, int cursor)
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
