# Services

Independently deployed services supporting Vulkara live here. Runtime packages
and clients live in `packages/`.

| Service                    | Purpose                                | Deployment                       |
| -------------------------- | -------------------------------------- | -------------------------------- |
| [`www`](./www)             | Website and V2 documentation           | `deploy-www.yml`, Wrangler       |
| [`updates`](./updates)     | Release metadata and update selection  | `release.yml`, Wrangler          |
| [`files`](./files)         | Public file distribution at `/files/*` | `deploy-files.yml`, Wrangler     |
| [`changelog`](./changelog) | Release notes at `/changelog`          | `deploy-changelog.yml`, Wrangler |
| [`auchovy`](./auchovy)     | Personal site at `auchovy.com`         | Manual upload to `/app/auchovy/www` |

Directories with a `package.json` are Bun workspaces. Run package commands from
each service's directory. Repository-wide Turbo commands discover them through
`services/*`.
