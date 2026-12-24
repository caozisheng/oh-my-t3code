import * as Struct from "effect/Struct";
import * as Contracts from "@t3tools/contracts/specGraph";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as SpecGraphService from "../../../spec/SpecGraphService.ts";
import * as SpecMcpService from "./SpecMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const scope = {
  folderPath: Schema.optional(
    Schema.String.annotate({
      description: "One of this thread's workspace folders. Defaults to its working directory.",
    }),
  ),
};
const dependencies = [
  SpecMcpService.SpecMcpService,
  SpecGraphService.SpecGraphService,
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];
const failure = Schema.Union([Contracts.SpecGraphError, OrchestratorMcpFailure]);
const enabled = McpInvocationContext.hiddenFromOutsideClients;
export const SpecToolkit = Toolkit.make(
  Tool.make("spec_search", {
    description:
      "Find governing spec sections by words. Returns ranked file/line locations and snippets; read prose with normal file tools. Several query phrasings can improve recall.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecSearchInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecSearchResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_grep", {
    description:
      "Find literal text in project specs, with optional metadata filters. Continue with nextCursor and identical arguments; restart if the snapshot changed.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecGrepInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecGrepResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_get", {
    description:
      "Read a spec's metadata, resolved path, relationships and contentVersion. Duplicate ids are errors. Read the prose with normal file tools.",
    parameters: Schema.Struct({ ...scope, id: Contracts.SpecGetInput.fields.id }),
    success: Contracts.SpecGetResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_graph", {
    description:
      "Walk a bounded spec subtree, ancestors or neighbors. Depth defaults to 1 and is at most 5. Includes relationship directions and unresolved targets.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecSliceInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecSliceResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_validate", {
    description:
      "Report duplicate ids, missing links, parent cycles and incomplete scans. A partial scan is never proof that the graph is valid. Page using nextCursor.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecValidateInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecValidateResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_create", {
    description:
      "Create a root-relative Markdown spec with frontmatter and heading stubs, refusing existing files or ids. Requires Full access/default. Edit prose with normal file tools.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecCreateInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecMutationResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Idempotent, false)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_update", {
    description:
      "Update frontmatter only; preserves prose, YAML comments and unknown fields. First spec_get for expectedVersion. Never rename id. Use addList/removeList for lists. Requires Full access/default.",
    parameters: Schema.Struct({
      ...scope,
      ...Struct.omit(Contracts.SpecUpdateInput.fields, ["cwd"]),
    }),
    success: Contracts.SpecMutationResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, false)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("spec_delete", {
    description:
      "Delete the spec file, without deleting references to it. First spec_get for expectedVersion. Retire finished task specs with status done instead. Only delete when requested. Requires Full access/default.",
    parameters: Schema.Struct({
      ...scope,
      id: Contracts.SpecDeleteInput.fields.id,
      expectedVersion: Contracts.SpecDeleteInput.fields.expectedVersion,
    }),
    success: Contracts.SpecMutationResult,
    failure,
    dependencies,
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, enabled),
);
