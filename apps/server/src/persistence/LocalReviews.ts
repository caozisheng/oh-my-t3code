import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ServerConfig from "../config.ts";
import createReviews from "./createLocalReviews.ts";
import createPolicies from "./createLocalReviewPolicies.ts";
import {
  LocalReview,
  LocalReviewPolicy,
  LocalReviewError,
  type LocalReviewRef,
} from "@t3tools/contracts/localReview";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
const decodePolicy = Schema.decodeEffect(Schema.fromJsonString(LocalReviewPolicy));
const encodePolicy = Schema.encodeEffect(Schema.fromJsonString(LocalReviewPolicy));

export class LocalReviews extends Context.Service<
  LocalReviews,
  {
    readonly create: (review: LocalReview) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly get: (ref: LocalReviewRef) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<LocalReview>, LocalReviewError>;
    readonly replace: (
      previous: LocalReview,
      next: LocalReview,
    ) => Effect.Effect<boolean, LocalReviewError>;
    readonly interruptRunning: Effect.Effect<void, LocalReviewError>;
    readonly policy: (
      threadId: ThreadId,
    ) => Effect.Effect<LocalReviewPolicy | null, LocalReviewError>;
    readonly configure: (
      threadId: ThreadId,
      policy: LocalReviewPolicy | null,
    ) => Effect.Effect<void, LocalReviewError>;
    readonly fixForRun: (
      threadId: ThreadId,
      runId: string,
    ) => Effect.Effect<LocalReview | null, LocalReviewError>;
    readonly findRequest: (
      threadId: ThreadId,
      requestId: string,
    ) => Effect.Effect<LocalReview | null, LocalReviewError>;
  }
>()("t3/persistence/LocalReviews") {}

const initialize = Effect.fn("LocalReviews.initialize")(function* (legacyPath?: string) {
  const sql = yield* SqlClient.SqlClient;
  const existing =
    yield* sql`SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = 'local_reviews'`;
  if (existing.length > 0) return;
  // Only the first successful creation imports legacy rows. Reopening must not
  // resurrect a policy the user removed after switching to the extension store.
  if (legacyPath) yield* sql`ATTACH DATABASE ${legacyPath} AS previous`;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* createReviews;
      yield* createPolicies;
      if (legacyPath) {
        const tables = yield* sql<{ name: string }>`
        SELECT name FROM previous.sqlite_schema WHERE type = 'table'
          AND name IN ('local_reviews', 'local_review_policies')
      `;
        if (tables.some((table) => table.name === "local_reviews")) {
          yield* sql`INSERT INTO main.local_reviews (id, thread_id, request_id, status, payload_json)
          SELECT id, thread_id, request_id, status, payload_json FROM previous.local_reviews ORDER BY rowid`;
        }
        if (tables.some((table) => table.name === "local_review_policies")) {
          yield* sql`INSERT INTO main.local_review_policies (thread_id, policy_json)
          SELECT thread_id, policy_json FROM previous.local_review_policies`;
        }
      }
    }),
  );
  if (legacyPath) yield* sql`DETACH DATABASE previous`;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const decode = Schema.decodeEffect(Schema.fromJsonString(LocalReview));
  const encode = Schema.encodeEffect(Schema.fromJsonString(LocalReview));
  const storage = (cause: unknown) => new LocalReviewError({ reason: "storage", cause });
  const get: LocalReviews["Service"]["get"] = Effect.fn("LocalReviews.get")(function* (ref) {
    const rows = yield* sql<{
      payload: string;
    }>`SELECT payload_json AS payload FROM local_reviews WHERE id = ${ref.reviewId} AND thread_id = ${ref.threadId}`.pipe(
      Effect.mapError(storage),
    );
    if (!rows[0]) return yield* new LocalReviewError({ reason: "not_found" });
    return yield* decode(rows[0].payload).pipe(Effect.mapError(storage));
  });
  return LocalReviews.of({
    findRequest: Effect.fn("LocalReviews.findRequest")(function* (threadId, requestId) {
      const rows = yield* sql<{
        payload: string;
      }>`SELECT payload_json AS payload FROM local_reviews WHERE thread_id = ${threadId} AND request_id = ${requestId}`;
      return rows[0] ? yield* decode(rows[0].payload) : null;
    }, Effect.mapError(storage)),
    fixForRun: Effect.fn("LocalReviews.fixForRun")(function* (threadId, runId) {
      const rows = yield* sql<{
        payload: string;
      }>`SELECT payload_json AS payload FROM local_reviews WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.fixRunId') = ${runId} LIMIT 1`;
      return rows[0] ? yield* decode(rows[0].payload) : null;
    }, Effect.mapError(storage)),
    policy: Effect.fn("LocalReviews.policy")(function* (threadId) {
      const rows = yield* sql<{
        policy: string;
      }>`SELECT policy_json AS policy FROM local_review_policies WHERE thread_id = ${threadId}`;
      return rows[0] ? yield* decodePolicy(rows[0].policy) : null;
    }, Effect.mapError(storage)),
    configure: Effect.fn("LocalReviews.configure")(function* (threadId, policy) {
      if (policy === null) {
        yield* sql`DELETE FROM local_review_policies WHERE thread_id = ${threadId}`;
        return;
      }
      const json = yield* encodePolicy(policy);
      yield* sql`INSERT INTO local_review_policies (thread_id, policy_json) VALUES (${threadId}, ${json}) ON CONFLICT(thread_id) DO UPDATE SET policy_json = excluded.policy_json`;
    }, Effect.mapError(storage)),
    get,
    create: Effect.fn("LocalReviews.create")(function* (review) {
      const payload = yield* encode(review).pipe(Effect.mapError(storage));
      yield* sql`INSERT INTO local_reviews (id, thread_id, request_id, status, payload_json) VALUES (${review.id}, ${review.threadId}, ${review.requestId}, ${review.status}, ${payload}) ON CONFLICT(thread_id, request_id) DO NOTHING`.pipe(
        Effect.mapError(storage),
      );
      const rows = yield* sql<{
        payload: string;
      }>`SELECT payload_json AS payload FROM local_reviews WHERE thread_id = ${review.threadId} AND request_id = ${review.requestId}`.pipe(
        Effect.mapError(storage),
      );
      if (!rows[0]) return yield* new LocalReviewError({ reason: "storage" });
      return yield* decode(rows[0].payload).pipe(Effect.mapError(storage));
    }),
    list: Effect.fn("LocalReviews.list")(function* (threadId) {
      const rows = yield* sql<{
        payload: string;
      }>`SELECT payload_json AS payload FROM local_reviews WHERE thread_id = ${threadId} ORDER BY rowid DESC LIMIT 50`.pipe(
        Effect.mapError(storage),
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(row.payload).pipe(Effect.mapError(storage)),
      );
    }),
    replace: Effect.fn("LocalReviews.replace")(function* (previous, next) {
      const before = yield* encode(previous);
      const after = yield* encode(next);
      const rows = yield* sql<{
        id: string;
      }>`UPDATE local_reviews SET status = ${next.status}, payload_json = ${after} WHERE id = ${previous.id} AND thread_id = ${previous.threadId} AND payload_json = ${before} RETURNING id`;
      return rows.length === 1;
    }, Effect.mapError(storage)),
    interruptRunning:
      sql`UPDATE local_reviews SET status = 'failed', payload_json = json_set(payload_json, '$.status', 'failed', '$.failure', 'interrupted') WHERE status IN ('queued', 'running')`.pipe(
        Effect.asVoid,
        Effect.mapError(storage),
      ),
  });
});
export const layer = Layer.effect(LocalReviews, initialize().pipe(Effect.andThen(make)));

export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const core = yield* SqlClient.SqlClient;
    const legacy =
      yield* core`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'local_reviews'`;
    const source =
      legacy.length === 0 ? undefined : `${(yield* path.toFileUrl(dbPath)).href}?mode=ro`;
    const filename = path.join(path.dirname(dbPath), "omt3.sqlite");
    return Layer.effect(LocalReviews, initialize(source).pipe(Effect.andThen(make))).pipe(
      Layer.provide(NodeSqliteClient.layer({ filename, writerWorker: true })),
    );
  }),
);
