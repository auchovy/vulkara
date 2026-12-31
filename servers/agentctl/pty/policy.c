// SPDX-License-Identifier: MIT
/*
 * 策略的读取、合并与查询。
 *
 * PMT [261231]: flag 语义从禁令黑名单反转为白名单：规则行里命令名
 * 之后的 token 是该命令允许收到的 flag，未列出的 flag 一律拒绝。合并分
 * 两层：同一来源内同名命令的多行规则取并集（一条白名单可以折行）；
 * 来源之间（policy.conf、PTY_POLICY、--policy）取交集，叠加来源只会
 * 收紧不会放松。全部来源合起来仍为空是硬失败：宁可什么都跑不了，也不
 * 默认放行。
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
        char **allow;
        size_t nallow;
        int maxargs; /* 位置参数上限；-1 表示不限 */
};

/*
 * PMT [261231]: 合并分两层：g_policy 存各来源交集后的最终结果；
 * g_stage 存正在读取的一个来源，读完后按交集并入 g_policy。
 */
static struct policy_rule *g_policy;
static size_t g_policy_n;
static struct policy_rule *g_stage;
static size_t g_stage_n;

static struct policy_rule *find_in(struct policy_rule *table, size_t n,
                                   const char *name)
{
        for (size_t i = 0; i < n; i++)
                if (strcmp(table[i].name, name) == 0)
                        return &table[i];

        return NULL;
}

/* PMT [261231]: 在当前来源里登记一条新命令。 */
static struct policy_rule *stage_add(const char *name)
{
        struct policy_rule *rule;

        g_stage = xrealloc(g_stage, sizeof(*g_stage) * (g_stage_n + 1));
        rule = &g_stage[g_stage_n++];
        *rule = (struct policy_rule){.name = xstrdup(name), .maxargs = -1};

        return rule;
}

/* PMT [261231]: 同一来源内同名命令的 flag 取并集：一条白名单可以折成多行。 */
static void stage_add_flag(struct policy_rule *rule, const char *p, size_t len)
{
        char *flag = xstrndup(p, len);

        for (size_t i = 0; i < rule->nallow; i++) {
                if (strcmp(rule->allow[i], flag) == 0) {
                        free(flag);
                        return;
                }
        }

        rule->allow = xrealloc(rule->allow,
                               sizeof(char *) * (rule->nallow + 1));
        rule->allow[rule->nallow++] = flag;
}

/*
 * PMT [261231]: 来源读完后并入全局表。已有命令取两边白名单的交集
 * （叠加来源只收紧不放松），maxargs 取最小；新命令整条移入并接管字符串
 * 所有权。交集为空时留 nallow=0 的规则：命令名仍在策略里，但任何 flag
 * 都不可用。
 */
static void policy_stage_commit(void)
{
        for (size_t s = 0; s < g_stage_n; s++) {
                struct policy_rule *rule = &g_stage[s];
                struct policy_rule *cur =
                        find_in(g_policy, g_policy_n, rule->name);

                if (!cur) {
                        g_policy = xrealloc(g_policy,
                                            sizeof(*g_policy) *
                                                    (g_policy_n + 1));
                        g_policy[g_policy_n++] = *rule;
                        continue;
                }

                size_t n = 0;

                for (size_t i = 0; i < cur->nallow; i++) {
                        bool hit = false;

                        for (size_t j = 0; j < rule->nallow; j++) {
                                if (strcmp(cur->allow[i], rule->allow[j]) ==
                                    0) {
                                        hit = true;
                                        break;
                                }
                        }

                        if (hit)
                                cur->allow[n++] = cur->allow[i];
                        else
                                free(cur->allow[i]);
                }

                cur->nallow = n;

                if (rule->maxargs >= 0 &&
                    (cur->maxargs < 0 || rule->maxargs < cur->maxargs))
                        cur->maxargs = rule->maxargs;

                free(rule->name);

                for (size_t j = 0; j < rule->nallow; j++)
                        free(rule->allow[j]);

                free(rule->allow);
        }

        free(g_stage);
        g_stage = NULL;
        g_stage_n = 0;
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
 * 解析一条规则：第一个 token 是命令名，其后的 token 是它允许收到的
 * flag（白名单，未列出即拒绝）或 maxargs=N 上限。策略文件的一行和内联
 * 规则串的一段走同一条路径，都写进当前来源的暂存表。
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

        rule = find_in(g_stage, g_stage_n, name);

        if (!rule)
                rule = stage_add(name);

        free(name);

        *end = saved;
        p = end;

        /*
         * PMT [261231]: 命令之后的 token 是它的 flag 白名单，或
         * maxargs=N 上限；未列出的 flag 一律拒绝。
         */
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

                        stage_add_flag(rule, p, (size_t)(end - p));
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
        policy_stage_commit();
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
        policy_stage_commit();
}

bool policy_empty(void)
{
        return g_policy_n == 0;
}

/*
 * PMT [261231]: 判断单个选项实参是否被白名单放行。长选项接受唯一
 * 前缀和等号形式；短选项按捆绑串逐字母检查（`-rn` 要求 r、n 都在白名单），
 * 粘连值 `-oFILE` 的值字母也按 flag 查，查不到就拒绝，带值的选项要写成
 * 分离形式。`--` 由调用方先行处理，不进入这里。
 */
static bool flag_allowed(char *const *allow, size_t nallow, const char *arg)
{
        if (arg[1] == '-') {
                const char *eq = strchr(arg, '=');
                size_t alen = eq ? (size_t)(eq - arg) : strlen(arg);

                for (size_t j = 0; j < nallow; j++) {
                        const char *rule = allow[j];

                        if (rule[1] != '-')
                                continue;

                        /* getopt_long 接受长选项的唯一前缀。 */
                        if (alen > 2 && alen <= strlen(rule) &&
                            strncmp(arg, rule, alen) == 0)
                                return true;
                }

                return false;
        }

        // PMT [261231]: 单横线多字符选项（find 的 -name/-type 等）必须整串
        // 命中白名单；它们不能进下面的短选项逐字母检查，否则长度大于 2 的
        // 白名单规则永远匹配不到，find 被整个拒绝。
        for (size_t j = 0; j < nallow; j++) {
                const char *rule = allow[j];

                if (rule[1] != '-' && rule[2] != '\0' && strcmp(rule, arg) == 0)
                        return true;
        }

        for (const char *p = arg + 1; *p; p++) {
                bool hit = false;

                for (size_t j = 0; j < nallow; j++) {
                        const char *rule = allow[j];

                        if (rule[1] != '-' && rule[2] == '\0' &&
                            rule[1] == *p) {
                                hit = true;
                                break;
                        }
                }

                if (!hit)
                        return false;
        }

        return true;
}

bool policy_allows(const char *name)
{
        return find_in(g_policy, g_policy_n, name) != NULL;
}

/*
 * PMT [261231]: 返回第一个不在白名单里的选项实参；全部放行返回
 * NULL。同名命令只有一条最终规则：来源内多行并集、来源间交集已在加载
 * 时合并完成。
 */
const char *policy_disallowed_flag(const char *name, char *const argv[],
                                   int start)
{
        struct policy_rule *rule = find_in(g_policy, g_policy_n, name);

        if (!rule)
                return NULL;

        for (int i = start + 1; argv[i]; i++) {
                if (strcmp(argv[i], "--") == 0)
                        break;

                if (argv[i][0] != '-' || argv[i][1] == '\0')
                        continue;

                if (!flag_allowed(rule->allow, rule->nallow, argv[i]))
                        return argv[i];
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
        struct policy_rule *rule = find_in(g_policy, g_policy_n, name);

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

                for (size_t j = 0; j < g_policy[i].nallow; j++) {
                        str_putc(out, ' ');
                        str_puts(out, g_policy[i].allow[j]);
                }

                if (g_policy[i].maxargs >= 0) {
                        char max[32];

                        snprintf(max, sizeof(max), " maxargs=%d",
                                 g_policy[i].maxargs);
                        str_puts(out, max);
                }

                str_putc(out, '\n');
        }
}
