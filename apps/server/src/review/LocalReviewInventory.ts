import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { LocalReviewError, type LocalReviewScope } from "@t3tools/contracts/localReview";

const isLocalReviewError = Schema.is(LocalReviewError);

export const readLocalReviewInventory = Effect.fn("LocalReviewInventory.read")(
  function* (file: string, scope: LocalReviewScope) {
    const fs = yield* FileSystem.FileSystem;
    const size = Number((yield* fs.stat(file)).size);
    if (size > 64_000_000)
      return yield* new LocalReviewError({
        reason: "scope_limit",
        scope: { ...scope, limit: { kind: "inventory_bytes", actual: size, maximum: 64_000_000 } },
      });
    const entries: string[] = [];
    let pending = "";
    yield* fs.stream(file).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          const parts = (pending + chunk).split("\0");
          pending = parts.pop()!;
          entries.push(...parts);
          if (entries.length > 400_000)
            return yield* new LocalReviewError({
              reason: "scope_limit",
              scope: {
                ...scope,
                limit: { kind: "paths", actual: entries.length, maximum: 400_000 },
              },
            });
        }),
      ),
    );
    if (pending) return yield* new LocalReviewError({ reason: "incomplete" });
    return entries;
  },
  Effect.mapError((cause) =>
    isLocalReviewError(cause) ? cause : new LocalReviewError({ reason: "snapshot", cause }),
  ),
);
