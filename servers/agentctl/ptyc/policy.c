// SPDX-License-Identifier: MIT
/*
 * 策略文件的读取与查询。
 *
 * 每行一个命令名，命令行之后或缩进的续行里是该命令绝不能收到的 flag。
 * 空策略是硬失败：宁可什么都跑不了，也不默认放行。
 */

#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "policy.h"
#include "util.h"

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

void policy_load(const char *path)
{
	FILE *f = fopen(path, "r");

	if (!f)
		die("cannot open policy %s: %s", path, strerror(errno));

	char *line = NULL;
	size_t cap = 0;

	while (getline(&line, &cap, f) != -1) {
		char *p = line;
		struct policy_rule *rule;
		char *end;

		while (*p == ' ' || *p == '\t')
			p++;

		if (*p == '#' || *p == '\n' || *p == '\0')
			continue;

		end = p;
		while (*end && *end != '\n' && *end != ' ' && *end != '\t')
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

		/* 命令之后的 token 是该命令绝不能收到的 flag。 */
		for (;;) {
			while (*p == ' ' || *p == '\t')
				p++;

			if (*p == '#' || *p == '\n' || *p == '\0')
				break;

			end = p;
			while (*end && *end != '\n' && *end != ' ' &&
			       *end != '\t')
				end++;

			if (end - p < 2 || *p != '-')
				die("policy: expected a flag, got '%.*s'",
				    (int)(end - p),
				    p);

			rule->deny = xrealloc(
				rule->deny, sizeof(char *) * (rule->ndeny + 1));
			rule->deny[rule->ndeny++] =
				xstrndup(p, (size_t)(end - p));

			p = end;
		}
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

size_t policy_count(void)
{
	return g_policy_n;
}

const char *policy_name(size_t i)
{
	return g_policy[i].name;
}
