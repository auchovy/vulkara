// SPDX-License-Identifier: MIT
/*
 * 通用工具：致命错误、分配器、动态字符串、写满描述符。
 */

#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "util.h"

void die(const char *fmt, ...)
{
        va_list ap;

        va_start(ap, fmt);

        fputs("ptyc: ", stderr);
        vfprintf(stderr, fmt, ap);
        fputc('\n', stderr);

        va_end(ap);
        exit(2);
}

void warnx(const char *fmt, ...)
{
        va_list ap;

        va_start(ap, fmt);

        fputs("ptyc: ", stderr);
        vfprintf(stderr, fmt, ap);
        fputc('\n', stderr);

        va_end(ap);
}

void *xmalloc(size_t n)
{
        void *p = malloc(n ? n : 1);

        if (!p)
                die("out of memory");

        return p;
}

void *xrealloc(void *p, size_t n)
{
        void *q = realloc(p, n ? n : 1);

        if (!q)
                die("out of memory");

        return q;
}

char *xstrndup(const char *s, size_t n)
{
        char *p = xmalloc(n + 1);

        memcpy(p, s, n);
        p[n] = '\0';

        return p;
}

char *xstrdup(const char *s)
{
        return xstrndup(s, strlen(s));
}

void str_init(struct strbuf *s)
{
        s->cap = 32;
        s->buf = xmalloc(s->cap);
        s->buf[0] = '\0';
        s->len = 0;
}

static void str_reserve(struct strbuf *s, size_t extra)
{
        if (s->len + extra + 1 <= s->cap)
                return;

        while (s->cap < s->len + extra + 1)
                s->cap *= 2;

        s->buf = xrealloc(s->buf, s->cap);
}

void str_putc(struct strbuf *s, char c)
{
        str_reserve(s, 1);
        s->buf[s->len++] = c;
        s->buf[s->len] = '\0';
}

void str_putn(struct strbuf *s, const char *p, size_t n)
{
        str_reserve(s, n);
        memcpy(s->buf + s->len, p, n);
        s->len += n;
        s->buf[s->len] = '\0';
}

void str_puts(struct strbuf *s, const char *p)
{
        str_putn(s, p, strlen(p));
}

char *str_take(struct strbuf *s)
{
        char *out = s->buf;

        s->buf = NULL;
        s->len = s->cap = 0;

        return out;
}

void write_all(int fd, const char *p, size_t n)
{
        while (n > 0) {
                ssize_t w = write(fd, p, n);

                if (w < 0) {
                        if (errno == EINTR)
                                continue;
                        return;
                }

                p += w;
                n -= (size_t)w;
        }
}
