# agentctl

Command-line tooling for controlling agent processes on the server.

## Contents

- [`ptyc`](ptyc/README.md) — policy-gated command runner that hands every child
  a real PTY. It parses and executes the line itself instead of forwarding it to
  `/bin/sh`, and checks `argv[0]` of every command, command substitutions
  included, against a name allow-list. With `--register` it becomes a node of a
  ptyctl hub.
- [`ptyctl`](ptyctl/README.md) — registration hub for ptyc nodes. Nodes connect
  out and report their policy; ptyctl keeps aliases and forwards commands.

## Build

Each tool builds from its own directory:

```sh
cd ptyc && make
cd ptyctl && mvn -o package
```
