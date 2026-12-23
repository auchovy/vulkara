import { Skill } from "@vulkara/schema/skill"
import { Location } from "@vulkara/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const SkillGroup = HttpApiGroup.make("server.skill")
  .add(
    HttpApiEndpoint.get("skill.list", "/api/skill", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Skill.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "skill.list",
          summary: "List skills",
          description: "Retrieve currently registered skills.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("skill.local", "/api/experimental/skill/local", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Skill.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.skill.local",
          summary: "List local skill bundles",
          description:
            "Experimental: may change without compatibility guarantees. List every skill in the local discover directory, parsed from its SKILL.md.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("skill.catalog", "/api/experimental/skill/catalog", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Skill.CatalogEntry)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.skill.catalog",
          summary: "List the skill catalog",
          description:
            "Experimental: may change without compatibility guarantees. List this machine's local skill bundles merged with the ones the configured registry publishes.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "skill",
      description: "Experimental skill routes.",
    }),
  )
