// SPDX-License-Identifier: MIT
#ifndef PTYC_POLICY_H
#define PTYC_POLICY_H

#include <stdbool.h>
#include <stddef.h>

struct strbuf;

void policy_load_default(const char *path);
void policy_load_source(const char *value);
bool policy_empty(void);
bool policy_allows(const char *name);
const char *policy_denied_flag(const char *name, char *const argv[], int start);
size_t policy_count(void);
const char *policy_name(size_t i);

/* 按策略文件的写法输出全部规则，供节点注册时上报。 */
void policy_text(struct strbuf *out);

#endif /* PTYC_POLICY_H */
