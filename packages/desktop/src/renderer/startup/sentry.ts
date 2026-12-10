import pkg from "../../../package.json"

/**
 * The About line wears the channel as a suffix: `-local` for a dev run, `-beta` for a beta build,
 * and nothing for production. A dev run pins a synthetic `VULKARA_VERSION` for the CLI service, so
 * local builds report the package version rather than that pin.
 */
export function desktopVersion() {
  const channel = import.meta.env.VITE_VULKARA_CHANNEL
  if (channel === "local") return `${pkg.version}-local`
  const version = import.meta.env.VULKARA_VERSION ?? pkg.version
  return channel === "beta" ? `${version}-beta` : version
}

export async function initializeSentry(version: string) {
  if (!import.meta.env.VITE_SENTRY_DSN) return
  const { init } = await import("@sentry/solid")
  init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE ?? `desktop@${version}`,
    initialScope: {
      tags: {
        platform: "desktop",
      },
    },
    integrations: (integrations) =>
      integrations.filter(
        (integration) =>
          integration.name !== "Breadcrumbs" &&
          !(
            import.meta.env.VULKARA_CHANNEL === "prod" &&
            (integration.name === "GlobalHandlers" || integration.name === "BrowserApiErrors")
          ),
      ),
  })
}
