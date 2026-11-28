/**
 * The first result of each tool call that writes, in the entity's SQLite. A
 * tool call runs again when a crash cuts it off before the run saves its
 * result, so each write is keyed by the call's id: the write and its result
 * commit together, and a call that runs again gets the saved result back and
 * writes nothing.
 */
import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";

export const CALL_SCHEMA = ["CREATE TABLE IF NOT EXISTS tool_calls (call_id TEXT PRIMARY KEY, result TEXT NOT NULL)"];

export type CallStore = ReturnType<typeof makeCallStore>;

export const makeCallStore = (sql: SqlClient.SqlClient) => {
	/** Runs `write` once for `callId`. A failed write saves nothing, so a retry runs it again. */
	const once = <A, E, R>(callId: string, schema: Schema.Codec<A, unknown>, write: Effect.Effect<A, E, R>) =>
		sql.withTransaction(
			Effect.gen(function* () {
				const [saved] = yield* sql<{ result: string }>`SELECT result FROM tool_calls WHERE call_id = ${callId}`;
				if (saved !== undefined) return Schema.decodeUnknownSync(schema)(JSON.parse(saved.result));
				const result = yield* write;
				const json = JSON.stringify(Schema.encodeUnknownSync(schema)(result));
				yield* sql`INSERT INTO tool_calls (call_id, result) VALUES (${callId}, ${json})`;
				return result;
			}),
		);

	return { once };
};
