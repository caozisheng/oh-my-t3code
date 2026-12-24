import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { SpecGraphError } from "@t3tools/contracts/specGraph";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as SpecGraphService from "../../../spec/SpecGraphService.ts";
import * as SpecGraphMutations from "../../../spec/SpecGraphMutations.ts";
import * as SpecMcpService from "./SpecMcpService.ts";
import { SpecToolkit } from "./tools.ts";

const make = Effect.gen(function* () {
  const specs = yield* SpecGraphService.SpecGraphService;
  const mutations = yield* Effect.serviceOption(SpecGraphMutations.SpecGraphMutations);
  const session = yield* SpecMcpService.SpecMcpService;
  return {
    spec_search: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        return yield* specs.search({
          ...input,
          cwd: yield* session.root(
            yield* McpInvocationContext.McpInvocationContext,
            input.folderPath,
          ),
        });
      }),
    ),
    spec_grep: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        return yield* specs.grep({
          ...input,
          cwd: yield* session.root(
            yield* McpInvocationContext.McpInvocationContext,
            input.folderPath,
          ),
        });
      }),
    ),
    spec_get: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        return yield* specs.get({
          ...input,
          cwd: yield* session.root(
            yield* McpInvocationContext.McpInvocationContext,
            input.folderPath,
          ),
        });
      }),
    ),
    spec_graph: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        return yield* specs.slice({
          ...input,
          cwd: yield* session.root(
            yield* McpInvocationContext.McpInvocationContext,
            input.folderPath,
          ),
        });
      }),
    ),
    spec_validate: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        return yield* specs.validate({
          ...input,
          cwd: yield* session.root(
            yield* McpInvocationContext.McpInvocationContext,
            input.folderPath,
          ),
        });
      }),
    ),
    spec_create: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(mutations))
          return yield* new SpecGraphError({ reason: "capability_denied", paths: [] });
        return yield* mutations.value.create(
          {
            ...input,
            cwd: yield* session.root(
              yield* McpInvocationContext.McpInvocationContext,
              input.folderPath,
            ),
          },
          session.authorizeWrite(yield* McpInvocationContext.McpInvocationContext),
        );
      }),
    ),
    spec_update: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(mutations))
          return yield* new SpecGraphError({ reason: "capability_denied", paths: [] });
        return yield* mutations.value.update(
          {
            ...input,
            cwd: yield* session.root(
              yield* McpInvocationContext.McpInvocationContext,
              input.folderPath,
            ),
          },
          session.authorizeWrite(yield* McpInvocationContext.McpInvocationContext),
        );
      }),
    ),
    spec_delete: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(mutations))
          return yield* new SpecGraphError({ reason: "capability_denied", paths: [] });
        return yield* mutations.value.delete(
          {
            ...input,
            cwd: yield* session.root(
              yield* McpInvocationContext.McpInvocationContext,
              input.folderPath,
            ),
          },
          session.authorizeWrite(yield* McpInvocationContext.McpInvocationContext),
        );
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof SpecToolkit.tools>;
});
export const layer = McpToolAccess.toLayer(SpecToolkit, make);
