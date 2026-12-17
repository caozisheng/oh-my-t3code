import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE local_review_policies (thread_id TEXT PRIMARY KEY, policy_json TEXT NOT NULL)`;
  yield* sql`CREATE INDEX local_reviews_fix_run ON local_reviews(thread_id, json_extract(payload_json, '$.fixRunId'))`;
});
