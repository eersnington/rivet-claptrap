/**
 * Routines in the entity's SQLite. Each enabled routine has one armed alarm,
 * named by its `wake_id`: arming again replaces the id, so an older alarm
 * that still arrives does nothing. A wake id is the routine and its time, so
 * arming the same wake again sends the same `Fire`, which Cluster keeps once.
 */
import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { Every, Routine } from "../../shared/conversation-api.ts";

export const ROUTINE_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS routines (
		id TEXT PRIMARY KEY,
		task TEXT NOT NULL,
		every TEXT,
		next_at INTEGER NOT NULL,
		enabled INTEGER NOT NULL,
		wake_id TEXT NOT NULL,
		created_at INTEGER NOT NULL
	)`,
];

const PERIOD_MS: Record<Every, number> = { hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

interface Row {
	readonly id: string;
	readonly task: string;
	readonly every: string | null;
	readonly next_at: number;
	readonly enabled: number;
	readonly wake_id: string;
}

const everyOf = (value: string | null): Every | null => (value === "hour" || value === "day" || value === "week" ? value : null);

const routineOf = (row: Row): Routine => ({
	id: row.id,
	task: row.task,
	every: everyOf(row.every),
	nextAt: row.enabled === 1 ? row.next_at : null,
	enabled: row.enabled === 1,
});

/**
 * The first time after `now` on the schedule that starts at `from`. A one-off
 * keeps its time, or runs now once that time has passed, so its wake is new.
 */
const nextAfter = (from: number, every: Every | null, now: number) => {
	if (from > now) return from;
	if (every === null) return now;
	const period = PERIOD_MS[every];
	return from + Math.ceil((now - from + 1) / period) * period;
};

/** An alarm to arm: the entity sends a `Fire` for it. */
export interface Alarm {
	readonly routineId: string;
	readonly wakeId: string;
	readonly at: number;
}

/** The wake of routine `id` at `at`. The same wake always has the same id. */
const wakeIdOf = (id: string, at: number) => `${id}@${at}`;

export type RoutineStore = ReturnType<typeof makeRoutineStore>;

export const makeRoutineStore = (sql: SqlClient.SqlClient) => {
	const rows = sql<Row>`SELECT id, task, every, next_at, enabled, wake_id FROM routines ORDER BY created_at`;

	const list = Effect.map(rows, (all) => all.map(routineOf));

	const byId = (id: string) =>
		sql<Row>`SELECT id, task, every, next_at, enabled, wake_id FROM routines WHERE id = ${id}`.pipe(Effect.map((all) => all[0]));

	/** When the next enabled routine runs. */
	const nextAt = Effect.map(rows, (all) => {
		const times = all.filter((row) => row.enabled === 1).map((row) => row.next_at);
		return times.length === 0 ? undefined : Math.min(...times);
	});

	/** Gives the routine a new alarm at `at`, which replaces the one before. */
	const arm = (id: string, at: number) =>
		Effect.gen(function* () {
			const wakeId = wakeIdOf(id, at);
			yield* sql`UPDATE routines SET next_at = ${at}, wake_id = ${wakeId}, enabled = 1 WHERE id = ${id}`;
			return { routineId: id, wakeId, at } satisfies Alarm;
		});

	/** The alarm an enabled routine has armed, to send again after a crash. */
	const alarmOf = (id: string) =>
		Effect.map(byId(id), (row): Alarm | undefined =>
			row === undefined || row.enabled !== 1 ? undefined : { routineId: row.id, wakeId: row.wake_id, at: row.next_at },
		);

	/**
	 * Creates routine `id`, the id of the tool call that asks for it. With no
	 * `at`, it first runs one period from now. A time in the past fails.
	 */
	const create = (id: string, task: string, at: number | null, every: Every | null) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis;
			if (at !== null && at < now - 60_000) return yield* Effect.fail(`${new Date(at).toISOString()} is in the past. Pick a time after now.`);
			const first = at ?? now + PERIOD_MS[every ?? "day"];
			yield* sql`INSERT INTO routines (id, task, every, next_at, enabled, wake_id, created_at)
				VALUES (${id}, ${task}, ${every}, ${first}, 1, ${wakeIdOf(id, first)}, ${now})`;
			return routineOf((yield* byId(id))!);
		});

	/**
	 * Takes a fired alarm and returns the routine's task. A stale one returns
	 * `undefined`. A repeating routine is armed for its next time; a one-off is
	 * deleted.
	 */
	const fire = (id: string, wakeId: string) =>
		Effect.gen(function* () {
			const row = yield* byId(id);
			if (row === undefined || row.enabled !== 1 || row.wake_id !== wakeId) return undefined;
			const every = everyOf(row.every);
			if (every === null) yield* sql`DELETE FROM routines WHERE id = ${id}`;
			else yield* arm(id, nextAfter(row.next_at, every, yield* Clock.currentTimeMillis));
			return row.task;
		});

	/** Turns a routine off, or back on at its next time. Turning it on returns the alarm to arm. */
	const setEnabled = (id: string, enabled: boolean) =>
		Effect.gen(function* () {
			const row = yield* byId(id);
			if (row === undefined) return undefined;
			if (!enabled) {
				yield* sql`UPDATE routines SET enabled = 0, wake_id = '' WHERE id = ${id}`;
				return undefined;
			}
			return yield* arm(id, nextAfter(row.next_at, everyOf(row.every), yield* Clock.currentTimeMillis));
		});

	const remove = (id: string) =>
		Effect.gen(function* () {
			const existed = (yield* byId(id)) !== undefined;
			yield* sql`DELETE FROM routines WHERE id = ${id}`;
			return existed;
		});

	/** Deletes every routine, so each alarm still on its way does nothing. */
	const clear = sql`DELETE FROM routines`.pipe(Effect.asVoid);

	return { list, nextAt, alarmOf, create, fire, setEnabled, remove, clear };
};
