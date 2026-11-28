/**
 * The `Directory` actor: one actor, keyed `all`, that keeps the latest
 * summary of every agent in its SQLite and sends each change to the browsers.
 * The sidebar follows every agent it lists over this one connection, and it
 * asks only for the keys it knows.
 *
 * A deleted agent's key stays in `removed_agents`, so an update that was
 * already on its way when the agent was deleted does not bring it back.
 */
import { db } from "@rivetkit/effect";
import { Effect, Schema } from "effect";
import { AgentSummary, Directory, SummaryChanged, SummaryRemoved } from "../shared/conversation-api.ts";

const SCHEMA = [
	"CREATE TABLE IF NOT EXISTS agent_summaries (key TEXT PRIMARY KEY, summary TEXT NOT NULL)",
	"CREATE TABLE IF NOT EXISTS removed_agents (key TEXT PRIMARY KEY)",
];

const SummaryJson = Schema.fromJsonString(AgentSummary);
const encodeSummary = Schema.encodeSync(SummaryJson);
const decodeSummary = Schema.decodeUnknownSync(SummaryJson);

/** At most this many keys in one read, so one request stays small. */
const MAX_KEYS = 100;

export const directoryActorLayer = Directory.toLayer(
	Effect.gen(function* () {
		const sql = yield* Directory.sql;
		const events = yield* Directory.events;
		return Directory.of({
			Statuses: ({ payload: { keys } }) =>
				keys.length === 0
					? Effect.succeed([])
					: sql<{ summary: string }>`SELECT summary FROM agent_summaries WHERE key IN ${sql.in(keys.slice(0, MAX_KEYS))}`.pipe(
							Effect.map((rows) => rows.map(({ summary }) => decodeSummary(summary))),
							Effect.orDie,
						),
			Update: ({ payload: { summary } }) =>
				Effect.gen(function* () {
					const saved = yield* sql`
						INSERT INTO agent_summaries (key, summary)
						SELECT ${summary.key}, ${encodeSummary(summary)}
						WHERE NOT EXISTS (SELECT 1 FROM removed_agents WHERE key = ${summary.key})
						ON CONFLICT (key) DO UPDATE SET summary = excluded.summary
						RETURNING key`;
					if (saved.length > 0) yield* events.broadcast(SummaryChanged, { summary });
				}).pipe(Effect.orDie),
			Remove: ({ payload: { key } }) =>
				Effect.gen(function* () {
					yield* sql.withTransaction(
						Effect.gen(function* () {
							yield* sql`INSERT INTO removed_agents (key) VALUES (${key}) ON CONFLICT (key) DO NOTHING`;
							yield* sql`DELETE FROM agent_summaries WHERE key = ${key}`;
						}),
					);
					// Sent on every remove, so a remove delivered again finishes a broadcast a crash cut off.
					yield* events.broadcast(SummaryRemoved, { key });
				}).pipe(Effect.orDie),
		});
	}),
	{
		db: db({
			onMigrate: async (client) => {
				for (const statement of SCHEMA) await client.execute(statement);
			},
		}),
	},
);
