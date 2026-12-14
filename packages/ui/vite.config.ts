import { defineConfig } from "vite"
import solidPlugin from "vite-plugin-solid"
import { iconsSpritesheet } from "vite-plugin-icons-spritesheet"
import fs from "fs"

export default defineConfig({
  plugins: [
    solidPlugin(),
    providerIconsPlugin(),
    // File icons load their SVGs on demand through `import.meta.glob`; the spritesheet this
    // plugin used to build is no longer read, so only the provider spritesheet is generated.
    iconsSpritesheet([
      {
        withTypes: true,
        inputDir: "src/assets/icons/provider",
        outputDir: "src/components/provider-icons",
        formatter: "prettier",
        iconNameTransformer: (iconName) => iconName,
      },
    ]),
  ],
  server: { port: 3001 },
  build: {
    target: "esnext",
  },
  worker: {
    format: "es",
  },
})

function providerIconsPlugin() {
  return {
    name: "provider-icons-plugin",
    configureServer() {
      void fetchProviderIcons()
    },
    buildStart() {
      void fetchProviderIcons()
    },
  }
}

async function fetchProviderIcons() {
  const url = process.env.VULKARA_MODELS_URL || "https://vulk.auchovy.com/models"

  const providers = await fetch(`${url}/api.json`)
    .then((res) => (res.ok ? res.json() : undefined))
    .then((json) => (json ? Object.keys(json) : undefined))
    .catch(() => undefined)

  // A missing catalog is not a build failure: the icons are decorative and the
  // committed set already covers the providers this build ships with.
  if (!providers) return

  await Promise.all(
    providers.map((provider) =>
      fetch(`${url}/logos/${provider}.svg`)
        .then((res) => (res.ok ? res.text() : undefined))
        .then((svg) => {
          if (svg) fs.writeFileSync(`./src/assets/icons/provider/${provider}.svg`, svg)
        })
        .catch(() => undefined),
    ),
  )
}
