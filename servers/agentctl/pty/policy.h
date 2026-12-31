// SPDX-License-Identifier: MIT
#ifndef PTY_POLICY_H
#define PTY_POLICY_H

#include <stdbool.h>
#include <stddef.h>

struct strbuf;

void policy_load_default(const char *path);
void policy_load_source(const char *value);
bool policy_empty(void);
bool policy_allows(const char *name);

// PMT [261231]: flag 语义从禁令反转为白名单。返回第一个未被策略允许的
// 选项实参（位置参数与 -- 之后的不检查）；全部允许时返回 NULL。
const char *policy_disallowed_flag(const char *name, char *const argv[], int start);
bool policy_too_many_args(const char *name, char *const argv[], int start,
                          size_t *max);
size_t policy_count(void);
const char *policy_name(size_t i);

/* 按策略文件的写法输出全部规则，供节点注册时上报。 */
void policy_text(struct strbuf *out);

#endif /* PTY_POLICY_H */
