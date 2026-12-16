// SPDX-License-Identifier: MIT
/*
 * 策略的读取、合并与查询。
 *
 * 策略文件里一行一条规则：第一个 token 是命令名，其后的 token 是该命令
 * 绝不能收到的 flag。内联规则串用分号或换行分隔，每段与文件里的一行同义。
 * 多个来源叠加而不覆盖，同名命令的 flag 禁令只增不减。全部来源合起来仍为
 * 空是硬失败：宁可什么都跑不了，也不默认放行。
 */

#include <errno.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <sys/stat.h>

#include "policy.h"
#include "util.h"

struct policy_rule {
        char *name;
        char **deny;
        size_t ndeny;
        int maxargs; /* 位置参数上限；-1 表示不限 */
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
        *rule = (struct policy_rule){.name = xstrdup(name), .maxargs = -1};

        return rule;
}

/*
 * 解析 `maxargs=N`：位置参数个数上限。flag 列表表达不了这类限制，
 * 而有的只读命令靠第二个位置参数写文件（`uniq INPUT OUTPUT`）。
 * 同一命令出现在多个来源时取最小值，只收紧不放松。
 */
static void policy_parse_maxargs(struct policy_rule *rule, const char *p,
                                 size_t len)
{
        static const char prefix[] = "maxargs=";
        const size_t plen = sizeof(prefix) - 1;
        char *number;
        char *stop;
        long n;

        if (len <= plen || strncmp(p, prefix, plen) != 0)
                die("policy: expected a flag or maxargs=N, got '%.*s'",
                    (int)len,
                    p);

        number = xstrndup(p + plen, len - plen);
        errno = 0;
        n = strtol(number, &stop, 10);

        if (errno || stop == number || *stop || n < 0 || n > INT_MAX)
                die("policy: bad maxargs: %s", number);

        free(number);

        if (rule->maxargs < 0 || n < rule->maxargs)
                rule->maxargs = (int)n;
}

static bool policy_blank(char c)
{
        return c == ' ' || c == '\t' || c == '\r';
}

/*
 * 解析一条规则：第一个 token 是命令名，其后的 token 是它绝不能收到的
 * flag 或 maxargs=N 上限。策略文件的一行和内联规则串的一段走同一条路径。
 */
static void policy_parse_rule(char *p)
{
        struct policy_rule *rule;
        char *end;

        while (policy_blank(*p))
                p++;

        if (*p == '#' || *p == '\n' || *p == '\0')
                return;

        end = p;
        while (*end && *end != '\n' && !policy_blank(*end))
                end++;

        char saved = *end;
        char *name = NULL;

        *end = '\0';

        if (*p != '/' && strchr(p, '/'))
                die("policy: command paths must be absolute: %s", p);

        /*
         * 路径命令按 realpath
         * 的结果登记，符号链接指向同一目标即同一条。
         */
        if (*p == '/') {
                name = realpath(p, NULL);

                if (!name)
                        die("policy: %s: %s", p, strerror(errno));
        }

        if (!name)
                name = xstrdup(p);

        rule = policy_find(name);
        if (!rule)
                rule = policy_add(name);

        free(name);

        *end = saved;
        p = end;

        /* 命令之后的 token 是它绝不能收到的 flag，或者 maxargs=N 上限。 */
        for (;;) {
                while (policy_blank(*p))
                        p++;

                if (*p == '#' || *p == '\n' || *p == '\0')
                        break;

                end = p;
                while (*end && *end != '\n' && !policy_blank(*end))
                        end++;

                if (*p == '-') {
                        if (end - p < 2)
                                die("policy: expected a flag, got '%.*s'",
                                    (int)(end - p),
                                    p);

                        rule->deny = xrealloc(rule->deny,
                                              sizeof(char *) *
                                                      (rule->ndeny + 1));
                        rule->deny[rule->ndeny++] =
                                xstrndup(p, (size_t)(end - p));
                } else {
                        policy_parse_maxargs(rule, p, (size_t)(end - p));
                }

                p = end;
        }
}

static void policy_read(FILE *f)
{
        char *line = NULL;
        size_t cap = 0;

        while (getline(&line, &cap, f) != -1)
                policy_parse_rule(line);

        free(line);
}

static void policy_load(const char *path)
{
        FILE *f = fopen(path, "r");

        if (!f)
                die("cannot open policy %s: %s", path, strerror(errno));

        policy_read(f);
        fclose(f);
}

/* 默认策略文件；不存在时静默跳过。 */
void policy_load_default(const char *path)
{
        FILE *f = fopen(path, "r");

        if (!f) {
                if (errno == ENOENT)
                        return;

                die("cannot open policy %s: %s", path, strerror(errno));
        }

        policy_read(f);
        fclose(f);
}

/*
 * 外部策略来源：值是已存在的普通文件时读文件，否则按内联规则解析。
 * 分号因此不能出现在内联的路径或 flag 里。
 */
void policy_load_source(const char *value)
{
        struct stat st;

        if (stat(value, &st) == 0) {
                if (!S_ISREG(st.st_mode))
                        die("policy %s is not a regular file", value);

                policy_load(value);
                return;
        }

        char *copy = xstrdup(value);

        for (char *p = copy;;) {
                char *end = strpbrk(p, ";\n");

                if (end)
                        *end = '\0';

                policy_parse_rule(p);

                if (!end)
                        break;

                p = end + 1;
        }

        free(copy);
}

bool policy_empty(void)
{
        return g_policy_n == 0;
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

bool policy_allows(const char *name)
{
        return policy_find(name) != NULL;
}

/* 返回命中的策略 flag；argv 可接受时返回 NULL。 */
const char *policy_denied_flag(const char *name, char *const argv[], int start)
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
 * 位置参数个数：跳过选项和 `--`。不认识哪个选项带值，所以 `-f 2` 里的
 * 2 也算位置参数；带空格的选项值要用粘连或等号写法。
 */
static size_t positional_args(char *const argv[], int start)
{
        size_t n = 0;
        bool opts_done = false;

        for (int i = start + 1; argv[i]; i++) {
                if (!opts_done && strcmp(argv[i], "--") == 0) {
                        opts_done = true;
                        continue;
                }

                if (opts_done || argv[i][0] != '-' || argv[i][1] == '\0')
                        n++;
        }

        return n;
}

/* 位置参数超过规则的 maxargs 时返回 true，并把上限写入 *max。 */
bool policy_too_many_args(const char *name, char *const argv[], int start,
                          size_t *max)
{
        struct policy_rule *rule = policy_find(name);

        if (!rule || rule->maxargs < 0 ||
            positional_args(argv, start) <= (size_t)rule->maxargs)
                return false;

        *max = (size_t)rule->maxargs;

        return true;
}

size_t policy_count(void)
{
        return g_policy_n;
}

const char *policy_name(size_t i)
{
        return g_policy[i].name;
}

void policy_text(struct strbuf *out)
{
        for (size_t i = 0; i < g_policy_n; i++) {
                str_puts(out, g_policy[i].name);

                for (size_t j = 0; j < g_policy[i].ndeny; j++) {
                        str_putc(out, ' ');
                        str_puts(out, g_policy[i].deny[j]);
                }

                if (g_policy[i].maxargs >= 0) {
                        char max[16];

                        snprintf(max, sizeof(max), " maxargs=%d",
                                 g_policy[i].maxargs);
                        str_puts(out, max);
                }

                str_putc(out, '\n');
        }
}
