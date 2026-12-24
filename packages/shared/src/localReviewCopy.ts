import type { LocalReview } from "@t3tools/contracts/localReview";
import { msg } from "gt-i18n";

export const localReviewFailureMessages = {
  blocked: msg(
    "The reviewer could not inspect the required files or patch. Check read access and retry. This review is not an approval.",
  ),
  interrupted: msg("The server stopped before this review finished. Retry the review."),
  provider: msg(
    "The reviewer could not complete the request. Check the selected model's availability and sign-in, then retry.",
  ),
  snapshot: msg(
    "The review could not prepare a fixed version of the changes. Check the repository and selected revisions, or choose a smaller range.",
  ),
  invalid_output: msg("The reviewer returned an invalid result. Retry the review."),
  scope_limit: msg(
    "The review range exceeds a safety limit. Exclude directories or choose a smaller range. No approval was granted.",
  ),
} satisfies Record<NonNullable<LocalReview["failure"]>, string>;
