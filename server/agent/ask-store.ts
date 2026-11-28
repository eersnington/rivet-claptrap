/**
 * The question a run waits on, and the reply to each parked call, in the
 * entity's SQLite. At most one question is open per run. A reply is saved
 * before it wakes its run, and the first one wins, so an answer or a stop
 * delivered twice wakes the run once with the same value.
 */
import { Effect, type Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { Ask } from "../../shared/conversation-api.ts";

export const ASK_SCHEMA = [
	"CREATE TABLE IF NOT EXISTS asks (call_id TEXT PRIMARY KEY, run INTEGER NOT NULL, question TEXT NOT NULL, choices TEXT NOT NULL)",
	"CREATE TABLE IF NOT EXISTS replies (call_id TEXT PRIMARY KEY, run INTEGER NOT NULL, value TEXT NOT NULL, send_id TEXT UNIQUE)",
];

interface Row {
	readonly call_id: string;
	readonly run: number;
	readonly question: string;
	readonly choices: string;
}

interface ReplyRow {
	readonly call_id: string;
	readonly run: number;
	readonly value: string;
}

/** The saved reply to a parked call. */
export interface Reply {
	readonly callId: string;
	readonly run: number;
	readonly value: Schema.Json;
}

const askOf = (row: Row): Ask => ({ callId: row.call_id, question: row.question, choices: JSON.parse(row.choices) as Array<string> });

const replyOf = (row: ReplyRow): Reply => ({ callId: row.call_id, run: row.run, value: JSON.parse(row.value) as Schema.Json });

export type AskStore = ReturnType<typeof makeAskStore>;

export const makeAskStore = (sql: SqlClient.SqlClient) => {
	const open = (run: number, callId: string, question: string, choices: ReadonlyArray<string>) =>
		sql`INSERT INTO asks (call_id, run, question, choices) VALUES (${callId}, ${run}, ${question}, ${JSON.stringify(choices)})
			ON CONFLICT (call_id) DO NOTHING`.pipe(Effect.asVoid);

	const ofRun = (run: number) =>
		sql<Row>`SELECT call_id, run, question, choices FROM asks WHERE run = ${run} LIMIT 1`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? null : askOf(rows[0]))),
		);

	const byCall = (callId: string) =>
		sql<Row>`SELECT call_id, run, question, choices FROM asks WHERE call_id = ${callId}`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? undefined : { ...askOf(rows[0]), run: rows[0].run })),
		);

	/**
	 * Saves the reply to `callId` and closes its question, in one transaction.
	 * Returns the saved reply, which is the first one when the call had one.
	 * `sendId` is the send that answered, so that send delivered again finds it.
	 */
	const reply = (callId: string, run: number, value: Schema.Json, sendId: string | null) =>
		sql.withTransaction(
			Effect.gen(function* () {
				yield* sql`INSERT INTO replies (call_id, run, value, send_id) VALUES (${callId}, ${run}, ${JSON.stringify(value)}, ${sendId})
					ON CONFLICT DO NOTHING`;
				yield* sql`DELETE FROM asks WHERE call_id = ${callId}`;
				const [row] = yield* sql<ReplyRow>`SELECT call_id, run, value FROM replies WHERE call_id = ${callId}`;
				return replyOf(row!);
			}),
		);

	const replyOfCall = (callId: string) =>
		sql<ReplyRow>`SELECT call_id, run, value FROM replies WHERE call_id = ${callId}`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? undefined : replyOf(rows[0]))),
		);

	const replyOfSend = (sendId: string) =>
		sql<ReplyRow>`SELECT call_id, run, value FROM replies WHERE send_id = ${sendId}`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? undefined : replyOf(rows[0]))),
		);

	const repliesOfRun = (run: number) =>
		sql<ReplyRow>`SELECT call_id, run, value FROM replies WHERE run = ${run}`.pipe(Effect.map((rows) => rows.map(replyOf)));

	return { open, ofRun, byCall, reply, replyOfCall, replyOfSend, repliesOfRun };
};
