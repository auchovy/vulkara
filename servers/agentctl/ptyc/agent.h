// SPDX-License-Identifier: MIT
#ifndef PTYC_AGENT_H
#define PTYC_AGENT_H

/*
 * 节点模式：读取 register.conf，主动连到 ptyctl，一直重连。
 * 正常运行时不会返回。
 */
void agent_run(const char *path) __attribute__((noreturn));

/*
 * 由 ptyc.c 实现，agent.c 在子进程里调用，避免把整个执行器导出。
 */
int ptyc_exec(const char *src);

#endif /* PTYC_AGENT_H */
