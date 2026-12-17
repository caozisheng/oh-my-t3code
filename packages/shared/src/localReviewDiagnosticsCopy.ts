import type { LocalReviewDiagnostics } from "@t3tools/contracts";
import { msg, type Msg } from "gt-i18n";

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
