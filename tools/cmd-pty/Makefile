CC ?= cc
CFLAGS ?= -O2 -g -Wall -Wextra

cmd-pty: cmd-pty.c
	$(CC) $(CFLAGS) -o $@ $< -lutil

clean:
	rm -f cmd-pty

.PHONY: clean
