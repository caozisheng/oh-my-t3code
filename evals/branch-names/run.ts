#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CodexSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { BranchNameGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as CodexTextGeneration from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";

const fixtures = [
  {
    id: "custom-project-issue-sha",
    source:
      "caozisheng/oh-my-t3code#185: custom project/issue/SHA instructions lacked workspace data",
    naming: {
      mode: "custom",
      prefix: "ignored",
      instructions: "使用project-issue-单号-短sha号，e.x., rimeterm-issue-15-sha前8字母",
    },
    message: "实施issue-185",
    expected: "acme-issue-185-9af3c7d1",
  },
  {
    id: "custom-literal",
    source: "Control: a complete custom name must retain its case and underscores",
    naming: { mode: "custom", prefix: "ignored", instructions: "Return exactly Team/ISSUE_185." },
    message: "Fix the login parser",
    expected: "Team/ISSUE_185",
  },
  {
    id: "static-prefix",
    source: "Control: static naming still applies its configured prefix",
    naming: { mode: "static", prefix: "team", instructions: "" },
    message: "Fix the login parser",
    expected: undefined,
  },
] satisfies ReadonlyArray<{
  id: string;
  source: string;
  naming: NonNullable<BranchNameGenerationInput["naming"]>;
  message: string;
  expected: string | undefined;
}>;

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeSettings = Schema.decodeEffect(CodexSettings);
const command = Command.make(
  "branch-names",
  {
    model: Flag.String("model"),
    out: Flag.String("out"),
    case: Flag.String("case").pipe(Flag.withDefault("all")),
    samples: Flag.Int("samples").pipe(Flag.withDefault(3)),
  },
  ({ model, out, case: caseId, samples }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const selected = fixtures.filter((fixture) => caseId === "all" || fixture.id === caseId);
      if (selected.length === 0 || samples < 1)
        return yield* Effect.fail("Invalid case or sample count.");
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-branch-eval-" });
      const generation = yield* CodexTextGeneration.makeCodexTextGeneration(
        yield* decodeSettings({}),
      );
      const results = [];
      for (const fixture of selected) {
        for (let sample = 0; sample < samples; sample++) {
          yield* Console.log(`Generating ${fixture.id}, sample ${sample + 1}`);
          const input = {
            cwd,
            naming: fixture.naming,
            message: fixture.message,
            workspace: {
              projectTitle: "acme",
              headSha: "9af3c7d12e468b0c4a1d6f7e8b9c0123456789ab",
            },
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
          };
          const { branch } = yield* generation.generateBranchName(input);
          const passed =
            fixture.expected === undefined
              ? /^team\/[a-z0-9][a-z0-9/-]*$/.test(branch)
              : branch === fixture.expected;
          results.push({ id: fixture.id, source: fixture.source, sample, model, branch, passed });
          yield* Console.log(`${fixture.id}: ${branch} (${passed ? "passed" : "failed"})`);
        }
      }
      yield* fs.makeDirectory(out, { recursive: true });
      yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeReport(results));
      yield* Console.log(`${results.filter((row) => row.passed).length}/${results.length} passed.`);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-branch-eval-state-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
      Effect.scoped,
    ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
