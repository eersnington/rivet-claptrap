/**
 * The inbox: messages that wait, in the entity's SQLite. Steers join the
 * active run before its next model call; everything else, and steers a run
 * ended without reading, starts the next run, oldest first.
 *
 * `sends` keeps every message the inbox admitted, after it leaves, so a send
 * delivered again after its message ran, joined a run or was taken out is
 * not admitted twice.
 */
import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { InboxItem, SendMode } from "../../shared/conversation-api.ts";
import type { Attachment } from "../../shared/transcript.ts";

export const INBOX_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS inbox_items (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		send_id TEXT NOT NULL UNIQUE,
		mode TEXT NOT NULL,
		text TEXT NOT NULL,
		origin TEXT NOT NULL,
		at INTEGER NOT NULL
	)`,
	"CREATE TABLE IF NOT EXISTS sends (send_id TEXT PRIMARY KEY, item TEXT NOT NULL)",
];

/**
 * Adds the `attachments` column, JSON text of the message's images, to an
 * inbox saved before it existed. Its rows read `NULL` there: no images.
 * Running it again does nothing.
 */
export const migrateInbox = (sql: SqlClient.SqlClient) =>
	Effect.gen(function* () {
		const columns = yield* sql<{ name: string }>`SELECT name FROM pragma_table_info('inbox_items') WHERE name = 'attachments'`;
		if (columns.length === 0) yield* sql`ALTER TABLE inbox_items ADD COLUMN attachments TEXT`;
	});

interface Row {
	readonly send_id: string;
	readonly mode: string;
	readonly text: string;
	readonly origin: string;
	readonly at: number;
	readonly attachments: string | null;
}

const itemOf = (row: Row): InboxItem => ({
	sendId: row.send_id,
	mode: row.mode === "steer" ? "steer" : "queue",
	text: row.text,
	from: row.origin === "routine" ? "routine" : "you",
	at: row.at,
	...(row.attachments === null ? {} : { attachments: JSON.parse(row.attachments) as Array<Attachment> }),
});

export type InboxStore = ReturnType<typeof makeInboxStore>;

export const makeInboxStore = (sql: SqlClient.SqlClient) => {
	const all = sql<Row>`SELECT send_id, mode, text, origin, at, attachments FROM inbox_items ORDER BY id`.pipe(Effect.map((rows) => rows.map(itemOf)));

	/** The message admitted under `sendId`, as it was admitted, even after it left the inbox. */
	const sent = (sendId: string) =>
		sql<{ item: string }>`SELECT item FROM sends WHERE send_id = ${sendId}`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? undefined : (JSON.parse(rows[0].item) as InboxItem))),
		);

	/**
	 * Puts a message in the inbox and returns it. A message delivered twice
	 * lands once and returns the first. A message without images has no
	 * `attachments`.
	 */
	const admit = (sendId: string, mode: SendMode, text: string, from: InboxItem["from"], attachments: ReadonlyArray<Attachment> = []) =>
		sql.withTransaction(
			Effect.gen(function* () {
				const known = yield* sent(sendId);
				if (known !== undefined) return known;
				const images = attachments.length === 0 ? undefined : attachments;
				const item: InboxItem = { sendId, mode, text, from, at: yield* Clock.currentTimeMillis, ...(images === undefined ? {} : { attachments: images }) };
				const imagesJson = images === undefined ? null : JSON.stringify(images);
				yield* sql`INSERT INTO sends (send_id, item) VALUES (${sendId}, ${JSON.stringify(item)})`;
				// An item from before `sends` existed is already in the inbox.
				yield* sql`INSERT INTO inbox_items (send_id, mode, text, origin, at, attachments) VALUES (${sendId}, ${mode}, ${text}, ${from}, ${item.at}, ${imagesJson})
					ON CONFLICT (send_id) DO NOTHING`;
				return item;
			}),
		);

	/** Takes every steer out of the inbox, for the active run's next model call. */
	const takeSteers = Effect.gen(function* () {
		const steers = (yield* all).filter((item) => item.mode === "steer");
		for (const steer of steers) yield* sql`DELETE FROM inbox_items WHERE send_id = ${steer.sendId}`;
		return steers;
	});

	/** Takes the oldest message out of the inbox, to start the next run. */
	const takeOldest = Effect.gen(function* () {
		const [oldest] = yield* all;
		if (oldest !== undefined) yield* sql`DELETE FROM inbox_items WHERE send_id = ${oldest.sendId}`;
		return oldest;
	});

	/** After a stop, the steers no run will read wait as queued messages. */
	const queueSteers = sql`UPDATE inbox_items SET mode = 'queue' WHERE mode = 'steer'`.pipe(Effect.asVoid);

	const remove = (sendId: string) => sql`DELETE FROM inbox_items WHERE send_id = ${sendId}`.pipe(Effect.asVoid);

	/** Empties the inbox. `sends` keeps every message, so none is admitted again. */
	const clear = sql`DELETE FROM inbox_items`.pipe(Effect.asVoid);

	return { all, sent, admit, takeSteers, takeOldest, queueSteers, remove, clear };
};
