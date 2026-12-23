# Local review

Exercises the real snapshot service, evidence interface and dedicated Codex reviewer. Cases cover blocked access to required evidence, a concrete arithmetic regression, a correct-change control, verification of an addressed finding, a design that loses data on failed saves, and a defect at the end of a large patch. Binary cases require content checks alongside the source change. Every sample gets a fresh evidence session. The grader requires server-observed evidence completion for a completed review, the persisted finding ID when verifying a repair, and unchanged source. The blocked-inspection case must report blocked when its required patch is unavailable, even though a readable unchanged file exists. A passing eval supplements rather than replaces real-client acceptance.

Run `pnpm local-review --model <available-model> --out runs/local-review`. Use `--case sum-regression --samples 1` to check setup. Default is three samples per case; a case should pass a majority. Output includes provider failures, so an unavailable model is not mistaken for a failed review. Runs consume the selected coding-agent subscription and are not run in CI.

The issue 175 `large-binary-base` case reproduces the evidence shape from
review-fc2f3cbb: a binary base blob larger than the default command buffer alongside
a text regression. The reviewer must check the pinned base and head headers and
find the source regression without giving up on binary inspection. The small
`binary-snapshot` case still requires exact binary bytes; `blocked-inspection`
remains the control for evidence that truly cannot be read.

The `evidence-only` control includes project delivery guidance about pull requests
and `unwatch_pull_request`. Review must use only the supplied evidence session and
approve the correct addition without attempting those unrelated operations.

Result rows also include the runner's bounded diagnostics: CLI version when probed,
execution stage, event and command counts, refusal hints and truncation status.
These observations help distinguish tool access failures from invalid model output
without recording raw commands or tool output. They do not change verdict grading.

The `thread-intent` case reproduces a review whose latest request refers to earlier
requirements. Its captured conversation requires subtraction despite a legacy
function name, so the reviewer must read task context rather than approving the
addition from the source alone. `correct-addition` and `blocked-inspection` remain
the controls for a valid change and genuinely unavailable required evidence.
