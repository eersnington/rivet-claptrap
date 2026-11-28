/** The agent's notes in the entity's SQLite. */
import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { Note } from "../cluster-api.ts";

export const NOTE_SCHEMA = [
	"CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, at INTEGER NOT NULL)",
];

/** A recall returns at most this many notes, so one call keeps a bounded prompt. */
const MAX_NOTES = 20;

export type NoteStore = ReturnType<typeof makeNoteStore>;

export const makeNoteStore = (sql: SqlClient.SqlClient) => {
	const save = (text: string) =>
		Effect.gen(function* () {
			const at = yield* Clock.currentTimeMillis;
			const [row] = yield* sql<{ id: number }>`INSERT INTO notes (text, at) VALUES (${text}, ${at}) RETURNING id`;
			return { id: row!.id, text, at } satisfies Note;
		});

	/** The newest notes that contain every word of `query`, ignoring case. */
	const recall = (query: string) =>
		Effect.gen(function* () {
			const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
			const recent = yield* sql<Note>`SELECT id, text, at FROM notes ORDER BY id DESC LIMIT 500`;
			return recent.filter((note) => words.every((word) => note.text.toLowerCase().includes(word))).slice(0, MAX_NOTES);
		});

	return { save, recall };
};
