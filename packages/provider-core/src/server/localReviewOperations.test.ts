import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

it.effect(
  "normalizes absent model locations represented as null without accepting malformed locations",
  () =>
    Effect.gen(function* () {
      const service = fromRunner("Stub", (request) =>
        decodeJsonReply(
          request,
          "Stub",
          '{"inspectionComplete":true,"verdict":"request_changes","summary":"Wrong operator","findings":[{"severity":"bug","body":"Addition subtracts.","path":"sum.ts","startLine":1,"endLine":null,"repository":null,"findingId":null}],"resolvedFindingIds":null}',
        ),
      );
      const result = yield* service.generateLocalReview({
        cwd: "/snapshot",
        projectCwd: "/project",
        kind: "changes",
        intent: "Add",
        context: "Diff",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      });
      assert.deepStrictEqual(result.findings[0], {
        severity: "bug",
        body: "Addition subtracts.",
        path: "sum.ts",
        startLine: 1,
      });
      for (const location of [
        { path: "../sum.ts" },
        { path: null, startLine: 1 },
        { path: "sum.ts", startLine: 2, endLine: 1 },
      ]) {
        const malformed = fromRunner("Stub", (request) =>
          decodeJsonReply(
            request,
            "Stub",
            JSON.stringify({
              verdict: "request_changes",
              inspectionComplete: true,
              summary: "Bug",
              findings: [{ severity: "bug", body: "Bad location", ...location }],
            }),
          ),
        );
        const error = yield* malformed
          .generateLocalReview({
            cwd: "/snapshot",
            projectCwd: "/project",
            kind: "changes",
            intent: "Add",
            context: "Diff",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
          })
          .pipe(Effect.flip);
        assert.instanceOf(error, TextGenerationError);
      }
    }),
);

it.effect("local reviews investigate the fixed checkout and reject an empty change request", () =>
  Effect.gen(function* () {
    const service = fromRunner("Stub", (request) => {
      assert.deepStrictEqual(request.investigate, { timeoutMs: 900_000, projectCwd: "/project" });
      assert.strictEqual(request.cwd, "/snapshot");
      return decodeJsonReply(
        request,
        "Stub",
        '{"inspectionComplete":true,"verdict":"request_changes","summary":"Bug","findings":[]}',
      );
    });
    const error = yield* service
      .generateLocalReview({
        cwd: "/snapshot",
        projectCwd: "/project",
        intent: "Fix the empty input",
        kind: "changes",
        context: "Pinned base..head",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
      })
      .pipe(Effect.flip);
    assert.instanceOf(error, TextGenerationError);
  }),
);

it.effect("incomplete inspection cannot approve or resolve prior findings", () =>
  Effect.gen(function* () {
    for (const verdict of ["approve", "blocked"] as const) {
      const service = fromRunner("Stub", (request) =>
        decodeJsonReply(
          request,
          "Stub",
          JSON.stringify({
            verdict,
            inspectionComplete: false,
            summary: "All filesystem commands were rejected; review blocked.",
            findings: [],
            resolvedFindingIds: ["finding-previous"],
          }),
        ),
      );
      const result = yield* service.generateLocalReview({
        cwd: "/snapshot",
        projectCwd: "/project",
        kind: "changes",
        intent: "Check changes",
        context: "Pinned range",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      });
      assert.strictEqual(result.verdict, "blocked");
      assert.isFalse(result.inspectionComplete);
      assert.deepStrictEqual(result.findings, []);
      assert.isUndefined(result.resolvedFindingIds);
    }
    const legacy = fromRunner("Stub", (request) =>
      decodeJsonReply(
        request,
        "Stub",
        '{"verdict":"approve","summary":"Not inspected","findings":[]}',
      ),
    );
    const rejected = yield* legacy
      .generateLocalReview({
        cwd: "/snapshot",
        projectCwd: "/project",
        kind: "changes",
        intent: "Check changes",
        context: "Pinned range",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      })
      .pipe(Effect.flip);
    assert.instanceOf(rejected, TextGenerationError);
  }),
);
