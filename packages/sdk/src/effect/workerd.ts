export * as VulkaraWorkerd from "./workerd"

import { Layer } from "effect"
import type { Config, Scope } from "effect"
import { WorkerdProfile } from "../internal/workerd"
import { Vulkara } from "./vulkara"

export type Configuration = WorkerdProfile.Configuration

export interface CreateOptions<R = never> extends WorkerdProfile.Options {
  readonly log?: Vulkara.CreateOptions["log"]
  readonly plugins?: Vulkara.CreateOptions["plugins"]
  readonly workspaceProviders?: Vulkara.CreateOptions["workspaceProviders"]
  readonly instances?: Vulkara.CreateOptions<R>["instances"]
}

export const create = <R = never>({ log, plugins, workspaceProviders, instances, ...options }: CreateOptions<R>) => {
  const profile = WorkerdProfile.make(options)
  return Vulkara.create(
    { ...profile.options, log, plugins, workspaceProviders, instances },
    { overrides: profile.replacements },
  )
}

export const layer = <R = never>(
  options: CreateOptions<R>,
): Layer.Layer<Vulkara.Service, Config.ConfigError | Error, Exclude<R, Scope.Scope>> =>
  Layer.effect(Vulkara.Service, create(options))

export type Interface = Vulkara.Interface
export type Requirements = Scope.Scope
