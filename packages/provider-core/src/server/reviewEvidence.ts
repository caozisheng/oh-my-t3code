import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { TextGenerationError } from "@t3tools/contracts/git";
import type { LocalReviewDiagnostics } from "@t3tools/contracts/localReview";

export interface ReviewEvidence {
  readonly version: string;
  readonly tool: {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Schema.Json;
  };
  readonly call: (input: unknown) => Effect.Effect<string, TextGenerationError>;
  readonly assertComplete: Effect.Effect<void, TextGenerationError>;
  readonly statistics: Effect.Effect<
    Omit<NonNullable<LocalReviewDiagnostics["evidence"]>, "protocol">
  >;
}
