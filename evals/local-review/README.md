# Local review

Exercises the real local-review prompt and Codex read-only investigation runner introduced for issue 118. Cases cover a concrete arithmetic regression, a correct-change control, verification of an addressed finding, a design that loses data on failed saves, and a defect at the end of a patch exceeding the inline budget. The grader checks the structured verdict, requires the persisted finding ID when verifying a repair, and verifies that the inspected source stayed unchanged.

Run `pnpm local-review --model <available-model> --out runs/local-review`. Use `--case sum-regression --samples 1` to check setup. Default is three samples per case; a case should pass a majority. Output includes provider failures, so an unavailable model is not mistaken for a failed review. Runs consume the selected coding-agent subscription and are not run in CI.
