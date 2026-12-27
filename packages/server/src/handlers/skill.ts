import { Skill } from "@vulkara/kernel/skill"
import { SkillLocal } from "@vulkara/kernel/skill/local"
import { Global } from "@vulkara/util/global"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { awaitPlugins, response } from "../location"
import { catalog, mergeSkills } from "../registry"

export const SkillHandler = HttpApiBuilder.group(Api, "server.skill", (handlers) =>
  handlers
    .handle("skill.list", () =>
      Effect.gen(function* () {
        yield* awaitPlugins
        return yield* response(Skill.Service.use((skill) => skill.list()))
      }),
    )
    .handle("skill.local", () =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const skills = yield* Effect.promise(() => SkillLocal.list({ home: global.home }))
        return yield* response(Effect.succeed(skills))
      }),
    )
    .handle("skill.catalog", () =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const local = yield* Effect.promise(() => SkillLocal.list({ home: global.home }))
        // A registry that is down or unconfigured must not take the local catalog with it.
        const published = yield* Effect.promise(() => catalog()).pipe(
          Effect.catch((error) =>
            Effect.logWarning("registry catalog unavailable", { cause: error }).pipe(
              Effect.as({ plugins: [], skills: [] }),
            ),
          ),
        )
        return yield* response(Effect.succeed(mergeSkills(local, published.skills)))
      }),
    ),
)
