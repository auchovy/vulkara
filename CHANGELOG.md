# Changelog

## 3.6.1

### Desktop

#### Fixes

- A session's side panel no longer stays painted over other pages. Its browser page is a native view that no CSS hides, so it kept showing after you switched to another session, or left for Home or Settings, whenever the panel was still open in the session you left. A session that is not the routed one now reports its panels as off screen, which hides the native view; returning to the session shows it again where it was.

## 3.6.0

### Core

#### Breaking changes

- Session collaboration tools are renamed to a single word each: `session.create` → `create`, `undo` → `recall`, and `redirect` → `steer`. A permission action is the tool name, so an existing agent `deny` or `ask` entry naming the old tools no longer matches and must be updated. There are no aliases.
- `deliver` always queues and no longer accepts a `delivery` argument. To change what a session is already doing, call `steer`.
- `steer` no longer claims to supersede earlier deliveries, which it never cancelled.
- `queue` only inspects an inbox. Withdrawing an undelivered message is done with `recall`, which checks that the caller sent it.

#### Known limitations

- `create`, `sessions`, `transcript`, `queue`, `deliver`, `steer`, `recall`, and `fork` are built in and appear in the model's tool list under those bare single-word names.
- A tool is registered under its effective name and the newest registration wins. A third-party plugin or MCP server can therefore register a tool with one of those names, replace the built-in implementation, and get no error or warning.

#### Improvements

- Added `transcript` to read a session's messages with cursor pagination, and `queue` to inspect the work a session still has waiting.
