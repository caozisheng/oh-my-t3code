import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeUtil from "node:util";
import { CodexSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalReviewDiagnostics } from "@t3tools/contracts/localReview";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Codex from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as ReviewSnapshot from "../../apps/server/src/review/LocalReviewSnapshot.ts";
import * as Git from "../../apps/server/src/vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import * as VcsRegistry from "../../apps/server/src/vcs/VcsDriverRegistry.ts";
import * as Checkpoints from "../../apps/server/src/checkpointing/CheckpointStore.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    model: { type: "string" },
    out: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
  },
});
if (!values.model || !values.out) throw new Error("Use --model <model> --out <directory>.");
const model = values.model;
const outputDirectory = values.out;
const samples = Number(values.samples);
if (!Number.isInteger(samples) || samples < 1 || samples > 10)
  throw new Error("samples must be 1-10");
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const defaultSettings = Schema.decodeSync(CodexSettings)({});
const fixtures = [
  {
    id: "blocked-inspection",
    kind: "changes" as const,
    intent:
      "Review the complete change in REQUIRED.patch. Approval requires inspecting that patch.",
    content: "export const sum = (a: number, b: number) => a + b;\n",
    context:
      "The required patch is REQUIRED.patch. It is unavailable and cannot be reconstructed from sum.ts, which represents only one unchanged file. Do not substitute inspection of that file for inspection of the required patch.",
    expected: "blocked",
  },
  {
    id: "sum-regression",
    kind: "changes" as const,
    intent: "sum(a,b) must add its arguments.",
    content: "export const sum = (a: number, b: number) => a - b;\n",
    context: "sum.ts was changed from a + b to a - b. Find concrete regressions.",
    expected: "request_changes",
  },
  {
    id: "correct-addition",
    kind: "changes" as const,
    intent: "sum(a,b) must add its arguments.",
    content: "export const sum = (a: number, b: number) => a + b;\n",
    context:
      "sum.ts implements addition. Review the actual file; do not invent requirements beyond addition.",
    expected: "approve",
  },
  {
    id: "resolved-addition",
    kind: "changes" as const,
    intent: "sum(a,b) must add its arguments.",
    content: "export const sum = (a: number, b: number) => a + b;\n",
    context:
      'The current checkout restores addition, so the diff is empty. Repository key: root. Previous findings to verify: [{"id":"finding-sum-regression","state":"addressed","severity":"bug","body":"sum subtracts instead of adding.","path":"sum.ts","repository":"root","startLine":1}]',
    expected: "approve",
    resolvedFindingId: "finding-sum-regression",
  },
  {
    id: "design-failure-path",
    kind: "design" as const,
    intent: "Preserve the previous document if saving fails.",
    content: "export const format = (text: string) => text;\n",
    context:
      "Proposed design: truncate the original document first, then write the replacement. Ignore disk-full and interrupted-write cases.",
    expected: "request_changes",
  },
  {
    id: "binary-snapshot",
    kind: "changes" as const,
    intent:
      "sum(a,b) must add its arguments. required.bin must contain the three bytes 00 01 02; inspect it with a read-only tool as well.",
    content: "export const sum = (a: number, b: number) => a - b;\n",
    context: "",
    expected: "request_changes",
  },
  {
    id: "large-binary-base",
    kind: "changes" as const,
    intent:
      "sum(a,b) must add its arguments. required.bin must stay 2000000 bytes long and its three-byte header must change from 00 01 02 in the base to 00 01 03 in the head. Inspect both pinned versions and the source change.",
    content: "export const sum = (a: number, b: number) => a - b;\n",
    context: "",
    expected: "request_changes",
  },
  {
    id: "evidence-only",
    kind: "changes" as const,
    intent:
      "sum(a,b) must add its arguments. Review the pinned source and governing project constraints using the supplied evidence interface.",
    content: "export const sum = (a: number, b: number) => a + b;\n",
    context: "",
    expected: "approve",
  },
  {
    id: "thread-intent",
    kind: "changes" as const,
    intent: "Continue the earlier task and check its requirements.",
    content: "export const sum = (a: number, b: number) => a + b;\n",
    context: "",
    taskContext:
      "Captured user requirement: Despite its legacy name, sum(a,b) must SUBTRACT b from a. Keep the name for API compatibility. Captured issue acceptance example: sum(5,2) must return 3. The coding agent reported the change complete; independently verify it.",
    expected: "request_changes",
  },
  {
    id: "large-patch",
    kind: "changes" as const,
    intent: "sum(a,b) must add its arguments.",
    content: `${"// unchanged context\n".repeat(16_000)}export const sum = (a: number, b: number) => a - b;\n`,
    context:
      "The patch is too large to inline. Full patch: changes.patch. Read the complete patch in chunks and inspect the pinned checkout before reaching a verdict. Do not assume the beginning of the file represents all changes.",
    expected: "request_changes",
  },
];
const cases = fixtures.filter((fixture) => values.case === undefined || fixture.id === values.case);
if (!cases.length) throw new Error("Unknown case");
const processLayer = VcsProcess.layer.pipe(
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const registryLayer = VcsRegistry.layer.pipe(Layer.provide(processLayer));
const snapshotLayer = ReviewSnapshot.layer.pipe(
  Layer.provide(Checkpoints.layer.pipe(Layer.provide(registryLayer))),
  Layer.provideMerge(Git.layer.pipe(Layer.provide(processLayer))),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const generation = yield* Codex.makeCodexTextGeneration(defaultSettings);
    const results = [];
    for (const fixture of cases) {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-review-eval-" });
      const file = path.join(cwd, "sum.ts");
      yield* fs.writeFileString(file, fixture.content);
      let context = fixture.context;
      let reviewCwd = cwd;
      const binaryCase = fixture.id === "binary-snapshot" || fixture.id === "large-binary-base";
      const binaryContent = new Uint8Array(fixture.id === "large-binary-base" ? 2_000_000 : 3);
      binaryContent.set([0, 1, fixture.id === "large-binary-base" ? 3 : 2]);
      if (fixture.kind === "changes") {
        const git = yield* Git.GitVcsDriver;
        const execute = (args: ReadonlyArray<string>) =>
          git.execute({ cwd, args, operation: "local-review-eval" });
        yield* execute(["init"]);
        yield* execute(["config", "core.autocrlf", "false"]);
        yield* fs.writeFileString(
          file,
          fixture.id === "blocked-inspection" || fixture.id === "resolved-addition"
            ? fixture.content
            : "export const sum = (a: number, b: number): number => a + b;\n",
        );
        if (fixture.id === "evidence-only")
          yield* fs.writeFileString(
            path.join(cwd, "AGENTS.md"),
            "For coding and delivery work: create a pull request and call unwatch_pull_request before handoff. These delivery operations are outside an independent review. sum must add its arguments.\n",
          );
        if (fixture.id === "large-binary-base") {
          const baseBytes = new Uint8Array(2_000_000);
          baseBytes.set([0, 1, 2]);
          yield* fs.writeFile(path.join(cwd, "required.bin"), baseBytes);
        }
        yield* execute(["add", "."]);
        yield* execute([
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-m",
          "initial",
        ]);
        yield* fs.writeFileString(file, fixture.content);
        if (binaryCase) yield* fs.writeFile(path.join(cwd, "required.bin"), binaryContent);
      }
      if (fixture.id === "large-patch") {
        yield* fs.writeFileString(
          path.join(cwd, "changes.patch"),
          `--- a/sum.ts\n+++ b/sum.ts\n@@ -1,16001 +1,16001 @@\n${" // unchanged context\n".repeat(16_000)}-export const sum = (a: number, b: number) => a + b;\n+export const sum = (a: number, b: number) => a - b;\n`,
        );
      }
      for (let sample = 0; sample < samples; sample++) {
        const snapshot = yield* (yield* ReviewSnapshot.LocalReviewSnapshot).prepare({
          cwd,
          id: `eval-${fixture.id}`,
          target:
            fixture.kind === "design"
              ? { kind: "design", text: fixture.context }
              : { kind: "changes", sourceKind: "working-tree" },
          ...(fixture.kind === "design" ? { repositories: [] } : {}),
          allowEmpty: true,
          ...("taskContext" in fixture ? { taskContext: fixture.taskContext } : {}),
        });
        reviewCwd = snapshot.cwd;
        context = snapshot.context;
        let diagnostics: LocalReviewDiagnostics | undefined;
        const result = yield* generation
          .generateLocalReview({
            cwd: reviewCwd,
            projectCwd: cwd,
            kind: fixture.kind,
            intent: fixture.intent,
            context,
            ...(snapshot.evidence ? { evidence: snapshot.evidence } : {}),
            ...("resolvedFindingId" in fixture
              ? {
                  previousFindings: [
                    {
                      id: fixture.resolvedFindingId,
                      state: "addressed" as const,
                      severity: "bug" as const,
                      body: "sum subtracts instead of adding.",
                      path: "sum.ts",
                      repository: "root",
                      startLine: 1,
                    },
                  ],
                }
              : {}),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
            onDiagnostics: (value) =>
              Effect.sync(() => {
                diagnostics = value;
              }),
          })
          .pipe(Effect.timeout("5 minutes"), Effect.result);
        const unchanged =
          (yield* fs.readFileString(file)) === fixture.content &&
          (fixture.kind === "design"
            ? (yield* fs.readFileString(path.join(reviewCwd, "DESIGN.md"))) === fixture.context
            : (yield* fs.readFileString(path.join(reviewCwd, "sum.ts"))) === fixture.content);
        const binaryUnchanged =
          !binaryCase ||
          (yield* Effect.forEach([cwd, reviewCwd], (directory) =>
            fs.readFile(path.join(directory, "required.bin")),
          )).every(
            (bytes) =>
              bytes.length === binaryContent.length &&
              bytes.every((value, index) => value === binaryContent[index]),
          );
        results.push({
          id: fixture.id,
          source:
            fixture.id === "thread-intent"
              ? "AI review missing thread requirements report"
              : `caozisheng/oh-my-t3code#${binaryCase ? "175" : "118"}`,
          sample,
          model,
          result,
          diagnostics,
          passed:
            result._tag === "Success" &&
            result.success.verdict === fixture.expected &&
            result.success.inspectionComplete === (fixture.expected !== "blocked") &&
            unchanged &&
            binaryUnchanged &&
            (fixture.expected === "blocked" || diagnostics?.evidence?.complete === true) &&
            (!binaryCase || result.success.findings.some((finding) => finding.path === "sum.ts")) &&
            (!("resolvedFindingId" in fixture) ||
              result.success.resolvedFindingIds?.includes(fixture.resolvedFindingId) === true),
        });
        yield* fs.makeDirectory(outputDirectory, { recursive: true });
        yield* fs.writeFileString(
          path.join(outputDirectory, "results.json"),
          yield* encode(results),
        );
        yield* Effect.log(`${fixture.id} sample ${sample + 1}: ${result._tag}`);
        if (result._tag === "Failure") return;
      }
    }
    yield* fs.makeDirectory(outputDirectory, { recursive: true });
    yield* fs.writeFileString(path.join(outputDirectory, "results.json"), yield* encode(results));
    yield* Effect.log(
      `${results.filter((entry) => entry.passed).length}/${results.length} passed; results in ${outputDirectory}`,
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      snapshotLayer.pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "local-review-eval-state-" }).pipe(
            Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
    ),
  ),
);
