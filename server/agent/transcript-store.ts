/**
 * The transcript and its runs, in the entity's SQLite. Entries are append
 * only: each is saved once under its `(run, key)`, with the model message the
 * model reads for it.
 */
import { Clock, Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { Step, THINKING } from "../../shared/steps.ts";
import { type EndReason, Entry, type TranscriptItem } from "../../shared/transcript.ts";
import { type ContextRow, MAX_EARLIER_RUNS } from "./context.ts";

export const TRANSCRIPT_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS runs (
		run INTEGER PRIMARY KEY,
		send_id TEXT NOT NULL UNIQUE,
		started_at INTEGER NOT NULL,
		ended TEXT,
		stop_requested INTEGER NOT NULL DEFAULT 0,
		step TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS entries (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		run INTEGER NOT NULL,
		key TEXT NOT NULL,
		at INTEGER NOT NULL,
		entry TEXT NOT NULL,
		message TEXT,
		UNIQUE (run, key)
	)`,
];

const EntryJson = Schema.fromJsonString(Schema.toCodecJson(Entry));
const encodeEntry = Schema.encodeSync(EntryJson);
const decodeEntry = Schema.decodeUnknownSync(EntryJson);

const StepJson = Schema.fromJsonString(Step);
const encodeStep = Schema.encodeSync(StepJson);
const decodeStep = Schema.decodeUnknownOption(StepJson);

interface RunRow {
	readonly run: number;
	readonly send_id: string;
	readonly ended: string | null;
	readonly stop_requested: number;
	readonly step: string | null;
}

interface EntryRow {
	readonly seq: number;
	readonly run: number;
	readonly at: number;
	readonly entry: string;
	readonly message: string | null;
}

const itemOf = (row: EntryRow): TranscriptItem => ({ seq: row.seq, run: row.run, at: row.at, entry: decodeEntry(row.entry) });

export type TranscriptStore = ReturnType<typeof makeTranscriptStore>;

export const makeTranscriptStore = (sql: SqlClient.SqlClient) => {
	const lastRun = sql<RunRow>`SELECT run, send_id, ended, stop_requested, step FROM runs ORDER BY run DESC LIMIT 1`.pipe(
		Effect.map((rows) => rows[0]),
	);

	/** The run that has not ended. At most one run is active. */
	const active = Effect.map(lastRun, (row) => (row !== undefined && row.ended === null ? row : undefined));

	/** What the active run does now, or `undefined` between runs. */
	const activeStep = Effect.map(active, (row) =>
		row === undefined ? undefined : Option.getOrElse(Option.flatMap(Option.fromNullishOr(row.step), decodeStep), () => THINKING),
	);

	const runOfSend = (sendId: string) =>
		sql<{ run: number }>`SELECT run FROM runs WHERE send_id = ${sendId}`.pipe(Effect.map((rows) => rows[0]?.run));

	const insertRun = (sendId: string) =>
		Effect.gen(function* () {
			const run = ((yield* lastRun)?.run ?? 0) + 1;
			yield* sql`INSERT INTO runs (run, send_id, started_at) VALUES (${run}, ${sendId}, ${yield* Clock.currentTimeMillis})`;
			return run;
		});

	const itemAt = (run: number, key: string) =>
		sql<EntryRow>`SELECT seq, run, at, entry, message FROM entries WHERE run = ${run} AND key = ${key}`.pipe(
			Effect.map((rows) => (rows[0] === undefined ? undefined : itemOf(rows[0]))),
		);

	const entryAt = (run: number, key: string) => Effect.map(itemAt(run, key), (item) => item?.entry);

	/**
	 * Saves one entry under `key` and returns the saved item. A key is saved
	 * once: a repeat saves nothing and returns the first item, with `isNew` false.
	 */
	const append = (run: number, key: string, entry: Entry, message: unknown) =>
		Effect.gen(function* () {
			const at = yield* Clock.currentTimeMillis;
			const messageJson = message === null || message === undefined ? null : JSON.stringify(message);
			const [row] = yield* sql<{ seq: number }>`
				INSERT INTO entries (run, key, at, entry, message) VALUES (${run}, ${key}, ${at}, ${encodeEntry(entry)}, ${messageJson})
				ON CONFLICT (run, key) DO NOTHING
				RETURNING seq`;
			if (row !== undefined) return { item: { seq: row.seq, run, at, entry } satisfies TranscriptItem, isNew: true };
			return { item: (yield* itemAt(run, key))!, isNew: false };
		});

	const endRun = (run: number, reason: EndReason) => sql`UPDATE runs SET ended = ${reason}, step = NULL WHERE run = ${run}`;

	const setStep = (run: number, step: Step) =>
		sql`UPDATE runs SET step = ${encodeStep(step)} WHERE run = ${run} AND ended IS NULL`.pipe(Effect.asVoid);

	const requestStop = (run: number) => sql`UPDATE runs SET stop_requested = 1 WHERE run = ${run}`.pipe(Effect.asVoid);

	const callStatus = (run: number, step: number) =>
		Effect.gen(function* () {
			const [row] = yield* sql<{ stop_requested: number }>`SELECT stop_requested FROM runs WHERE run = ${run}`;
			const [count] = yield* sql<{ count: number }>`
				SELECT COUNT(*) AS count FROM entries WHERE run = ${run} AND key LIKE ${`thinking:${step}:%`}`;
			return { stopRequested: (row?.stop_requested ?? 0) === 1, attempts: count?.count ?? 0 };
		});

	const items = sql<EntryRow>`SELECT seq, run, at, entry, message FROM entries ORDER BY seq`.pipe(
		Effect.map((rows) => rows.map(itemOf)),
	);

	/** The rows the model reads in run `run`: the earlier runs, bounded, and this run. */
	const contextRows = (run: number) =>
		sql<EntryRow>`SELECT seq, run, at, entry, message FROM entries WHERE run > ${run - MAX_EARLIER_RUNS - 1} AND run <= ${run} ORDER BY seq`.pipe(
			Effect.map((rows) => rows.map((row): ContextRow => ({ run: row.run, entry: itemOf(row).entry, message: row.message }))),
		);

	/** How the last ended run ended, for the status. */
	const lastEnded = Effect.gen(function* () {
		const [row] = yield* sql<EntryRow>`SELECT seq, run, at, entry, message FROM entries WHERE key = 'ended' ORDER BY seq DESC LIMIT 1`;
		if (row === undefined) return undefined;
		const entry = itemOf(row).entry;
		return entry._tag === "Ended" ? { reason: entry.reason, message: entry.message } : undefined;
	});

	/** The text of the reply that ended the latest run that ended with an answer. */
	const lastAnswer = Effect.gen(function* () {
		const [row] = yield* sql<EntryRow>`
			SELECT entries.seq, entries.run, entries.at, entries.entry, entries.message FROM entries
			JOIN runs ON runs.run = entries.run
			WHERE runs.ended = 'done' AND entries.key LIKE 'assistant:%'
			ORDER BY entries.seq DESC LIMIT 1`;
		if (row === undefined) return undefined;
		const entry = itemOf(row).entry;
		return entry._tag === "Assistant" ? entry.text : undefined;
	});

	return { lastRun, active, activeStep, runOfSend, insertRun, append, entryAt, endRun, setStep, requestStop, callStatus, items, contextRows, lastEnded, lastAnswer };
};
