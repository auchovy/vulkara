# pty

A small C program that runs a command line through a **name allow-list** and
hands each child a real PTY. It parses and executes the line itself; it never
passes anything to `/bin/sh`.

## Why not `sh -c`

If you parse the line, check it, then hand the string to a shell, the allow-list
is decorative: `$(...)`, `env`, `sh -c`, `xargs`, `find -exec` all get through.
`pty` owns the language instead:

- every simple command's `argv[0]` is checked, including commands produced by
  `$(...)` and `` `...` ``, which are parsed and executed recursively through
  the same checker;
- a command word with `/` is resolved with `realpath(3)` and must match a path
  rule in the policy; `./ls` and `/tmp/ls` are rejected unless that exact
  resolved path is allowed;
- bare names are looked up in the fixed `PTY_PATH` (or the built-in default),
  not the caller's `PATH`; a directory or executable that is not owned by root
  or the current user, or is writable by group or others, is skipped;
- expansion happens first, so `"r"m`, `\rm` and `$VAR` are all checked after
  they resolve to a name;
- an assignment prefix (`FOO=bar cmd`) is rejected: it would `setenv` into the
  child, and variables such as `LD_PRELOAD` or `PTY_PATH` would bypass the
  allow-list. A statement that is only assignments (`PIDS=$(...)`) still sets a
  variable for the rest of the line.

## Build

```sh
make
```

`argparse.c` and `readline.c` are vendored from gminix (MIT): option parsing and
the interactive line editor have no external dependency.

The sources are split by role: `policy.c` reads the policy, `syntax.c` lexes and
parses, `complete.c` builds completion candidates, `agent.c` implements the
ptyctl node protocol, `util.c` holds the error helpers and small utilities, and
`pty.c` keeps expansion, execution and the REPL.

## Use

```sh
./pty -h
./pty --policy policy.conf -c 'ls | wc -l'
./pty --policy policy.conf <<'EOF'
echo a; echo b
cat /etc/hosts | head -5
EOF
```

Without `-c`, it reads stdin. Interactive use prints a `pty>` prompt with
line editing, Up/Down history and Tab completion. The command word is completed
from the policy. Arguments are completed as paths: a directory gets a trailing
`/` so another Tab descends into it, and `cd` offers directories only. Names
the parser would split are backslash-escaped. Completion does not look inside
quotes and does not expand `~` itself; a leading unquoted `~` is resolved to
`HOME` for the directory lookup, and candidates keep the `~` you typed.

`cd` is a builtin and changes the runner's own directory, so
`cd / && ls -l` really lists `/`. It takes at most one argument (`cd -` goes
back via `OLDPWD`) and refuses redirection or a pipeline slot, since neither
would leave the change in effect. Like every command it still has to be in the
policy.

`[` and `test` are builtins as well, but pty evaluates them itself: they stat
paths and compare strings or integers, never exec, and are not policy entries.

`exit` and `clear` work at the prompt only: `exit` leaves the REPL with the
status of the last command, `clear` erases the screen. `-c` and piped input do
not recognize them; there they are ordinary names and the policy decides.

## ptyctl node

`--register` makes pty a node of a [`ptyctl`](../ptyctl/README.md) hub instead
of a runner:

```sh
./pty --register
```

It reads `register.conf` from the working directory: a line with the ptyctl
`HOST[:PORT]` (port 7717 by default, IPv6 in brackets), then an optional
`token <node-token>` line. Blank lines and `#` comments are allowed. pty
connects out, reports its hostname, the effective policy and the token, then
reconnects a few seconds after the hub goes away. See `register.conf.example`.

`--gettok` writes a fresh 32-character token into `register.conf` and prints it:

```sh
./pty --gettok
```

The file is replaced atomically with mode 0600. The same value goes into the
hub's `--node-token`; without it the hub refuses the connection.

Each remote command runs in a fresh child, so `cd` and variables do not survive
between commands. stdin is `/dev/null`, the PTY stays off, and output streams
back as plain text. The policy, including path rules and allowed flags, is the
one loaded at startup; edit `policy.conf` and restart the node to change it.

If the hub connection drops while a command is running, pty kills the whole
process group before reconnecting, so a cancelled command does not keep running.

`--register` cannot be combined with `-c` or `--gettok`. The node token only
identifies the fleet to the hub; the policy is the gate for every command, and
the hub decides which account may reach which node.

## Policy

Sources are loaded in order: `policy.conf` in the working directory if it
exists, then `PTY_POLICY` if set, then `--policy`. Within one source, rules for
the same command are unioned (a whitelist may wrap across lines). Across
sources, a command keeps only the flags present in every source and the
smallest `maxargs`; a later source can only tighten, never loosen.

A policy file holds one rule per line. The first token is the name; every token
after it is a flag that command may receive (an unlisted flag is denied), or
`maxargs=N`, a cap on the number of positional arguments.

```conf
ls -a -l -h -r
ls --all --human-readable
grep -i -n -v -o
sort -u -n -r -k -t
uniq -c -d -u maxargs=1
find -name -type -maxdepth -print
```

`maxargs` covers the commands that write through a positional argument no flag
names: `uniq INPUT OUTPUT` truncates OUTPUT, so it gets `maxargs=1`. The count
skips options and `--`, but it does not know which options take a value, so
`uniq -f 2 FILE` counts as two arguments; write `-f2` or
`--skip-fields=2`.

`--policy` (and `PTY_POLICY`) also takes an inline rule string, separated by
`;` (newlines work too), when the value is not an existing regular file:

```sh
./pty --policy 'ls;cat;grep -o' -c 'ls | wc -l'
```

An existing file wins over inline parsing, so a single inline rule that is a
path to an existing file needs a trailing `;` or another rule. A `;` in a path
or flag cannot be expressed inline; put such rules in a file.

An empty rule set after all sources is a hard failure — it refuses to run
anything rather than defaulting to allow.

Flags are matched against the command's arguments; a flag not listed for the
command is denied:

- long options accept `--option=value` and an unambiguous prefix (`--outp` for
  `--output`);
- short options are checked letter by letter, so `-rn` requires both `r` and `n`
  to be listed; a glued value (`-n10`, `-d:`) is checked the same way, so write
  value-taking options as separate arguments (`-n 10`, `-d :`);
- single-dash multi-letter options (`find -name`) are matched as a whole token;
- arguments after `--` are not options and are not checked.

Matching is textual, so an unlisted-looking value can be rejected too (a value
starting with `-` is checked as if it were an option); that is the safe
direction.

A name that starts with `/` is a path command. Both the entry and the command
word are resolved with `realpath(3)` before they are compared, so with
`/opt/tools/foo` in the policy, `cd /opt/tools && ./foo` runs it, while the same
word in another directory resolves elsewhere and is denied. A path entry must
exist when the policy is read, and an entry with a slash but no leading `/` is
rejected. Bare names are searched only in `PTY_PATH` (default
`/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`); empty entries and directories
or files owned by another user or writable by group/others are skipped. On
systems where a local package manager made `/usr/local/bin` group-writable,
point `PTY_PATH` at a trusted directory or tighten that directory. The entry
trusts the file at that path, so point it at a directory the agent cannot
write. A policy line may use CRLF; `\r` is treated as whitespace.

A syntax error prints `pty: ...`, returns status 2, and in the REPL returns to
the prompt instead of exiting. An assignment-only statement takes the status
of its last command substitution (`X=$(false)` leaves `$?` at 1).

Keep out of the policy anything that can execute another program (`sh`, `env`,
`sudo`, `xargs`, `awk`, `perl`, `python`, ...). `find` is fine as long as the
whitelist does not include `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete` or
the `-fprint*` family. The list only controls which program runs, not what that
program may read or write; if `cat` is allowed, every file `cat` can open is
readable. Do not list write-capable flags such as `sort -o` or `file -C`, and
do not list `curl`: its URL and option values are free arguments, so `$()` or
`@file` can send any readable file out. A program whose scripts act on their
own cannot be made safe this way and stays out: `sed` writes with `w` and
executes with `s///e`, neither of which is a flag.
The language itself offers no `>`, so it cannot be used to write one.

## Syntax

| Feature | Behavior |
| --- | --- |
| `;` | sequence |
| `&&` `\|\|` | conditional on previous status |
| `\|` | pipeline via `pipe(2)` |
| `for VAR in WORDS; do ...; done` | loop over the expanded word list |
| `if LIST; then ...; [elif ...] [else ...] fi` | conditional |
| `*` `?` `[` | `glob(3)` for unquoted words; no match keeps the literal |
| `<` | input redirection via `open(2)` |
| `N<` `N>&M` `N<&M` | numbered descriptors |
| `'...'` `"..."` `\` | quoting |
| `$VAR` `${VAR}` `$?` `$$` | variable expansion |
| `~` `~/` | leading unquoted tilde becomes `HOME`; `~user` is not expanded |
| `$(...)` `` `...` `` | command substitution, recursively checked |
| `[ ... ]` `test` | builtin expression; not a policy entry |

## Deliberately not supported

- **Output redirection.** `>`, `>>` and `N>` are rejected by the lexer. An
  allow-listed command must not be able to write files behind the policy's
  back. `<` and `2>&1` stay; neither creates or truncates a file.
- **Word splitting.** `$X` is still one argument. Glob is explicit and only
  applies to unquoted `*`, `?` and `[`; `"$X"` and `\*` stay literal. Because
  `$(...)` is not split, `for x in $(...)` runs once with the whole output;
  use a glob to iterate over files.
- **`while` / `until`.** Only `for` over a finite word list. A runaway loop
  would occupy the node's single execution slot, and `tail -f` already can.
- **Compound commands in a pipeline.** A pipeline element is a simple command;
  `for ... | cat` does not parse. Run the pipeline inside the loop body.
- **Interactive / full-screen programs** (`less`, `vi`/`vim`, `top`, `ssh`, ...).
  stdin is `/dev/null` and no key input is forwarded; the PTY exists so ordinary
  commands see a terminal (colors, line buffering), not to run full-screen programs.
- **Heredocs and background jobs.**

## PTY mode

Every command runs against a real PTY so programs see `isatty` and behave as if
attached to a terminal. This is not a terminal emulator: there is no screen
handling, no escape parsing and no colour. The PTY is configured with `ECHO` and
`ONLCR` off, so input is not echoed and `\n` is not rewritten to `\r\n`, and the
child gets `TERM=dumb` plus `NO_COLOR=1` so it emits plain text.

`--pty=always` is the default. `--pty=never` disables the PTY; `--pty=auto` only
enables it when stdout is a terminal.
