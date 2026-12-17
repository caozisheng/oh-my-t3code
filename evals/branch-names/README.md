# Branch names

Runs the real Codex branch-name generator against the custom naming regression in
caozisheng/oh-my-t3code#185, plus literal-custom and static-prefix controls. Uses
the local Codex login; each sample makes one small model request.

```sh
cd evals
pnpm branch-names --model gpt-6-luna --out runs/branches-before
pnpm branch-names --model gpt-6-luna --out runs/branches-after
```

Record the baseline before changing the generator. `--case <id>` selects one case;
`--samples <count>` defaults to three. Results include each generated branch and
its deterministic grade. A case fails when at least half its samples fail. Compare
baseline and candidate on the same model. The workspace identity is synthetic and
deliberately absent from the message and empty checkout.
