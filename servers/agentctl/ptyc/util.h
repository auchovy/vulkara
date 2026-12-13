// SPDX-License-Identifier: MIT
#ifndef PTYC_UTIL_H
#define PTYC_UTIL_H

#include <stddef.h>

struct strbuf {
        char *buf;
        size_t len, cap;
};

void die(const char *fmt, ...)
        __attribute__((noreturn, format(printf, 1, 2)));
void warnx(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

void *xmalloc(size_t n);
void *xrealloc(void *p, size_t n);
char *xstrndup(const char *s, size_t n);
char *xstrdup(const char *s);

void str_init(struct strbuf *s);
void str_putc(struct strbuf *s, char c);
void str_putn(struct strbuf *s, const char *p, size_t n);
void str_puts(struct strbuf *s, const char *p);
char *str_take(struct strbuf *s);

void write_all(int fd, const char *p, size_t n);

#endif /* PTYC_UTIL_H */
