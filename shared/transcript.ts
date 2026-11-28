/**
 * The transcript of a conversation: an append-only list of immutable entries,
 * grouped into runs. A run starts with one `User` entry and ends with one
 * `Ended` entry. The server and the browser both import this file, so every
 * entry is typed end to end.
 *
 * The model reads the transcript too, but through the model message saved
 * beside each entry on the server. The browser sees only the entries.
 */
import { Schema } from "effect";

/** The longest message a person can send. */
export const MAX_PROMPT_LENGTH = 2000;

/** One message. It has the same limits everywhere it travels. */
export const Prompt = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PROMPT_LENGTH));

/** The key of run `run` of a conversation. It is also the run's workflow idempotency key. */
export const runKeyOf = (conversationKey: string, run: number) => `${conversationKey}.${run}`;

/** A tool call that a model reply asked for. `input` is JSON text. */
export const ToolCall = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	input: Schema.String,
	/** The provider ran it during the model call, for example a web search. */
	providerExecuted: Schema.Boolean,
});
export type ToolCall = typeof ToolCall.Type;

/**
 * An image you attached to a message, uploaded with `POST /uploads` and
 * served at `GET /uploads/:id`. Its id is `<chat key>/<uuid>`. The transcript
 * keeps only this metadata; the bytes stay in the chat's `Chat` actor.
 */
export const Attachment = Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String, size: Schema.Number });
export type Attachment = typeof Attachment.Type;

/** How a run ended. */
export const EndReason = Schema.Literals(["done", "stopped", "failed"]);
export type EndReason = typeof EndReason.Type;

export const Entry = Schema.Union([
	/** The message that starts a run: yours, or the task of a routine that fired. */
	Schema.TaggedStruct("User", {
		text: Schema.String,
		from: Schema.Literals(["you", "routine"]),
		/** Absent on entries saved before attachments existed. */
		attachments: Schema.optionalKey(Schema.Array(Attachment)),
	}),
	/** Your message that joined the running run before its next model call. */
	Schema.TaggedStruct("Steer", { text: Schema.String, attachments: Schema.optionalKey(Schema.Array(Attachment)) }),
	/** A model call started. `resumed` is true when a restart cut off an earlier attempt. */
	Schema.TaggedStruct("Thinking", { step: Schema.Number, attempt: Schema.Number, resumed: Schema.Boolean }),
	/** One model reply: its text, its thinking summary and the tool calls it made. */
	Schema.TaggedStruct("Assistant", {
		step: Schema.Number,
		text: Schema.String,
		reasoning: Schema.String,
		calls: Schema.Array(ToolCall),
		/** The provider paused a long turn, so the run calls the model again to continue it. */
		paused: Schema.optional(Schema.Boolean),
	}),
	/** The result of one tool call, shortened for display. `output` is JSON text. */
	Schema.TaggedStruct("ToolResult", {
		callId: Schema.String,
		name: Schema.String,
		output: Schema.String,
		isFailure: Schema.Boolean,
	}),
	/** Something worth a line in the trail: a retry, a timeout. */
	Schema.TaggedStruct("Notice", { text: Schema.String }),
	Schema.TaggedStruct("Ended", { reason: EndReason, message: Schema.String }),
]).pipe(Schema.toTaggedUnion("_tag"));
export type Entry = typeof Entry.Type;

/** A saved entry. `seq` orders the transcript. `at` is Unix milliseconds. */
export const TranscriptItem = Schema.Struct({
	seq: Schema.Number,
	run: Schema.Number,
	at: Schema.Number,
	entry: Entry,
});
export type TranscriptItem = typeof TranscriptItem.Type;

/** A tool that the provider runs during a model call, as it streams. */
export const LiveTool = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	input: Schema.String,
	/** `null` until the result arrives. */
	output: Schema.NullOr(Schema.String),
	isFailure: Schema.Boolean,
});
export type LiveTool = typeof LiveTool.Type;

/** The model call that streams now, in memory only. */
export const Streaming = Schema.Struct({
	step: Schema.Number,
	text: Schema.String,
	reasoning: Schema.String,
	tools: Schema.Array(LiveTool),
});
export type Streaming = typeof Streaming.Type;
