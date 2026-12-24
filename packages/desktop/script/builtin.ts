#!/usr/bin/env bun
import { cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"

// Stages the built-in plugin file assets under resources/builtin. Built-in plugins and core tools are compiled into
// the sidecar, so only assets that resolve relative to their own package directory ship as files.
const repo = path.resolve(import.meta.dir, "../../..")

const builtin = path.resolve(import.meta.dir, "../resources/builtin")

await rm(builtin, { recursive: true, force: true })

await mkdir(builtin, { recursive: true })

const playwright = path.dirname(Bun.resolveSync("playwright-core/package.json", path.join(repo, "packages/webright")))

await cp(playwright, path.join(builtin, "webright", "playwright-core"), { recursive: true })

console.log("bundled built-in asset webright/playwright-core")
