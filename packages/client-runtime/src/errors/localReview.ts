import { LocalReviewError } from "@t3tools/contracts/localReview";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";
import { errorDisplayMessage } from "./translatable.ts";

const isLocalReviewError = Schema.is(LocalReviewError);
const messages = {
  incomplete: msg(
    "This thread's checkpoints are incomplete. Choose uncommitted changes, branch changes, or a local commit to review instead.",
  ),
  scope_limit: msg(
    "The review range exceeds a safety limit. Exclude directories or choose a smaller range. No approval was granted.",
  ),
  empty: msg("There are no changes in the selected review range. Choose another range."),
  busy: msg("A review is already queued or running in this thread. Wait for it or cancel it."),
  unsupported: msg(
    "The selected repository or review range is not supported. Choose another range.",
  ),
  not_found: msg("The thread, project, or review is no longer available. Refresh and try again."),
  stale: msg("The workspace changed after this review. Review the current version first."),
  storage: msg("The review could not be saved. Check the server and try again."),
  snapshot: msg(
    "The review could not prepare the selected changes. Check the repository and revisions.",
  ),
  provider: msg(
    "The reviewer is unavailable. Check the selected model and sign-in, then try again.",
  ),
  invalid_output: msg("The reviewer returned an invalid result. Try the review again."),
} satisfies Record<LocalReviewError["reason"], string>;

export function localReviewErrorMessage(error: unknown, resolve: M): string | null {
  return isLocalReviewError(error)
    ? resolve(messages[error.reason])
    : errorDisplayMessage(error, resolve);
}
