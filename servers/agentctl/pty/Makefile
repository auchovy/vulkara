CC ?= cc
CFLAGS ?= -O2 -g -Wall -Wextra

SRCS := pty.c syntax.c policy.c complete.c util.c argparse.c readline.c agent.c
HDRS := argparse.h readline.h syntax.h policy.h complete.h util.h agent.h

pty: $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ $(SRCS) -lutil

clean:
	rm -f pty

.PHONY: clean
