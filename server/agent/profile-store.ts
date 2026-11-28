/**
 * The agent's own row in the entity's SQLite: its title, look, model,
 * effort, time zone and notice. A deleted agent also has a row in `deletion`, which stays.
 */
import { Clock, Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { DEFAULT_EFFORT, Effort, type ModelId } from "../../shared/conversation-api.ts";
import { defaultMascot, Mascot } from "../../shared/mascot.ts";

export const PROFILE_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS profile (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		title TEXT NOT NULL,
		mascot TEXT,
		model TEXT NOT NULL,
		effort TEXT,
		time_zone TEXT NOT NULL,
		attention TEXT NOT NULL
	)`,
	"CREATE TABLE IF NOT EXISTS deletion (id INTEGER PRIMARY KEY CHECK (id = 1), deleted_at INTEGER NOT NULL)",
];

const MascotJson = Schema.fromJsonString(Mascot);
const encodeMascot = Schema.encodeSync(MascotJson);
const decodeMascot = Schema.decodeUnknownOption(MascotJson);
const decodeEffort = Schema.decodeUnknownOption(Effort);

/**
 * Adds the `effort` column to a profile saved before it existed. Its rows
 * read `NULL` there, which is `DEFAULT_EFFORT`. Running it again does nothing.
 */
export const migrateProfile = (sql: SqlClient.SqlClient) =>
	Effect.gen(function* () {
		const columns = yield* sql<{ name: string }>`SELECT name FROM pragma_table_info('profile') WHERE name = 'effort'`;
		if (columns.length === 0) yield* sql`ALTER TABLE profile ADD COLUMN effort TEXT`;
	});

interface Row {
	readonly title: string;
	readonly mascot: string | null;
	readonly model: string;
	readonly effort: string | null;
	readonly time_zone: string;
	readonly attention: string;
}

export interface Profile {
	readonly title: string;
	readonly mascot: Mascot;
	readonly model: ModelId;
	readonly effort: Effort;
	readonly timeZone: string;
	readonly attention: string;
}

export type ProfileStore = ReturnType<typeof makeProfileStore>;

export const makeProfileStore = (sql: SqlClient.SqlClient, chatKey: string, defaultModel: ModelId) => {
	const row = Effect.gen(function* () {
		const [existing] = yield* sql<Row>`SELECT title, mascot, model, effort, time_zone, attention FROM profile WHERE id = 1`;
		if (existing !== undefined) return existing;
		yield* sql`INSERT INTO profile (id, title, model, time_zone, attention)
			VALUES (1, '', ${defaultModel}, 'UTC', '') ON CONFLICT (id) DO NOTHING`;
		const [created] = yield* sql<Row>`SELECT title, mascot, model, effort, time_zone, attention FROM profile WHERE id = 1`;
		return created!;
	});

	const read = Effect.map(
		row,
		(current): Profile => ({
			title: current.title,
			mascot: Option.getOrElse(Option.flatMap(Option.fromNullishOr(current.mascot), decodeMascot), () => defaultMascot(chatKey)),
			model: current.model as ModelId,
			effort: Option.getOrElse(decodeEffort(current.effort), () => DEFAULT_EFFORT),
			timeZone: current.time_zone,
			attention: current.attention,
		}),
	);

	const set = (fields: Partial<Profile>) =>
		Effect.gen(function* () {
			const next = { ...(yield* read), ...fields };
			yield* sql`UPDATE profile SET title = ${next.title}, mascot = ${encodeMascot(next.mascot)}, model = ${next.model},
				effort = ${next.effort}, time_zone = ${next.timeZone}, attention = ${next.attention} WHERE id = 1`;
		});

	const isDeleted = sql<{ id: number }>`SELECT id FROM deletion WHERE id = 1`.pipe(Effect.map((rows) => rows.length > 0));

	/** Marks the agent deleted. Marking it again keeps the first time. */
	const markDeleted = Effect.gen(function* () {
		yield* sql`INSERT INTO deletion (id, deleted_at) VALUES (1, ${yield* Clock.currentTimeMillis}) ON CONFLICT (id) DO NOTHING`;
	});

	return { read, set, isDeleted, markDeleted };
};
