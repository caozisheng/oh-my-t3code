import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";
import * as Reviews from "../../../review/LocalReviewService.ts";
import { ReviewToolkit } from "./tools.ts";

const caller = Effect.fn("ReviewToolkit.caller")(function* () {
  const scope = yield* Invocation.requireMcpCapability("orchestration").pipe(
    Effect.mapError(
      (error) => new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
    ),
  );
  const thread = yield* Invocation.requireThreadScope(scope, "Local review");
  return thread.thread.threadId;
});
const mapError = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = Access.toLayer(ReviewToolkit, {
  request_review_fix: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* Reviews.LocalReviewService;
      return yield* service
        .requestFix({ ...input, threadId: yield* caller() })
        .pipe(Effect.mapError(mapError));
    }),
  ),
  request_review: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* Reviews.LocalReviewService;
      return yield* service
        .start({ ...input, threadId: yield* caller() })
        .pipe(Effect.mapError(mapError));
    }),
  ),
  read_review: Access.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* Reviews.LocalReviewService;
      return yield* service
        .get({ ...input, threadId: yield* caller() })
        .pipe(Effect.mapError(mapError));
    }),
  ),
  cancel_review: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* Reviews.LocalReviewService;
      return yield* service
        .cancel({ ...input, threadId: yield* caller() })
        .pipe(Effect.mapError(mapError));
    }),
  ),
  update_review_finding: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* Reviews.LocalReviewService;
      return yield* service
        .updateFinding({ ...input, threadId: yield* caller() })
        .pipe(Effect.mapError(mapError));
    }),
  ),
});
