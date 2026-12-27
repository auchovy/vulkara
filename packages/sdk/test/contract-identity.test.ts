import { expect, test } from "bun:test"
import { EnvironmentDriver } from "@vulkara/kernel/environment/driver"
import { EnvironmentFiles } from "@vulkara/kernel/environment/files"
import { Location as CoreLocation } from "@vulkara/kernel/location"
import { WorkspaceDriver } from "@vulkara/kernel/workspace/driver"
import { SessionInbox as CoreSessionInbox } from "@vulkara/kernel/session/inbox"
import { SessionMessage as CoreSessionMessage } from "@vulkara/kernel/session/message"
import { Agent } from "@vulkara/schema/agent"
import { Config } from "@vulkara/schema/config"
import { Event } from "@vulkara/schema/event"
import { Location } from "@vulkara/schema/location"
import { Model } from "@vulkara/schema/model"
import { Project } from "@vulkara/schema/project"
import { Provider } from "@vulkara/schema/provider"
import { WebSearch } from "@vulkara/schema/websearch"
import { Session } from "@vulkara/schema/session"
import { SessionInbox } from "@vulkara/schema/session-inbox"
import { SessionMessage } from "@vulkara/schema/session-message"
import { Workspace } from "@vulkara/schema/workspace"
import { Worktree } from "@vulkara/schema/worktree"
import { Api } from "@vulkara/server/api"
import { ClientApi, clientNamespace, groupNames, promiseOmitEndpoints } from "@vulkara/protocol/client"
import { compile, emitPromise } from "@vulkara/httpapi-codegen"

const SDK = await import("../src/index")
const SDKEffect = await import("../src/effect")
const CoreAgent = await import("@vulkara/kernel/agent")
const CoreModel = await import("@vulkara/kernel/model")
const CoreProject = await import("@vulkara/kernel/project")
const CoreSession = await import("@vulkara/kernel/session")
const CoreWorktree = await import("@vulkara/kernel/worktree")

test("re-exports canonical contracts directly from Schema", () => {
  expect(SDK.Agent).toBe(Agent)
  expect(SDK.Config).toBe(Config)
  expect(SDK.Event).toBe(Event)
  expect(SDK.Model).toBe(Model)
  expect(SDK.WebSearch).toBe(WebSearch)
  expect(SDK.Session).toBe(Session)
  expect(SDK.Worktree).toBe(Worktree)
  expect(SDK.Workspace).toBe(Workspace)
  expect(Object.keys(SDK).sort()).toEqual([
    "AbsolutePath",
    "Agent",
    "ClientError",
    "Command",
    "Config",
    "Credential",
    "Event",
    "FileSystem",
    "Integration",
    "Location",
    "Model",
    "Vulkara",
    "Permission",
    "PermissionSaved",
    "Project",
    "Prompt",
    "PromptInput",
    "Provider",
    "Pty",
    "Question",
    "Reference",
    "RelativePath",
    "Session",
    "SessionInbox",
    "SessionMessage",
    "Skill",
    "Tool",
    "WebSearch",
    "Workspace",
    "Worktree",
  ])
})

test("Core and Server reuse the authoritative Schema and Protocol values", () => {
  expect(CoreAgent.ID).toBe(Agent.ID)
  expect(CoreLocation.Ref).toBe(Location.Ref)
  expect(CoreModel.Ref).toBe(Model.Ref)
  expect(CoreSession.Info).toBe(Session.Info)
  expect(CoreProject.Current).toBe(Project.Current)
  expect(CoreWorktree.DirectoryUnavailableError).toBeDefined()
  expect(CoreWorktree.List).toBe(Worktree.List)
  expect(CoreWorktree.Info).toBe(Worktree.Info)
  expect(CoreSessionInbox.Item).toBe(SessionInbox.Item)
  expect(CoreSessionInbox.User).toBe(SessionInbox.User)
  expect(CoreSessionInbox.Synthetic).toBe(SessionInbox.Synthetic)
  expect(CoreSessionMessage.Info).toBe(SessionMessage.Info)
  expect(CoreSessionMessage.AssistantText).toBe(SessionMessage.AssistantText)
  expect(Api.groups["server.session"].identifier).toBe("server.session")
  expect(Api.groups["server.project"].identifier).toBe("server.project")
  expect(Object.keys(ClientApi.groups)).toEqual(Object.keys(Api.groups))
  expect(Session.ID.create()).toStartWith("ses_")
  expect(String(Project.ID.global)).toBe("global")
  expect(String(Provider.ID.anthropic)).toBe("anthropic")
  expect(Workspace.ID.create()).toStartWith("wrk_")
})

test("client and Server contracts generate identically", () => {
  const server = compile(Api, { groupNames, omitEndpoints: promiseOmitEndpoints, namespace: clientNamespace })
  const client = compile(ClientApi, { groupNames, omitEndpoints: promiseOmitEndpoints, namespace: clientNamespace })

  expect(emitPromise(client)).toEqual(emitPromise(server))
})

test("re-exports workspace and environment driver contracts from @vulkara/sdk/effect", () => {
  expect(SDKEffect.WorkspaceDriver).toBe(WorkspaceDriver)
  expect(SDKEffect.EnvironmentDriver).toBe(EnvironmentDriver)
  expect(SDKEffect.EnvironmentFiles).toBe(EnvironmentFiles)
})
