import type { LocalReviewDiagnostics, LocalReviewScope } from "@t3tools/contracts/localReview";
import { msg, type Msg } from "gt-i18n";

export const localReviewScopeCopy = (scope: LocalReviewScope): ReadonlyArray<string | Msg> => [
  msg`Review scope: ${scope.paths} paths; ${scope.excluded} excluded.`,
  msg`Inventory size: ${scope.inventoryBytes} bytes.`,
  ...(scope.batches > 0
    ? [msg`Batches completed: ${scope.completedBatches} / ${scope.batches}.`]
    : []),
  msg("Largest directories in the selected scope:"),
  ...scope.directories.map((entry) => msg`${entry.directory}: ${entry.paths} paths`),
  ...(scope.limit
    ? [
        scope.limit.kind === "inventory_bytes"
          ? msg`Inventory limit exceeded: ${scope.limit.actual} bytes; maximum ${scope.limit.maximum} bytes.`
          : scope.limit.kind === "patch_bytes"
            ? scope.limit.directory
              ? msg`A single file's patch in ${{ directory: scope.limit.directory }} exceeds the safety limit: ${{ actual: scope.limit.actual }} bytes; maximum ${{ maximum: scope.limit.maximum }} bytes.`
              : msg`A single file's patch exceeds the batch limit: ${scope.limit.actual} bytes; maximum ${scope.limit.maximum} bytes.`
            : scope.limit.kind === "findings"
              ? msg`Finding limit exceeded: ${scope.limit.actual}; maximum ${scope.limit.maximum}.`
              : msg`Path limit exceeded: ${scope.limit.actual}; maximum ${scope.limit.maximum}.`,
        msg("Exclude directories or choose a smaller range. No approval was granted."),
      ]
    : []),
];

/** @public */
export const localReviewDiagnosticsCopy = (
  diagnostics: LocalReviewDiagnostics,
): ReadonlyArray<string | Msg> => [
  msg`Last stage: ${diagnostics.phase}`,
  ...(diagnostics.serverVersion ? [msg`T3 Code version: ${diagnostics.serverVersion}`] : []),
  ...(diagnostics.cliVersion ? [msg`Codex CLI version: ${diagnostics.cliVersion}`] : []),
  msg`Structured events: ${diagnostics.eventsObserved}`,
  msg`Commands completed: ${diagnostics.commandsCompleted}`,
  msg`Commands failed: ${diagnostics.commandsFailed}`,
  ...(diagnostics.refusal
    ? [msg`Refusal hint: ${diagnostics.refusal} (${diagnostics.refusalSource ?? "unknown source"})`]
    : []),
  ...(diagnostics.failure ? [msg`Runner failure: ${diagnostics.failure}`] : []),
  ...(diagnostics.eventsTruncated
    ? [msg("Some event details were unavailable or exceeded the diagnostic capture limit.")]
    : []),
];
