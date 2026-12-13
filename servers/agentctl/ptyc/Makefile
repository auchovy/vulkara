CC ?= cc
CFLAGS ?= -O2 -g -Wall -Wextra

SRCS := ptyc.c argparse.c readline.c
HDRS := argparse.h readline.h

ptyc: $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ $(SRCS) -lutil

clean:
	rm -f ptyc

.PHONY: clean
