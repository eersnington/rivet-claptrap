/**
 * Reads one run's transcript into what the page shows: the message that
 * started it, its thinking and tool steps, the sources the agent found and
 * read, the answer, and how the run ended.
 */
import { Option } from "effect";
import { hostOf, STEP_VERBS, type StepKind, stepOf } from "../../shared/steps.ts";
import type { Attachment, Entry, ToolCall } from "../../shared/transcript.ts";
import { type Block, citedUrls, normalizeUrl, parseMarkdown } from "./markdown.ts";
import type { LiveCall, RunView } from "./model.ts";

export type ToolStatus = "running" | "done" | "failed" | "stopped";

export type Activity =
	| { readonly _tag: "Thought"; readonly key: string; readonly text: string }
	| {
			readonly _tag: "Tool";
			readonly key: string;
			readonly kind: StepKind;
			readonly status: ToolStatus;
			/** For example "Searching" or "Read". */
			readonly verb: string;
			/** The query, the host, the command or the question. */
			readonly maybeSubject: Option.Option<string>;
			/** A short result, for example "6 results" or "exit 0". */
			readonly maybeResult: Option.Option<string>;
			/** What the step shows when it opens. */
			readonly details: ReadonlyArray<string>;
			readonly maybeLink: Option.Option<string>;
	  }
	| { readonly _tag: "Note"; readonly key: string; readonly text: string }
	/** Your message that joined the run at this step. */
	| { readonly _tag: "Steer"; readonly key: string; readonly prompt: string; readonly attachments: ReadonlyArray<Attachment> };

export interface RunSource {
	readonly url: string;
	readonly title: string;
	readonly host: string;
	readonly excerpt: string;
	/** The answer cites it. */
	readonly isCited: boolean;
}

export type RunPhase =
	/** `startedAt` is when the run last picked work up: its start, or the answer to its question. */
	| { readonly _tag: "Working"; readonly startedAt: number; readonly headline: string }
	| { readonly _tag: "Answered"; readonly tookMs: number }
	| { readonly _tag: "Failed"; readonly message: string }
	| { readonly _tag: "Stopped"; readonly tookMs: number };

export interface RunSummary {
	readonly prompt: string;
	/** The images sent with the message that started the run. */
	readonly attachments: ReadonlyArray<Attachment>;
	readonly from: "you" | "routine";
	readonly startedAt: number;
	readonly phase: RunPhase;
	readonly activities: ReadonlyArray<Activity>;
	/** Cited sources first, in the order the answer cites them, then the pages it read. */
	readonly sources: ReadonlyArray<RunSource>;
	/** The saved answer, or the reply that streams now. */
	readonly answerText: string;
	readonly answerBlocks: ReadonlyArray<Block>;
	readonly isAnswerFinal: boolean;
	readonly isAnswerStreaming: boolean;
}

const MAX_EXCERPT_CHARS = 240;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

const parse = (json: string): unknown => {
	try {
		return JSON.parse(json);
	} catch {
		return json;
	}
};

const field = (value: unknown, key: string): unknown =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

type Source = Omit<RunSource, "isCited">;

interface ToolReading {
	readonly maybeResult: Option.Option<string>;
	readonly details: ReadonlyArray<string>;
	readonly maybeLink: Option.Option<string>;
	/** Pages a search found: an answer may cite them. */
	readonly found: ReadonlyArray<Source>;
	/** A page the agent read. */
	readonly maybeRead: Option.Option<Source>;
}

const NOTHING: ToolReading = { maybeResult: Option.none(), details: [], maybeLink: Option.none(), found: [], maybeRead: Option.none() };

/** Reads a tool's shortened output, as the server saved it. */
const readOutput = (kind: StepKind, name: string, output: string): ToolReading => {
	const value = parse(output);
	switch (kind) {
		case "search": {
			const hits = Array.isArray(value) ? value.map((hit) => ({ url: textOf(field(hit, "url")), title: textOf(field(hit, "title")) })) : [];
			return {
				...NOTHING,
				maybeResult: Option.some(plural(hits.length, "result", "results")),
				details: hits.map((hit) => hit.title || hit.url),
				found: hits.map((hit) => ({ url: hit.url, title: hit.title || hostOf(hit.url), host: hostOf(hit.url), excerpt: "" })),
			};
		}
		case "read": {
			const url = textOf(field(value, "url"));
			const excerpt = truncate(textOf(field(value, "excerpt")), MAX_EXCERPT_CHARS);
			const source = { url, title: textOf(field(value, "title")) || hostOf(url), host: hostOf(url), excerpt };
			return { ...NOTHING, details: excerpt === "" ? [] : [excerpt], maybeLink: Option.some(url), maybeRead: Option.some(source) };
		}
		case "code": {
			const code = field(value, "returnCode");
			const printed = [textOf(field(value, "stdout")), textOf(field(value, "stderr"))].filter((part) => part.trim() !== "");
			return {
				...NOTHING,
				maybeResult: typeof code === "number" ? Option.some(code === 0 ? "done" : `exit ${code}`) : Option.none(),
				details: printed.map((part) => truncate(part.trim(), 600)),
			};
		}
		case "remember":
			return Array.isArray(value)
				? { ...NOTHING, maybeResult: Option.some(plural(value.length, "note", "notes")), details: value.map((note) => textOf(field(note, "text"))) }
				: { ...NOTHING, maybeResult: Option.some("saved") };
		case "schedule":
			if (name === "list_routines" && Array.isArray(value)) return { ...NOTHING, maybeResult: Option.some(plural(value.length, "routine", "routines")) };
			if (typeof value === "string") return { ...NOTHING, maybeResult: Option.some("failed"), details: [value] };
			return { ...NOTHING, maybeResult: Option.some(name === "cancel_routine" ? "deleted" : "created") };
		case "ask": {
			const answer = textOf(field(value, "answer"));
			return field(value, "stopped") === true
				? { ...NOTHING, maybeResult: Option.some("stopped") }
				: { ...NOTHING, maybeResult: Option.some(`“${truncate(answer, 80)}”`) };
		}
		case "notify":
		case "think":
		case "tool":
			return NOTHING;
	}
};

const toolActivity = (call: Pick<ToolCall, "id" | "name" | "input">, output: Option.Option<{ readonly text: string; readonly isFailure: boolean }>, isEnded: boolean) => {
	const step = stepOf(call.name, call.input);
	const reading = Option.match(output, { onNone: () => NOTHING, onSome: ({ text }) => readOutput(step.kind, call.name, text) });
	const status: ToolStatus = Option.match(output, {
		onNone: () => (isEnded ? "stopped" : "running"),
		onSome: ({ isFailure }) => (isFailure ? "failed" : "done"),
	});
	const activity: Activity = {
		_tag: "Tool",
		key: `tool-${call.id}`,
		kind: step.kind,
		status,
		verb: STEP_VERBS[step.kind][status === "running" ? 0 : 1],
		maybeSubject: Option.filter(Option.some(step.detail), (subject) => subject !== ""),
		maybeResult: status === "failed" ? Option.some("failed") : reading.maybeResult,
		details: status === "failed" ? Option.toArray(Option.map(output, ({ text }) => truncate(String(parse(text)), MAX_EXCERPT_CHARS))) : reading.details,
		maybeLink: status === "done" ? reading.maybeLink : Option.none(),
	};
	return { activity, reading: status === "done" ? reading : NOTHING };
};

const headlineOf = (activities: ReadonlyArray<Activity>) => {
	const running = activities.findLast((activity) => activity._tag === "Tool" && activity.status === "running");
	if (running?._tag !== "Tool") return "Thinking";
	return Option.match(running.maybeSubject, { onNone: () => running.verb, onSome: (subject) => `${running.verb}: ${subject}` });
};

/** The face of a working run: what its running step does. */
export const liveKindOf = (activities: ReadonlyArray<Activity>): StepKind => {
	const running = activities.findLast((activity) => activity._tag === "Tool" && activity.status === "running");
	return running?._tag === "Tool" ? running.kind : "think";
};

/**
 * Reads everything one run shows. `maybeLive` is the model call that streams
 * now, when it belongs to this run. `earlierSources` are the pages earlier
 * runs found, because an answer can cite them again.
 */
export const summarizeRun = (
	view: RunView,
	maybeLive: Option.Option<LiveCall>,
	earlierSources: ReadonlyArray<Source> = [],
): RunSummary => {
	const entries = view.items.map(({ entry }) => entry);
	const user = entries.find((entry): entry is Extract<Entry, { _tag: "User" }> => entry._tag === "User");
	const startedAt = view.items[0]?.at ?? 0;
	// The live timer counts from the last time the run picked work up again: its start, or your answer to its question.
	const answeredAt = view.items.findLast(({ entry }) => entry._tag === "ToolResult" && entry.name === "ask_user")?.at;
	const workingSince = Math.max(startedAt, answeredAt ?? 0);
	const endItem = view.items.find(({ entry }) => entry._tag === "Ended");
	const ended = endItem?.entry._tag === "Ended" ? endItem.entry : undefined;
	const results = new Map(
		entries.flatMap((entry) => (entry._tag === "ToolResult" ? [[entry.callId, { text: entry.output, isFailure: entry.isFailure }] as const] : [])),
	);

	const activities: Array<Activity> = [];
	const found: Array<Source> = [];
	const read: Array<Source> = [];
	const addTool = (call: Pick<ToolCall, "id" | "name" | "input">, output: Option.Option<{ readonly text: string; readonly isFailure: boolean }>) => {
		const { activity, reading } = toolActivity(call, output, ended !== undefined);
		activities.push(activity);
		found.push(...reading.found);
		for (const source of Option.toArray(reading.maybeRead)) {
			if (!read.some(({ url }) => normalizeUrl(url) === normalizeUrl(source.url))) read.push(source);
		}
	};

	let answer = "";
	for (const entry of entries) {
		switch (entry._tag) {
			case "Thinking":
				if (entry.resumed) activities.push({ _tag: "Note", key: `resumed-${entry.step}`, text: "The server restarted. The run picked up where it stopped." });
				break;
			case "Assistant":
				if (entry.reasoning.trim() !== "") activities.push({ _tag: "Thought", key: `thought-${entry.step}`, text: entry.reasoning });
				for (const call of entry.calls) addTool(call, Option.fromNullishOr(results.get(call.id)));
				// A reply is the answer when it asks for no tool of ours. Provider tools, such as web search, ran inside the same call, so the run can end on it.
				if (entry.calls.every((call) => call.providerExecuted) && entry.text !== "") answer = entry.text;
				break;
			case "Steer":
				activities.push({ _tag: "Steer", key: `steer-${activities.length}`, prompt: entry.text, attachments: entry.attachments ?? [] });
				break;
			case "Notice":
				activities.push({ _tag: "Note", key: `note-${activities.length}`, text: entry.text });
				break;
			case "User":
			case "ToolResult":
			case "Ended":
				break;
		}
	}

	// The model call that streams now: its thinking, the provider's tools, and its text.
	const live = Option.getOrUndefined(Option.filter(maybeLive, (call) => call.run === view.run && ended === undefined));
	if (live !== undefined) {
		if (live.reasoning.trim() !== "") activities.push({ _tag: "Thought", key: `thought-${live.step}`, text: live.reasoning });
		for (const tool of live.tools) {
			addTool(tool, tool.output === null ? Option.none() : Option.some({ text: tool.output, isFailure: tool.isFailure }));
		}
	}
	const isAnswerStreaming = ended === undefined && live !== undefined && live.text !== "";
	const answerText = isAnswerStreaming ? live.text : answer;
	const answerBlocks = parseMarkdown(answerText, { streaming: isAnswerStreaming });

	// Sources: cited ones first, in citation order, then the others that the agent read.
	const known = [...read, ...found, ...earlierSources];
	const cited = citedUrls(answerBlocks);
	const citedKeys = new Set(cited.map(normalizeUrl));
	const sources: Array<RunSource> = cited.map((url) => {
		const source = known.find((candidate) => normalizeUrl(candidate.url) === normalizeUrl(url));
		return source === undefined ? { url, title: hostOf(url), host: hostOf(url), excerpt: "", isCited: true } : { ...source, isCited: true };
	});
	for (const source of read) if (!citedKeys.has(normalizeUrl(source.url))) sources.push({ ...source, isCited: false });

	const tookMs = Math.max(0, (endItem?.at ?? startedAt) - startedAt);
	const phase: RunPhase =
		ended === undefined
			? { _tag: "Working", startedAt: workingSince, headline: headlineOf(activities) }
			: ended.reason === "done"
				? { _tag: "Answered", tookMs }
				: ended.reason === "stopped"
					? { _tag: "Stopped", tookMs }
					: { _tag: "Failed", message: ended.message };

	return {
		prompt: user?.text ?? "",
		attachments: user?.attachments ?? [],
		from: user?.from ?? "you",
		startedAt,
		phase,
		activities,
		sources,
		answerText,
		answerBlocks,
		isAnswerFinal: ended !== undefined && answerText !== "",
		isAnswerStreaming,
	};
};

/** The pages a run found or read, for later runs that cite them again. */
export const sourcesOf = (summary: RunSummary): ReadonlyArray<Source> => summary.sources.filter((source) => source.title !== source.host);
