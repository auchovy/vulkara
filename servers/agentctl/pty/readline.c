// SPDX-License-Identifier: MIT
/*
 * readline.c - 终端行输入实现
 *
 * UTF-8 终端输入实现，无第三方依赖。
 * 实现常用字符编辑、光标移动、历史记录与 Tab 补全。
 * 支持主流 ESC 控制序列。
 *
 * author: Luo Tiansheng
 * created: 2025/10/24
 */
#define _XOPEN_SOURCE 700
#include "readline.h"
#include <ctype.h>
#include <errno.h>
#include <locale.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>
#include <wchar.h>

#define LINE_BUFF_MAX 4096
#define HISTORY_MAX 128
#define ESC_TIMEOUT_MS 20

struct history
{
        char** lines;
        size_t len;
        size_t max;
};

struct termline
{
        char*       buf;     /* 当前编辑行 */
        const char* prompt;  /* 提示符 */
        int         start;   /* 提示符显示宽度 + 1 */
        int         cursor;  /* 光标所在列 */
        int         maxcol;  /* 当前行最大列宽 */
        int         index;   /* 光标对应的缓冲区字节索引 */
        int         len;     /* 缓冲区字节长度 */
        int         hidx;    /* 历史记录索引 */
        char*       saved;   /* 浏览历史前暂存的当前输入 */
};

static struct history* hist = NULL;
static struct termios  orig;
static int             rl_ready = 0;
static int             have_tty = 0;
static int             raw_active = 0;
static char**          (*rl_completer)(const char* line, int cursor) = NULL;
static unsigned char   pushback[16];
static int             pushback_len = 0;

static void raw_off(void);

static struct history* history_create(void)
{
        struct history* h = calloc(1, sizeof(*h));

        if (!h)
                return NULL;

        h->max = HISTORY_MAX;
        h->lines = calloc(h->max, sizeof(*h->lines));
        if (!h->lines) {
                free(h);
                return NULL;
        }

        return h;
}

static void history_push(struct history* h, const char* line)
{
        char* copy;

        if (!h || !line || !*line)
                return;

        copy = strdup(line);
        if (!copy)
                return;

        if (h->len < h->max) {
                h->lines[h->len++] = copy;
                return;
        }

        free(h->lines[0]);
        memmove(h->lines, h->lines + 1, (h->max - 1) * sizeof(*h->lines));
        h->lines[h->max - 1] = copy;
}

static void term_signal(int sig)
{
        raw_off();
        signal(sig, SIG_DFL);
        raise(sig);
}

static void rl_init(void)
{
        if (rl_ready)
                return;

        rl_ready = 1;
        setlocale(LC_CTYPE, "");
        hist = history_create();

        if (tcgetattr(STDIN_FILENO, &orig) == 0) {
                have_tty = 1;
                atexit(raw_off);
                signal(SIGTERM, term_signal);
                signal(SIGHUP, term_signal);
        }
}

static void raw_on(void)
{
        struct termios raw;

        if (!have_tty || raw_active)
                return;

        raw = orig;
        raw.c_lflag &= ~(ICANON | ECHO | ISIG);
        raw.c_iflag &= ~(IXON | IXOFF);
        raw.c_cc[VMIN] = 1;
        raw.c_cc[VTIME] = 0;
        tcsetattr(STDIN_FILENO, TCSANOW, &raw);
        raw_active = 1;
}

static void raw_off(void)
{
        if (!raw_active)
                return;

        tcsetattr(STDIN_FILENO, TCSAFLUSH, &orig);
        raw_active = 0;
}

static int get_byte(void)
{
        unsigned char c;
        ssize_t n;

        if (pushback_len > 0)
                return pushback[--pushback_len];

        do {
                n = read(STDIN_FILENO, &c, 1);
        } while (n < 0 && errno == EINTR);

        if (n != 1)
                return -1;

        return c;
}

static int get_byte_timeout(int ms)
{
        struct pollfd pfd;
        int r;

        if (pushback_len > 0)
                return pushback[--pushback_len];

        pfd.fd = STDIN_FILENO;
        pfd.events = POLLIN;
        r = poll(&pfd, 1, ms);
        if (r <= 0)
                return -1;

        return get_byte();
}

static void unget_byte(int c)
{
        if (pushback_len < (int) sizeof(pushback))
                pushback[pushback_len++] = (unsigned char) c;
}

static int utf8_lead(unsigned char uc)
{
        return (uc & 0xC0) != 0x80;
}

static int utf8_len(unsigned char uc)
{
        if ((uc & 0x80) == 0x00)
                return 1;
        if ((uc & 0xE0) == 0xC0)
                return 2;
        if ((uc & 0xF0) == 0xE0)
                return 3;
        if ((uc & 0xF8) == 0xF0)
                return 4;
        return 1;
}

static int utf8_char_len(const char* s, int len)
{
        int n = utf8_len((unsigned char) s[0]);

        if (n > len)
                return 1;

        for (int i = 1; i < n; i++)
                if (((unsigned char) s[i] & 0xC0) != 0x80)
                        return 1;

        return n;
}

static int utf8_width(const char* s, int len)
{
        wchar_t wc;
        mbstate_t mbs;
        size_t r;
        int w;

        memset(&mbs, 0, sizeof(mbs));
        r = mbrtowc(&wc, s, (size_t) len, &mbs);
        if (r == (size_t) -1 || r == (size_t) -2)
                return 1;

        w = wcwidth(wc);
        return w < 0 ? 1 : w;
}

static int utf8_total(const char* s, int len)
{
        int total = 0;
        int i = 0;

        while (i < len) {
                int n = utf8_char_len(s + i, len - i);

                total += utf8_width(s + i, n);
                i += n;
        }

        return total;
}

static int utf8_prev(const char* s, int index)
{
        int pos = index - 1;

        while (pos > 0 && !utf8_lead((unsigned char) s[pos]))
                pos--;

        return pos;
}

static void redraw(const struct termline* line)
{
        printf("\x1b[%dG\x1b[K", line->start);
        fwrite(line->buf, 1, (size_t) line->len, stdout);
        printf("\x1b[%dG", line->start + line->cursor);
        fflush(stdout);
}

static void redraw_prompt(const struct termline* line)
{
        printf("%s", line->prompt);
        fwrite(line->buf, 1, (size_t) line->len, stdout);
        printf("\x1b[%dG", line->start + line->cursor);
        fflush(stdout);
}

static void history_load(struct termline* line, const char* text)
{
        size_t n = strlen(text);

        if (n >= LINE_BUFF_MAX)
                n = LINE_BUFF_MAX - 1;

        memcpy(line->buf, text, n);
        line->buf[n] = '\0';
        line->len = (int) n;
        line->index = line->len;
        line->cursor = utf8_total(line->buf, line->len);
        line->maxcol = line->cursor;
        redraw(line);
}

static void history_prev(struct termline* line)
{
        if (!hist || hist->len == 0)
                return;

        if (line->hidx == (int) hist->len) {
                free(line->saved);
                line->saved = strdup(line->buf);
        }

        if (line->hidx > 0)
                line->hidx--;

        history_load(line, hist->lines[line->hidx]);
}

static void history_next(struct termline* line)
{
        if (!hist)
                return;

        if (line->hidx < (int) hist->len)
                line->hidx++;

        if (line->hidx >= (int) hist->len)
                history_load(line, line->saved ? line->saved : "");
        else
                history_load(line, hist->lines[line->hidx]);
}

static void line_reset(struct termline* line)
{
        line->len = 0;
        line->index = 0;
        line->cursor = 0;
        line->maxcol = 0;
        line->buf[0] = '\0';
        line->hidx = hist ? (int) hist->len : 0;
        free(line->saved);
        line->saved = NULL;
        redraw(line);
}

static int line_insert(struct termline* line, const char* text, int n)
{
        int width;

        if (n <= 0 || line->len + n >= LINE_BUFF_MAX)
                return -1;

        memmove(line->buf + line->index + n, line->buf + line->index,
                (size_t) (line->len - line->index + 1));
        memcpy(line->buf + line->index, text, (size_t) n);

        width = utf8_total(text, n);
        line->len += n;
        line->index += n;
        line->cursor += width;
        line->maxcol += width;

        redraw(line);
        return 0;
}

static int put_utf8(struct termline* line, int c)
{
        char tmp[4];
        int n = utf8_len((unsigned char) c);

        tmp[0] = (char) c;

        for (int i = 1; i < n; i++) {
                int b = get_byte_timeout(ESC_TIMEOUT_MS);

                if (b < 0 || ((unsigned char) b & 0xC0) != 0x80) {
                        if (b >= 0)
                                unget_byte(b);
                        n = 1;
                        break;
                }

                tmp[i] = (char) b;
        }

        return line_insert(line, tmp, n);
}

static void backspace(struct termline* line)
{
        int pos;
        int n;
        int width;

        if (line->index <= 0)
                return;

        pos = utf8_prev(line->buf, line->index);
        n = line->index - pos;
        width = utf8_total(line->buf + pos, n);

        memmove(line->buf + pos, line->buf + line->index,
                (size_t) (line->len - line->index + 1));
        line->len -= n;
        line->index = pos;
        line->cursor -= width;
        line->maxcol -= width;

        redraw(line);
}

static void cursor_delete(struct termline* line)
{
        int n;
        int width;

        if (line->index >= line->len)
                return;

        n = utf8_char_len(line->buf + line->index, line->len - line->index);
        width = utf8_total(line->buf + line->index, n);

        memmove(line->buf + line->index, line->buf + line->index + n,
                (size_t) (line->len - line->index - n + 1));
        line->len -= n;
        line->maxcol -= width;

        redraw(line);
}

static void cursor_back(struct termline* line)
{
        int pos;

        if (line->index <= 0)
                return;

        pos = utf8_prev(line->buf, line->index);
        line->cursor -= utf8_total(line->buf + pos, line->index - pos);
        line->index = pos;

        printf("\x1b[%dG", line->start + line->cursor);
        fflush(stdout);
}

static void cursor_fwd(struct termline* line)
{
        int n;

        if (line->index >= line->len)
                return;

        n = utf8_char_len(line->buf + line->index, line->len - line->index);
        line->cursor += utf8_total(line->buf + line->index, n);
        line->index += n;

        printf("\x1b[%dG", line->start + line->cursor);
        fflush(stdout);
}

static void cursor_home(struct termline* line)
{
        line->index = 0;
        line->cursor = 0;

        printf("\x1b[%dG", line->start);
        fflush(stdout);
}

static void cursor_end(struct termline* line)
{
        line->index = line->len;
        line->cursor = line->maxcol;

        printf("\x1b[%dG", line->start + line->cursor);
        fflush(stdout);
}

static void kill_end(struct termline* line)
{
        line->len = line->index;
        line->buf[line->len] = '\0';
        line->maxcol = line->cursor;
        redraw(line);
}

static void kill_line(struct termline* line)
{
        line->len = 0;
        line->index = 0;
        line->cursor = 0;
        line->maxcol = 0;
        line->buf[0] = '\0';
        redraw(line);
}

static void escape(struct termline* line)
{
        int c = get_byte_timeout(ESC_TIMEOUT_MS);
        int n;

        if (c < 0)
                return;

        if (c != '[' && c != 'O')
                return;

        c = get_byte_timeout(ESC_TIMEOUT_MS);
        switch (c) {
        case 'A': history_prev(line); return;
        case 'B': history_next(line); return;
        case 'D': cursor_back(line); return;
        case 'C': cursor_fwd(line); return;
        case 'H': cursor_home(line); return;
        case 'F': cursor_end(line); return;
        default: break;
        }

        if (c < '0' || c > '9')
                return;

        n = c - '0';
        while ((c = get_byte_timeout(ESC_TIMEOUT_MS)) >= '0' && c <= '9')
                n = n * 10 + c - '0';

        if (c != '~')
                return;

        if (n == 1)
                cursor_home(line);
        else if (n == 3)
                cursor_delete(line);
        else if (n == 4)
                cursor_end(line);
}

static int term_columns(void)
{
        struct winsize ws;

        if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &ws) == 0 && ws.ws_col > 0)
                return ws.ws_col;

        return 80;
}

static int word_start(const char* buf, int index)
{
        int i = index;

        while (i > 0) {
                unsigned char c = (unsigned char) buf[i - 1];

                if (isspace(c) || strchr(";|&<>()", c))
                        break;
                i--;
        }

        return i;
}

static void free_candidates(char** cands)
{
        if (!cands)
                return;

        for (int i = 0; cands[i]; i++)
                free(cands[i]);

        free(cands);
}

static char* common_prefix(char** cands, int count)
{
        int n = (int) strlen(cands[0]);
        char* out;

        for (int i = 1; i < count; i++) {
                int j = 0;

                while (j < n && cands[i][j] == cands[0][j])
                        j++;
                n = j;
        }

        out = malloc((size_t) n + 1);
        if (!out)
                return NULL;

        memcpy(out, cands[0], (size_t) n);
        out[n] = '\0';
        return out;
}

static void print_candidates(const struct termline* line, char** cands, int count)
{
        int cols = term_columns();
        int maxlen = 0;
        int per_row;
        int rows;

        for (int i = 0; i < count; i++) {
                int w = utf8_total(cands[i], (int) strlen(cands[i]));

                if (w > maxlen)
                        maxlen = w;
        }

        per_row = cols / (maxlen + 2);
        if (per_row < 1)
                per_row = 1;

        rows = (count + per_row - 1) / per_row;

        fputs("\r\n", stdout);

        for (int r = 0; r < rows; r++) {
                for (int c = 0; c < per_row; c++) {
                        int i = c * rows + r;
                        int w;
                        int pad;

                        if (i >= count)
                                continue;

                        w = utf8_total(cands[i], (int) strlen(cands[i]));
                        pad = maxlen + 2 - w;
                        fwrite(cands[i], 1, strlen(cands[i]), stdout);
                        if (i + rows < count)
                                printf("%*s", pad, "");
                }
                fputs("\r\n", stdout);
        }

        redraw_prompt(line);
}

static void replace_word(struct termline* line, int start, const char* text,
                         int complete)
{
        int tlen = (int) strlen(text);
        int tail = line->len - line->index;
        int sep = complete && !(tlen > 0 && text[tlen - 1] == '/');
        int newlen = start + tlen + sep + tail;

        if (newlen >= LINE_BUFF_MAX)
                return;

        memmove(line->buf + start + tlen + sep, line->buf + line->index,
                (size_t) tail);
        memcpy(line->buf + start, text, (size_t) tlen);

        if (sep)
                line->buf[start + tlen] = ' ';

        line->len = newlen;
        line->buf[newlen] = '\0';
        line->index = start + tlen + sep;
        line->cursor = utf8_total(line->buf, line->index);
        line->maxcol = utf8_total(line->buf, line->len);
        redraw(line);
}

static void tab_complete(struct termline* line)
{
        char** cands;
        char* prefix;
        int start;
        int prefix_len;
        int count;
        int common_len;

        if (!rl_completer)
                return;

        start = word_start(line->buf, line->index);
        prefix_len = line->index - start;
        cands = rl_completer(line->buf, line->index);
        if (!cands)
                return;

        count = 0;
        for (int i = 0; cands[i]; i++) {
                if (strncmp(cands[i], line->buf + start, (size_t) prefix_len) == 0)
                        cands[count++] = cands[i];
                else
                        free(cands[i]);
        }
        cands[count] = NULL;

        if (count == 0) {
                free(cands);
                return;
        }

        if (count == 1) {
                replace_word(line, start, cands[0], 1);
                free_candidates(cands);
                return;
        }

        prefix = common_prefix(cands, count);
        if (!prefix) {
                free_candidates(cands);
                return;
        }

        common_len = (int) strlen(prefix);
        if (common_len > prefix_len) {
                replace_word(line, start, prefix, 0);
                free(prefix);
                free_candidates(cands);
                return;
        }

        print_candidates(line, cands, count);
        free(prefix);
        free_candidates(cands);
}

char* readline(const char* prompt)
{
        struct termline line;
        char buf[LINE_BUFF_MAX];
        int done = 0;
        int eof = 0;
        int c;

        rl_init();

        if (!have_tty) {
                char* tmp = NULL;
                size_t cap = 0;
                ssize_t n = getline(&tmp, &cap, stdin);

                if (n < 0) {
                        free(tmp);
                        return NULL;
                }

                return tmp;
        }

        memset(&line, 0, sizeof(line));
        line.buf = buf;
        line.prompt = prompt;
        line.start = utf8_total(prompt, (int) strlen(prompt)) + 1;
        line.hidx = hist ? (int) hist->len : 0;
        buf[0] = '\0';

        raw_on();
        fputs(prompt, stdout);
        fflush(stdout);

        while (!done) {
                c = get_byte();
                if (c < 0) {
                        eof = 1;
                        break;
                }

                switch (c) {
                case '\r':
                case '\n':
                        fputc('\n', stdout);
                        fflush(stdout);
                        done = 1;
                        break;
                case 0x03:
                        line_reset(&line);
                        break;
                case 0x04:
                        if (line.len == 0) {
                                fputc('\n', stdout);
                        fflush(stdout);
                                eof = 1;
                                done = 1;
                        } else {
                                cursor_delete(&line);
                        }
                        break;
                case 0x01:
                        cursor_home(&line);
                        break;
                case 0x05:
                        cursor_end(&line);
                        break;
                case 0x0b:
                        kill_end(&line);
                        break;
                case 0x15:
                        kill_line(&line);
                        break;
                case 0x7f:
                case 0x08:
                        backspace(&line);
                        break;
                case '\t':
                        tab_complete(&line);
                        break;
                case 0x1b:
                        escape(&line);
                        break;
                default:
                        if (c < 0x20)
                                break;
                        if (put_utf8(&line, c) < 0)
                                fputc('\a', stdout);
                                fflush(stdout);
                        break;
                }
        }

        raw_off();
        free(line.saved);

        if (eof)
                return NULL;

        return strdup(buf);
}

void readline_set_completer(char** (*fn)(const char* line, int cursor))
{
        rl_completer = fn;
}

void add_history(const char* line)
{
        rl_init();
        history_push(hist, line);
}

const char** get_history(size_t* p_size)
{
        rl_init();

        if (!hist) {
                *p_size = 0;
                return NULL;
        }

        *p_size = hist->len;
        return (const char**) hist->lines;
}

void clear(void)
{
        printf("\x1b[2J\x1b[H");
        fflush(stdout);
}
