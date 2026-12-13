# ptyctl

Registration hub for [`ptyc`](../ptyc/README.md) nodes.

A ptyc started with `--register` connects out to ptyctl, reports its hostname and
the policy it loaded, and then waits for commands. ptyctl keeps that connection
open, binds a short alias to the node, and forwards commands by alias.

## Build

```sh
mvn -o package
java -jar target/ptyctl.jar help
```

JDK 21, no third-party dependencies.

## Use

Start the hub:

```sh
java -jar target/ptyctl.jar serve --port 7717 --aliases aliases.conf
```

Point each node at it with `register.conf` (one line, `HOST[:PORT]`, port 7717
by default):

```conf
10.0.0.5:7717
```

then start ptyc there with `--register`. Nodes appear automatically:

```sh
java -jar target/ptyctl.jar list
java -jar target/ptyctl.jar list -v          # also print each policy
java -jar target/ptyctl.jar alias web01 web01@10.0.0.7
java -jar target/ptyctl.jar web01 'ls -l /var/log; df -h'
java -jar target/ptyctl.jar exec --addr 10.0.0.5:7717 web01 'uptime'
```

The client address defaults to `$PTYCTL_ADDR`, then `127.0.0.1:7717`. The
`ptyctl ALIAS COMMAND...` shortcut takes the address from that default only;
use `exec --addr ...` or the environment variable to override it.

`NODE` in `alias` may be a node key (`hostname@ip`), a hostname, or another
alias. A hostname that matches more than one node is rejected as ambiguous.

`web01` may be run as a single argument or as several; the arguments are joined
with spaces, so quote anything that needs its own spaces or shell characters:

```sh
java -jar target/ptyctl.jar web01 'printf "a b\n"'
```

Each command runs in its own process on the node: `cd` and shell variables do
not carry over between commands. Only one command runs per node at a time;
another client waits for the lock.

## Aliases

`aliases.conf` holds one `alias node-key` per line. Entries are written with an
atomic rename, so a crash cannot leave a half-written file. Aliases survive
restarts and are listed as `offline` while their node is not connected.

A node key is `hostname@source-ip`. The IP comes from the connection, not from
the node, and it is part of the key: after a DHCP change the same host is a new
node and the alias must be rebound. Do not register two hosts with the same
name from the same IP; the second connection replaces the first.

## Protocol

Line-oriented text, one frame per line, fields separated by spaces, payloads in
base64 (`-` for empty). Nodes and clients share the port; the first line decides
which one it is.

| Direction | Frame | Meaning |
| --- | --- | --- |
| node → hub | `HELLO 1 <hostname> <policy>` | register |
| hub → node | `OK <key>` | accepted |
| hub → node | `EXEC <id> <command>` | run a command |
| node → hub | `OUT <id> <data>` | output chunk |
| node → hub | `DONE <id> <code>` | command finished |
| hub → node | `PING` / node → hub `PONG` | keepalive, every 30s |
| client → hub | `LIST` / `LISTV` | list nodes |
| client → hub | `ALIAS <name> <node>` | bind an alias |
| client → hub | `UNALIAS <name>` | remove an alias |
| client → hub | `EXEC <node> <command>` | run through the hub |

A node that sends nothing for 90 seconds is dropped. While a command runs, the
node keeps answering `PING`; if a client disappears mid-command, the hub closes
the node connection and ptyc kills the command's process group and reconnects.

## Security

There is no authentication. Anyone who can reach the port can run any command
the node's policy allows on every registered node, and can rebind aliases. Run
ptyctl on a management network, and keep ptyc's policy as narrow as the job
allows. A policy entry for `cat` means every file that user can read; do not run
ptyc as root.
