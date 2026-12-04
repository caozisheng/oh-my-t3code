import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectSpecGraphNode } from "./project.ts";

export const SpecLinkKind = Schema.Literals(["parent", "depends-on", "references", "implements"]);
export const SpecEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: SpecLinkKind,
});
export const SpecDiagnostic = Schema.Struct({
  code: Schema.String,
  severity: Schema.Literals(["error", "warning"]),
  paths: Schema.Array(Schema.String),
  ids: Schema.Array(Schema.String),
  message: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
});
export type SpecDiagnostic = typeof SpecDiagnostic.Type;

export class SpecGraphError extends Schema.TaggedError<SpecGraphError>()("SpecGraphError", {
  reason: Schema.Literals([
    "invalid_request",
    "not_found",
    "ambiguous_id",
    "outside_workspace",
    "not_indexable",
    "already_exists",
    "content_conflict",
    "cursor_stale",
    "scan_incomplete",
    "capability_denied",
    "io_error",
  ]),
  paths: Schema.Array(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Spec operation failed: ${this.reason}${this.paths.length ? ` (${this.paths.join(", ")})` : ""}.`;
  }
}

const SpecFilters = {
  type: Schema.optional(Schema.String),
  tag: Schema.optional(Schema.String),
  parent: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  includeCompleted: Schema.optional(Schema.Boolean),
};
const Root = { cwd: TrimmedNonEmptyString };
const Cursor = Schema.optional(Schema.String.check(Schema.isMaxLength(4096)));
const Limit = Schema.optional(
  Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(200)),
);
export const SpecSearchInput = Schema.Struct({
  ...Root,
  ...SpecFilters,
  queries: Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4),
  ),
  limit: Limit,
  cursor: Cursor,
});
export type SpecSearchInput = typeof SpecSearchInput.Type;
export const SpecSearchHit = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  title: Schema.String,
  heading: Schema.String,
  line: Schema.Int,
  endLine: Schema.Int,
  snippet: Schema.String,
  score: Schema.Number,
  ambiguous: Schema.optional(Schema.Boolean),
});
export const SpecSearchResult = Schema.Struct({
  hits: Schema.Array(SpecSearchHit),
  total: Schema.Int,
  revision: Schema.String,
  truncated: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
});
export type SpecSearchResult = typeof SpecSearchResult.Type;
export const SpecGrepInput = Schema.Struct({
  ...Root,
  ...SpecFilters,
  pattern: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  caseSensitive: Schema.optional(Schema.Boolean),
  limit: Limit,
  cursor: Cursor,
});
export type SpecGrepInput = typeof SpecGrepInput.Type;
export const SpecGrepResult = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({ path: Schema.String, line: Schema.Int, snippet: Schema.String }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
  revision: Schema.String,
  truncated: Schema.Boolean,
});
export type SpecGrepResult = typeof SpecGrepResult.Type;
export const SpecGetInput = Schema.Struct({ ...Root, id: TrimmedNonEmptyString });
export type SpecGetInput = typeof SpecGetInput.Type;
export const SpecGetResult = Schema.Struct({
  node: ProjectSpecGraphNode,
  outgoing: Schema.Array(SpecEdge),
  incoming: Schema.Array(SpecEdge),
  contentVersion: Schema.String,
  truncated: Schema.Boolean,
});
export type SpecGetResult = typeof SpecGetResult.Type;
export const SpecSliceInput = Schema.Struct({
  ...Root,
  root: TrimmedNonEmptyString,
  direction: Schema.Literals(["subtree", "ancestors", "neighbors"]),
  depth: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(5)),
  ),
  edge: Schema.optional(SpecLinkKind),
  includeCompleted: Schema.optional(Schema.Boolean),
});
export type SpecSliceInput = typeof SpecSliceInput.Type;
export const SpecSliceResult = Schema.Struct({
  nodes: Schema.Array(ProjectSpecGraphNode),
  edges: Schema.Array(SpecEdge),
  unresolved: Schema.Array(Schema.String),
  revision: Schema.String,
  truncated: Schema.Boolean,
});
export type SpecSliceResult = typeof SpecSliceResult.Type;
export const SpecValidateInput = Schema.Struct({ ...Root, limit: Limit, cursor: Cursor });
export type SpecValidateInput = typeof SpecValidateInput.Type;
export const SpecValidateResult = Schema.Struct({
  diagnostics: Schema.Array(SpecDiagnostic),
  errorCount: Schema.Int,
  warningCount: Schema.Int,
  complete: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
  revision: Schema.String,
});
export type SpecValidateResult = typeof SpecValidateResult.Type;
export const SpecCreateInput = Schema.Struct({
  ...Root,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  type: Schema.Literals([
    "goal-and-requirements",
    "architecture-design",
    "module-design",
    "submodule-design",
    "task-spec",
  ]),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  status: Schema.optional(Schema.Literals(["draft", "active", "stale", "done", "deprecated"])),
  parent: Schema.optional(Schema.String),
  dependsOn: Schema.optional(Schema.Array(Schema.String)),
  references: Schema.optional(Schema.Array(Schema.String)),
  implements: Schema.optional(Schema.Array(Schema.String)),
  covers: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
});
export type SpecCreateInput = typeof SpecCreateInput.Type;
const ListEdit = Schema.Struct({
  "depends-on": Schema.optional(Schema.Array(Schema.String)),
  references: Schema.optional(Schema.Array(Schema.String)),
  implements: Schema.optional(Schema.Array(Schema.String)),
  covers: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
});
export const SpecUpdateInput = Schema.Struct({
  ...Root,
  id: TrimmedNonEmptyString,
  expectedVersion: TrimmedNonEmptyString,
  set: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  remove: Schema.optional(Schema.Array(Schema.String)),
  addList: Schema.optional(ListEdit),
  removeList: Schema.optional(ListEdit),
});
export type SpecUpdateInput = typeof SpecUpdateInput.Type;
export const SpecDeleteInput = Schema.Struct({
  ...Root,
  id: TrimmedNonEmptyString,
  expectedVersion: TrimmedNonEmptyString,
});
export type SpecDeleteInput = typeof SpecDeleteInput.Type;
export const SpecMutationResult = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  contentVersion: Schema.optional(Schema.String),
  changed: Schema.Boolean,
});
export type SpecMutationResult = typeof SpecMutationResult.Type;
