# ptyctl

Registration hub for [`pty`](../pty/README.md) nodes, with a web console and a
small HTTP API for agents.

A pty started with `--register` connects out, reports its hostname and the
policy it loaded, and waits for commands. ptyctl keeps that connection open,
groups nodes into projects, and executes commands either from the CLI or
over HTTP.

## Build

```sh
mvn -o package
java -jar target/ptyctl.jar help
```

JDK 21, no third-party dependencies. The console is embedded in the jar.

## Start

```sh
java -jar target/ptyctl.jar serve \
    --data /var/lib/ptyctl \
    --node-token "$(head -c16 /dev/urandom | xxd -p)"
```

- `--port` (default 7717) is the node and client protocol.
- `--http-port` (default 7718) serves the console and the agent API.
- `--bind` defaults to `0.0.0.0`.
- `--data` holds `users.conf`, `tokens.conf`, `apps.json`, `aliases.conf` and
  `hosts.conf`.

On the first start, when there are no accounts, ptyctl creates `admin` with a
random password and prints it once:

```
ptyctl: no accounts yet; created admin
ptyctl: admin password: 4fqwf3vmwevu8yvsgt
```

Change it in the console, or reset it on the hub host with
`java -jar ptyctl.jar passwd admin`. Data files are written atomically with mode
0600. A malformed record in `users.conf` or `tokens.conf` is reported as
`file:line` and makes `serve` exit with status 1 instead of silently skipping
it.

Logins are limited to 4 concurrent password checks; after 10 failures for the
same source IP or username within 5 minutes, `POST /api/login` returns 429.
Passwords must be 8–256 characters. Token labels must be 1–64 printable
characters (control characters such as tab and newline are rejected).

### Nodes

`pty --gettok` writes a 32-character node token to `register.conf`. Put the same
value in `--node-token`, and every node must present it in `HELLO` or the hub
refuses the connection. Without `--node-token` any host that can reach the port
may register, which is only safe when the port is private.

```conf
10.0.0.5:7717
token 0123456789abcdef0123456789abcdef
```

Start pty there with `--register`. Nodes appear as `hostname@source-ip`; the IP
comes from the connection, not from the node, so a DHCP change makes it a new
node. If a node with the same key is already connected, the new connection is
refused and the existing one stays up; reconnect storms cannot evict a healthy
node.

## Console

`http://hub:7718/` is a single page, styled after the Vulkara website: dark
curtain, red accents, monospace labels, no framework.

- **项目** — create a project, write the prompt agents will read, and give each
  service a prompt and a set of node keys. The node picker lists connected
  nodes.
- **节点** — connected nodes, their aliases, and which projects reference
  them. Nodes that ever registered stay listed as offline with their last-seen
  time. A node that appears in no project cannot be executed by a non-admin.
- **账号** — create accounts, set passwords, and grant projects. `admin`
  manages everything; a normal account only sees and runs what it was granted.
- **令牌** — named bearer tokens for agents. The value is shown once; only its
  SHA-256 is stored. Revoking a token or deleting its account takes effect on
  the next request.

Sessions live in memory: restarting ptyctl logs browsers out. Tokens are stored
on disk and survive restarts.

## Agent API

Two ways to authenticate, same authorization rules:

```http
Authorization: Bearer pctl_57125b20589333775e46eeb2c2e5d543
```

or the console's session cookie.

### `GET /projects/list`

Projects this caller may use:

```json
{"projects":[{"id":1,"name":"订单系统"}]}
```

### `GET /prompts?id=1`

One project as a `text/markdown` brief for agents. The project prompt and each
service prompt are embedded as written; every service lists its node keys.

```markdown
# 订单系统

项目 #1，2 个服务，3 个节点

订单系统的 auth、sync、order 服务。只读操作优先。

## auth

只读登录服务，数据在 `/app/auth`。

节点：
- `web01@10.0.0.7`

## sync

同步任务入口。

节点：
- `web02@10.0.0.8`
- `web03@10.0.0.9`
```

### `POST /exec`

```json
{
  "project": 1,
  "service": "auth",
  "command": "cd /tmp && ls -l",
  "timeout": 300
}
```

`service` may be omitted to run on every node in the project. `keys` may be
given instead, but only with keys that belong to the project. The command is
one line, passed to pty as-is; it is not split by the hub. `timeout` is in
seconds (default 300, maximum 3600).

All nodes run in parallel and the response keeps their order:

```json
{
  "project": 1,
  "results": [
    {
      "key": "web01@10.0.0.7",
      "code": 0,
      "output": "total 8\n...",
      "truncated": false,
      "error": null
    }
  ]
}
```

`error` is set instead of a result when the node is offline, not authorized, or
timed out. `truncated` means the output hit the 1 MiB cap. A timeout cancels
just that command: pty kills its process group, and the node connection stays
up.

Commands are multiplexed over one node connection by id, so a long-running
command does not block other commands on the same node; at most 32 commands run
at once per node.

## CLI

The CLI authenticates with the same tokens. Keep one in `$PTYCTL_TOKEN`:

```sh
export PTYCTL_TOKEN=pctl_...
java -jar ptyctl.jar list
java -jar ptyctl.jar list -v
java -jar ptyctl.jar alias web01 web01@10.0.0.7
java -jar ptyctl.jar web01 'ls -l /var/log; df -h'
java -jar ptyctl.jar exec --addr 10.0.0.5:7717 web01 'uptime'
```

The client address defaults to `$PTYCTL_ADDR`, then `127.0.0.1:7717`. `--token`
overrides the environment. The `ptyctl ALIAS COMMAND...` shortcut only reads
those defaults; use `exec --addr` to override.

`alias`, `unalias` and the address defaults are for admins. `list` shows a
normal account only the nodes its projects reference. `NODE` may be a key, a
hostname, or an alias; a hostname matching more than one node is ambiguous.

Manage tokens on the hub host, without the console:

```sh
java -jar ptyctl.jar token add ci-runner --user ops
java -jar ptyctl.jar token list
java -jar ptyctl.jar token rm 1a2b3c4d
```

## Protocol

Line-oriented text, one frame per line, fields separated by spaces, payloads in
base64 (`-` for empty). Nodes and clients share the port; the first line decides
which one it is.

| Direction | Frame | Meaning |
| --- | --- | --- |
| node → hub | `HELLO 2 <hostname> <policy> <token>` | register with a node token |
| node → hub | `HELLO 1 <hostname> <policy>` | register, accepted only without `--node-token` |
| hub → node | `OK <key>` | accepted |
| hub → node | `EXEC <id> <command>` | run a command |
| hub → node | `CANCEL <id>` | kill the process group of a running command |
| node → hub | `OUT <id> <data>` | output chunk |
| node → hub | `DONE <id> <code>` | command finished |
| node → hub | `ERR <id> <message>` | command could not start |
| hub → node | `PING` / node → hub `PONG` | keepalive and latency probe, every 5s |
| client → hub | `AUTH <token>` | first line of every client connection |
| client → hub | `LIST` / `LISTV` | list nodes |
| client → hub | `ALIAS <name> <node>` | bind an alias |
| client → hub | `UNALIAS <name>` | remove an alias |
| client → hub | `EXEC <node> <command>` | run through the hub |

A client that sends anything before `AUTH` is rejected. A node that sends
nothing for 90 seconds is dropped. While commands run the node keeps answering
`PING`. If a client disappears mid-command or a request times out, the hub sends
`CANCEL <id>` and pty kills that command's process group; the node connection
stays up. If the node connection itself drops, pty kills every running process
group and reconnects. Protocol lines are
bounded at 4 MiB (256 KiB for the first line); an oversized line closes the
connection before it can exhaust memory.

## Security

- The node policy is still the last gate. ptyctl never widens it, and a refused
  command comes back as pty's exit status with the reason in `output`.
- A node becomes reachable only when a project lists its key. A non-admin
  can execute only keys from projects it was granted; an admin can execute
  any connected node.
- `--node-token` authenticates the node fleet. It is one shared secret, so it
  proves "an operator installed this", not which host it is.
- The console speaks plain HTTP. Put it behind TLS, or keep the ports on a
  management network. Bearer tokens travel in a header and are readable by
  anyone on the path.
- Commands run as the pty user. Do not run pty as root, and keep its policy as
  narrow as the job allows: an entry for `cat` means every file that user can
  read.
- Data files (`users.conf`, `tokens.conf`, `apps.json`, `aliases.conf`,
  `hosts.conf`) are replaced atomically with mode 0600; account and token
  updates are validated in full before anything is written.
