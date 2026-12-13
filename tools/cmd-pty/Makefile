CC ?= cc
CFLAGS ?= -O2 -g -Wall -Wextra

SRCS := cmd-pty.c argparse.c readline.c
HDRS := argparse.h readline.h

cmd-pty: $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ $(SRCS) -lutil

clean:
	rm -f cmd-pty

.PHONY: clean
