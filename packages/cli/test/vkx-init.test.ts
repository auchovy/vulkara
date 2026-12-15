import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  derivePluginId,
  displayNameFromDirectory,
  loadSdk,
  resolveSdkRoot,
  scaffold,
  SDK_PACKAGES,
  type SdkManifest,
} from "../src/commands/handlers/vkx/scaffold"

async function fakeSdk(root: string): Promise<SdkManifest> {
  const packages = Object.fromEntries(
    SDK_PACKAGES.map((name) => [name, { version: "3.6.2", tarball: `npm/${name.replace("@", "").replace("/", "-")}-3.6.2.tgz` }]),
  )
  const sdk: SdkManifest = {
    version: "3.6.2",
    effect: "4.1.0",
    packages,
    toolchain: {
      vite: "7.3.7",
      "vite-plugin-solid": "2.11.10",
      "solid-js": "1.9.17",
      "@opentui/core": "0.8.1",
      "@opentui/solid": "0.8.1",
      "@tsconfig/bun": "1.0.9",
      "@types/bun": "1.4.3",
      typescript: "npm:@typescript/typescript6@6.0.2",
    },
  }
  await mkdir(path.join(root, "npm"), { recursive: true })
  await Bun.write(path.join(root, "sdk.json"), JSON.stringify(sdk))
  await Promise.all(Object.values(packages).map((pkg) => Bun.write(path.join(root, pkg.tarball), new Uint8Array())))
  return sdk
}

describe("vkx init", () => {
  test("resolves the SDK from the environment before the executable and install root", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-sdk-"))
    const envSdk = path.join(dir, "env")
    const appSdk = path.join(dir, "app", "sdk")
    const install = path.join(dir, "install")
    const installSdk = path.join(install, "resources", "sdk")
    try {
      await Bun.write(path.join(envSdk, "sdk.json"), "{}")
      await Bun.write(path.join(appSdk, "sdk.json"), "{}")
      await Bun.write(path.join(installSdk, "sdk.json"), "{}")

      expect(resolveSdkRoot({ VULKARA_SDK_ROOT: envSdk }, path.join(dir, "app", "vulkara-cli"))).toBe(envSdk)
      expect(resolveSdkRoot({}, path.join(dir, "app", "vulkara-cli"))).toBe(appSdk)
      expect(resolveSdkRoot({ VULKARA_DIR_ROOT: install }, path.join(dir, "app", "vulkara-cli"))).toBe(appSdk)
      expect(resolveSdkRoot({}, path.join(install, "vkx.exe"))).toBe(installSdk)
      expect(resolveSdkRoot({ VULKARA_DIR_ROOT: install }, path.join(dir, "bin", "vulkara-cli"))).toBe(installSdk)
      expect(() => resolveSdkRoot({}, path.join(dir, "bin", "vulkara-cli"))).toThrow("VULKARA_SDK_ROOT")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("derives a safe plugin id and display name from the directory", () => {
    expect(derivePluginId("My Notes!")).toBe("my-notes")
    expect(derivePluginId("context")).toBe("plugin-context")
    expect(derivePluginId("vulkara.notes")).toBe("plugin-vulkara.notes")
    expect(derivePluginId("!!!")).toBe("my-plugin")
    expect(displayNameFromDirectory("acme-notes")).toBe("Acme Notes")
  })

  test("scaffolds server, gui and tui projects with absolute SDK tarballs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-init-"))
    const sdkRoot = path.join(dir, "sdk")
    try {
      await fakeSdk(sdkRoot)

      for (const template of ["server", "gui", "tui"] as const) {
        const project = path.join(dir, template, "acme-notes")
        const result = await scaffold({ directory: project, template, name: "Acme Notes", sdkRoot })
        expect(result.id).toBe("acme-notes")

        const manifest = await Bun.file(path.join(project, "METAINF")).json()
        expect(manifest.id).toBe("acme-notes")
        expect(manifest.display).toEqual({ name: "Acme Notes", description: expect.any(String) })
        expect(manifest.entry.server).toBe("server/main")
        expect(manifest.entry.gui).toBe(template === "gui" ? "gui/main" : undefined)
        expect(manifest.entry.tui).toBe(template === "tui" ? "tui/main" : undefined)

        const pkg = await Bun.file(path.join(project, "package.json")).json()
        for (const name of SDK_PACKAGES) {
          const expected = `file:${path.join(sdkRoot, "npm", `${name.replace("@", "").replace("/", "-")}-3.6.2.tgz`).replaceAll("\\", "/")}`
          expect(pkg.dependencies[name]).toBe(expected)
          expect(pkg.overrides[name]).toBe(expected)
        }
        expect(pkg.dependencies.effect).toBe("4.1.0")
        expect(pkg.scripts.typecheck).toBe("tsc --noEmit")
        expect(await Bun.file(path.join(project, "server/main.ts")).exists()).toBe(true)
        expect(await Bun.file(path.join(project, "script/build.ts")).exists()).toBe(true)
        expect(await Bun.file(path.join(project, "script/pack.ts")).exists()).toBe(true)
        expect(await Bun.file(path.join(project, "gui/main.tsx")).exists()).toBe(template === "gui")
        expect(await Bun.file(path.join(project, "vite.config.ts")).exists()).toBe(template === "gui")
        expect(await Bun.file(path.join(project, "tui/main.tsx")).exists()).toBe(template === "tui")
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("rejects a non-empty directory and a file path", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-conflict-"))
    const sdkRoot = path.join(dir, "sdk")
    try {
      await fakeSdk(sdkRoot)
      const occupied = path.join(dir, "occupied")
      await Bun.write(path.join(occupied, "keep.txt"), "x")
      await expect(scaffold({ directory: occupied, template: "server", sdkRoot })).rejects.toThrow("not empty")

      const file = path.join(dir, "file.txt")
      await Bun.write(file, "x")
      await expect(scaffold({ directory: file, template: "server", sdkRoot })).rejects.toThrow("Not a directory")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("rejects an incomplete SDK", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-sdk-broken-"))
    try {
      const sdk = await fakeSdk(dir)
      await rm(path.join(dir, sdk.packages["@vulkara/vkx"]!.tarball))
      await expect(loadSdk(dir)).rejects.toThrow("@vulkara/vkx")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
