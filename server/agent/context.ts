/**
 * What the model reads before each call: the system prompt, the earlier runs
 * in short (each message that started or steered one, and its answer), then
 * the active run in full, from the model message saved beside each entry. It
 * has no I/O.
 */
import type { Prompt } from "effect/ai";
import type { Attachment, Entry } from "../../shared/transcript.ts";
import { capabilityPrompt } from "../capabilities/registry.ts";
import { attachmentPart } from "../uploads.ts";

/** The model sees at most this many earlier runs, so a long chat keeps a bounded prompt. */
export const MAX_EARLIER_RUNS = 12;

export interface ContextRow {
	readonly run: number;
	readonly entry: Entry;
	/** The model message saved with the entry: JSON text, or `null` for an entry the model does not read. */
	readonly message: string | null;
}

const BASE_PROMPT = [
	"You are a claptrap, an agent that does tasks for the user from start to finish.",
	"Work step by step with your tools, and keep going until the task is actually done.",
	"Then answer in Markdown: the direct answer first, then the key facts in short paragraphs, a short list or a small table.",
	"Earlier runs of this conversation come first, in short. Use them and your notes for context.",
].join(" ");

/** The current time in the user's zone, so "tomorrow at 9" and "every morning" mean theirs. */
const timeLine = (now: number, timeZone: string) => {
	let local: string;
	try {
		local = new Date(now).toLocaleString("en-US", { timeZone, dateStyle: "full", timeStyle: "long" });
	} catch {
		// A zone the runtime does not know falls back to UTC.
		return `It is now ${new Date(now).toISOString()} (UTC).`;
	}
	return `It is now ${local} (${new Date(now).toISOString()}). The user's time zone is ${timeZone}.`;
};

export const systemPromptOf = (now: number, timeZone: string) =>
	`${BASE_PROMPT}\n\n${timeLine(now, timeZone)}\n\n${capabilityPrompt}`;

/** A user message: its images first, then its text. An image is saved by its upload id, never its bytes. */
const userMessage = (text: string, attachments: ReadonlyArray<Attachment> = []): Prompt.MessageEncoded => ({
	role: "user",
	content: [...attachments.map(attachmentPart), { type: "text", text }],
});

/** The model message that starts a run. A routine's run says where its task came from. */
export const runStartMessage = (entry: Extract<Entry, { _tag: "User" }>): Prompt.MessageEncoded =>
	userMessage(entry.from === "routine" ? `A routine you scheduled is due. Its task: ${entry.text}` : entry.text, entry.attachments);

export const steerMessage = (entry: Extract<Entry, { _tag: "Steer" }>) => userMessage(entry.text, entry.attachments);

/** The messages of earlier runs: what started or steered each, and its last answer. */
const earlierMessages = (rows: ReadonlyArray<ContextRow>): Array<Prompt.MessageEncoded> => {
	const messages: Array<Prompt.MessageEncoded> = [];
	let answer = "";
	let run: number | undefined;
	const flush = () => {
		if (answer !== "") messages.push({ role: "assistant", content: answer });
		answer = "";
	};
	for (const row of rows) {
		if (row.run !== run) {
			flush();
			run = row.run;
		}
		switch (row.entry._tag) {
			case "User":
				messages.push(runStartMessage(row.entry));
				break;
			case "Steer":
				messages.push(steerMessage(row.entry));
				break;
			case "Assistant":
				if (row.entry.text !== "") answer = row.entry.text;
				break;
			case "Thinking":
			case "ToolResult":
			case "Notice":
			case "Ended":
				break;
		}
	}
	flush();
	return messages;
};

/** The whole prompt of a model call in run `run`. `rows` are in transcript order. */
export const modelMessagesOf = (
	system: string,
	rows: ReadonlyArray<ContextRow>,
	run: number,
): Array<Prompt.MessageEncoded> => [
	{ role: "system", content: system },
	...earlierMessages(rows.filter((row) => row.run < run)),
	...rows
		.filter((row) => row.run === run && row.message !== null)
		.map((row) => JSON.parse(row.message!) as Prompt.MessageEncoded),
];
