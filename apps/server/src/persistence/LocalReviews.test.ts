import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalReview } from "@t3tools/contracts/localReview";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sqlite from "./Sqlite.ts";
import * as LocalReviews from "./LocalReviews.ts";

const record: LocalReview = {
  id: "review-1",
  threadId: ThreadId.make("thread-1"),
  requestId: "request-1",
  target: { kind: "design", text: "Preserve user data on failure." },
  intent: "Implement safe saves",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  status: "running",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: "version-1",
  verdict: null,
  summary: "",
  findings: [],
  failure: null,
};
const layer = LocalReviews.layer.pipe(Layer.provide(Sqlite.layerMemory));

it.effect(
  "a late review result cannot overwrite cancellation; duplicate requests retain their identity",
  () =>
    Effect.gen(function* () {
      const store = yield* LocalReviews.LocalReviews;
      assert.strictEqual((yield* store.create(record)).id, record.id);
      assert.strictEqual((yield* store.create({ ...record, id: "duplicate" })).id, record.id);
      assert.isTrue(yield* store.replace(record, { ...record, status: "cancelled" }));
      assert.isFalse(
        yield* store.replace(record, { ...record, status: "completed", verdict: "approve" }),
      );
      assert.strictEqual(
        (yield* store.get({ threadId: record.threadId, reviewId: record.id })).status,
        "cancelled",
      );
      const wrongThread = { reviewId: record.id, threadId: ThreadId.make("other-thread") };
      assert.strictEqual((yield* store.get(wrongThread).pipe(Effect.flip)).reason, "not_found");
    }).pipe(Effect.provide(layer)),
);

it.effect("restart recovery interrupts active reviews without erasing terminal results", () =>
  Effect.gen(function* () {
    const store = yield* LocalReviews.LocalReviews;
    yield* store.create(record);
    yield* store.create({
      ...record,
      id: "finished",
      requestId: "finished",
      status: "completed",
      verdict: "approve",
    });
    yield* store.interruptRunning;
    assert.strictEqual(
      (yield* store.get({ threadId: record.threadId, reviewId: record.id })).failure,
      "interrupted",
    );
    assert.strictEqual((yield* store.get({ ...record, reviewId: "finished" })).verdict, "approve");
  }).pipe(Effect.provide(layer)),
);
