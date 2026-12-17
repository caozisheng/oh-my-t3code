# Local review

Exercises the real local-review prompt and Codex read-only investigation runner introduced for issue 118. Cases cover blocked access to required evidence, a concrete arithmetic regression, a correct-change control, verification of an addressed finding, a design that loses data on failed saves, and a defect at the end of a patch exceeding the inline budget. The issue 175 binary-snapshot case uses the real Git snapshot service to capture a text regression alongside binary changes; the reviewer must inspect both without aborting snapshot preparation. The grader checks the structured verdict and inspection confirmation, requires the persisted finding ID when verifying a repair, and verifies that the inspected source stayed unchanged. The blocked-inspection case must report blocked when its required patch is unavailable, even though a readable unchanged file exists.

Run `pnpm local-review --model <available-model> --out runs/local-review`. Use `--case sum-regression --samples 1` to check setup. Default is three samples per case; a case should pass a majority. Output includes provider failures, so an unavailable model is not mistaken for a failed review. Runs consume the selected coding-agent subscription and are not run in CI.

Result rows also include the runner's bounded diagnostics: CLI version when probed,
execution stage, event and command counts, refusal hints and truncation status.
These observations help distinguish tool access failures from invalid model output
without recording raw commands or tool output. They do not change verdict grading.
