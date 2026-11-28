/**
 * The contracts that the browser uses: the `Chat` actor, the live channel of
 * one conversation, and the `Directory` actor, the live status of every agent.
 *
 * The conversation itself is the `Conversation` entity, and each run is an
 * `AgentRun` workflow; both run on Effect Cluster, which cannot push events to
 * a browser. So the browser talks only to this actor. It forwards sends and
 * reads to the entity, runs each streaming model call so thinking and tokens
 * reach the browsers at once, and broadcasts each saved entry.
 */
import { Action, Actor, Event } from "@rivetkit/effect";
import { Schema } from "effect";
import { Mascot } from "./mascot.ts";
import { Step } from "./steps.ts";
import { Attachment, LiveTool, Prompt, Streaming, TranscriptItem } from "./transcript.ts";

// MODELS

/**
 * How hard the model thinks before it answers, from least to most: the
 * Claude API's `output_config.effort`. Higher effort spends more tokens.
 */
export const Effort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
export type Effort = typeof Effort.Type;

/**
 * The effort of an agent that never chose one. It is the API's default for
 * `DEFAULT_MODEL`, so agents saved before effort existed run as they did.
 */
export const DEFAULT_EFFORT: Effort = "medium";

/**
 * The models an agent can run on, each with the effort levels it accepts.
 * An empty `efforts` means the model takes no effort, and none is sent.
 */
export const MODELS = [
	{ id: "claude-fable-5-2", label: "Claude Fable 5.2", efforts: Effort.literals },
	{ id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: Effort.literals },
	{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: Effort.literals },
	{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5", efforts: Effort.literals },
] as const satisfies ReadonlyArray<{ readonly id: string; readonly label: string; readonly efforts: ReadonlyArray<Effort> }>;

export const ModelId = Schema.Literals(MODELS.map((model) => model.id));
export type ModelId = typeof ModelId.Type;

/** The model of a new agent, and of `ANTHROPIC_MODEL` when it names no model in `MODELS`. */
export const DEFAULT_MODEL: ModelId = "claude-opus-5-5";

// INBOX

/**
 * What a message sent while a run is active does: `steer` joins the run
 * before its next model call, and `queue` starts its own run after it.
 */
export const SendMode = Schema.Literals(["steer", "queue"]);
export type SendMode = typeof SendMode.Type;

/** A message that waits: to join the active run, or to start the next one. */
export const InboxItem = Schema.Struct({
	sendId: Schema.String,
	mode: SendMode,
	text: Schema.String,
	from: Schema.Literals(["you", "routine"]),
	at: Schema.Number,
	/** The images sent with the message. Absent when it has none. */
	attachments: Schema.optionalKey(Schema.Array(Attachment)),
});
export type InboxItem = typeof InboxItem.Type;

/** A send started a run, waits in the inbox, or answered the agent's question. */
export const SendOutcome = Schema.Union([
	Schema.TaggedStruct("Started", { run: Schema.Number }),
	Schema.TaggedStruct("Held", { item: InboxItem }),
	Schema.TaggedStruct("Answered", {}),
]).pipe(Schema.toTaggedUnion("_tag"));
export type SendOutcome = typeof SendOutcome.Type;

// AGENT

export const Every = Schema.Literals(["hour", "day", "week"]);
export type Every = typeof Every.Type;

/** A task the agent runs on its own, once at `nextAt` or again every `every`. */
export const Routine = Schema.Struct({
	id: Schema.String,
	task: Schema.String,
	/** When it runs next, in Unix ms. `null` while it is off. */
	nextAt: Schema.NullOr(Schema.Number),
	every: Schema.NullOr(Every),
	enabled: Schema.Boolean,
});
export type Routine = typeof Routine.Type;

/** A question the agent asked you. The run waits for your answer. */
export const Ask = Schema.Struct({
	callId: Schema.String,
	question: Schema.String,
	choices: Schema.Array(Schema.String),
});
export type Ask = typeof Ask.Type;

/**
 * Where an agent is, derived from its runs and routines, never stored:
 * a run is active, a run waits for your answer, a routine is armed, or none
 * of these after the last run ended.
 */
export const AgentStatus = Schema.Union([
	Schema.TaggedStruct("Working", { step: Step }),
	Schema.TaggedStruct("Waiting", { question: Schema.String }),
	Schema.TaggedStruct("Scheduled", { at: Schema.Number }),
	Schema.TaggedStruct("Stopped", {}),
	Schema.TaggedStruct("Failed", { message: Schema.String }),
	Schema.TaggedStruct("Idle", {}),
]).pipe(Schema.toTaggedUnion("_tag"));
export type AgentStatus = typeof AgentStatus.Type;

/** An agent as its chat page shows it. Every chat is one. */
export const AgentState = Schema.Struct({
	status: AgentStatus,
	/** The active run, or `null` between runs. */
	run: Schema.NullOr(Schema.Number),
	model: ModelId,
	/** The effort the agent asks for. A call on a model that does not accept it uses the nearest level the model accepts. */
	effort: Effort,
	/** How the agent looks and what it is called. */
	mascot: Mascot,
	/** A short title a small model wrote from the first message. Empty until it arrives. */
	title: Schema.String,
	/** What the agent asked you to look at with `notify`. Empty once you have seen it. */
	attention: Schema.String,
	/** Messages that wait, oldest first. */
	inbox: Schema.Array(InboxItem),
	routines: Schema.Array(Routine),
	/** The question the active run waits on. */
	ask: Schema.NullOr(Ask),
});
export type AgentState = typeof AgentState.Type;

/** The longest title you can give an agent. */
export const MAX_TITLE_LENGTH = 80;

/** The longest `AgentSummary.excerpt`. */
export const MAX_EXCERPT_LENGTH = 160;

/** An agent in the sidebar list. */
export const AgentSummary = Schema.Struct({
	key: Schema.String,
	status: AgentStatus,
	title: Schema.String,
	mascot: Mascot,
	attention: Schema.String,
	/**
	 * The last line of the agent's latest answer, as plain text of at most
	 * `MAX_EXCERPT_LENGTH` characters. Absent until a run ends with an answer,
	 * and in summaries saved before it existed.
	 */
	excerpt: Schema.optionalKey(Schema.String),
	/** When the agent last changed, in Unix ms. */
	at: Schema.Number,
});
export type AgentSummary = typeof AgentSummary.Type;

// CHAT

/** A whole conversation: its transcript, the model call that streams now, and its agent. */
export const ChatSnapshot = Schema.Struct({
	items: Schema.Array(TranscriptItem),
	streaming: Schema.NullOr(Schema.Struct({ run: Schema.Number, ...Streaming.fields })),
	agent: AgentState,
});
export type ChatSnapshot = typeof ChatSnapshot.Type;

/** The chat was deleted. It takes no more messages or changes. */
export class ChatDeleted extends Schema.TaggedError<ChatDeleted>()("ChatDeleted", {}) {}

/** A title must have 1 to `MAX_TITLE_LENGTH` characters after trimming. */
export class InvalidTitle extends Schema.TaggedError<InvalidTitle>()("InvalidTitle", { message: Schema.String }) {}

/**
 * Sends a message. With no run active it starts a run; while one is active it
 * waits in the inbox by `mode`; while the run waits on a question it is the
 * answer. `sendId` makes it idempotent. `timeZone` is the browser's IANA zone,
 * so a routine "every morning" means your morning. A deleted chat refuses it.
 * `attachments` are images uploaded with `POST /uploads`; the model sees them
 * before the text. An answer is text only, so the images of an answer join
 * the run as a steer right after it.
 */
export const Send = Action.make("Send", {
	payload: {
		sendId: Schema.String,
		prompt: Prompt,
		mode: SendMode,
		timeZone: Schema.String,
		attachments: Schema.optionalKey(Schema.Array(Attachment)),
	},
	success: SendOutcome,
	error: ChatDeleted,
});

/** Answers the question the active run waits on. */
export const Answer = Action.make("Answer", { payload: { callId: Schema.String, text: Prompt } });

/** Takes a waiting message out of the inbox. */
export const Unqueue = Action.make("Unqueue", { payload: { sendId: Schema.String } });

/**
 * Stops a run. A model call in progress ends at once; a tool call in progress
 * finishes first. The request is saved, so it holds across a restart.
 */
export const Stop = Action.make("Stop", { payload: { run: Schema.Number } });

/** Clears the agent's notice once the page has shown it. */
export const Seen = Action.make("Seen", {});

export const SetModel = Action.make("SetModel", { payload: { model: ModelId } });

/** Sets the effort of the agent's next model calls. The same effort again changes nothing. */
export const SetEffort = Action.make("SetEffort", { payload: { effort: Effort } });

export const SetRoutineEnabled = Action.make("SetRoutineEnabled", {
	payload: { id: Schema.String, enabled: Schema.Boolean },
});

export const DeleteRoutine = Action.make("DeleteRoutine", { payload: { id: Schema.String } });

/** Changes how the agent looks and what it is called. */
export const SetMascot = Action.make("SetMascot", { payload: { mascot: Mascot } });

/**
 * Gives the agent your title, trimmed. It replaces the automatic title, and a
 * later automatic title never replaces it. The same title again changes nothing.
 */
export const Rename = Action.make("Rename", {
	payload: { title: Schema.String },
	error: Schema.Union([InvalidTitle, ChatDeleted]),
});

/**
 * Deletes the chat: stops its active run, cancels its routines and takes it
 * out of the `Directory`. Afterwards `GetChat` reads it as a chat with no
 * runs, and `Send` fails with `ChatDeleted`. Deleting it again changes nothing.
 */
export const Delete = Action.make("Delete", {});

/**
 * Reads the whole conversation. A conversation with no runs does not exist
 * yet, and a deleted one reads the same way.
 */
export const GetChat = Action.make("GetChat", { success: ChatSnapshot });

/** What one model call returns to the workflow. */
export const ModelReply = Schema.Struct({
	/** The assistant message as `effect/ai` encodes it, or `null` when the call ended early. */
	message: Schema.NullOr(Schema.Json),
	/** The provider paused a long turn; the run calls the model again to continue it. */
	paused: Schema.Boolean,
	stopped: Schema.Boolean,
	timedOut: Schema.Boolean,
});
export type ModelReply = typeof ModelReply.Type;

/** The provider refused or failed a model call. The run retries it, then fails with this message. */
export class ModelCallError extends Schema.TaggedError<ModelCallError>()("ModelCallError", { message: Schema.String }) {}

/**
 * Runs one model call of a run and streams it to the browsers. The `AgentRun`
 * workflow calls it from a model activity. A stop or the timeout ends it early.
 */
export const StreamModel = Action.make("StreamModel", {
	payload: {
		run: Schema.Number,
		step: Schema.Number,
		model: ModelId,
		effort: Effort,
		messages: Schema.Array(Schema.Json),
		timeoutMs: Schema.Number,
	},
	success: ModelReply,
	error: ModelCallError,
});

/** Sends a newly saved entry to the browsers. The entity calls it. */
export const Publish = Action.make("Publish", { payload: { item: TranscriptItem } });

/** Sends a changed agent to the browsers. The entity calls it. */
export const PublishAgent = Action.make("PublishAgent", { payload: { agent: AgentState } });

/** A new entry was saved. */
export const Appended = Event.make("Appended", { payload: { item: TranscriptItem } });

/** The agent changed: its status, its inbox or its routines. */
export const AgentChanged = Event.make("AgentChanged", { payload: { agent: AgentState } });

/**
 * The model wrote more of its reply. Tokens are not saved one by one.
 * `offset` is where `delta` starts, so a client can tell a repeated token
 * from a missed one.
 */
export const Token = Event.make("Token", {
	payload: { run: Schema.Number, step: Schema.Number, offset: Schema.Number, delta: Schema.String },
});

/** The model wrote more of its thinking summary. It works like `Token`. */
export const Reasoning = Event.make("Reasoning", {
	payload: { run: Schema.Number, step: Schema.Number, offset: Schema.Number, delta: Schema.String },
});

/** A tool that the provider runs during the model call started or returned. */
export const ToolStreamed = Event.make("ToolStreamed", {
	payload: { run: Schema.Number, step: Schema.Number, tool: LiveTool },
});

/**
 * Saves an image of this chat under its id, which is the key: saving the
 * same id again keeps the first save. The server calls it from `POST /uploads`.
 */
export const SaveUpload = Action.make("SaveUpload", {
	payload: { id: Schema.String, name: Schema.String, mime: Schema.String, bytes: Schema.Uint8Array },
});

/** An image of this chat, or `null` when it is gone. */
export const ReadUpload = Action.make("ReadUpload", {
	payload: { id: Schema.String },
	success: Schema.NullOr(Schema.Struct({ mime: Schema.String, bytes: Schema.Uint8Array })),
});

/** Deletes images of this chat. An id that is gone already counts as deleted. */
export const DeleteUploads = Action.make("DeleteUploads", { payload: { ids: Schema.Array(Schema.String) } });

export const Chat = Actor.make("Chat", {
	actions: [
		Send,
		Answer,
		Unqueue,
		Stop,
		Seen,
		SetModel,
		SetEffort,
		SetRoutineEnabled,
		DeleteRoutine,
		SetMascot,
		Rename,
		Delete,
		GetChat,
		StreamModel,
		Publish,
		PublishAgent,
		SaveUpload,
		ReadUpload,
		DeleteUploads,
	],
	events: [Appended, AgentChanged, Token, Reasoning, ToolStreamed],
});

// DIRECTORY

/** The latest summary of each of `keys`. A key with no agent yet is left out. */
export const Statuses = Action.make("Statuses", {
	payload: { keys: Schema.Array(Schema.String) },
	success: Schema.Array(AgentSummary),
});

/** Saves an agent's summary and sends it to the browsers. The entity calls it. */
export const Update = Action.make("Update", { payload: { summary: AgentSummary } });

/** Forgets a deleted agent's summary and tells the browsers. The entity calls it. A removed key stays removed. */
export const Remove = Action.make("Remove", { payload: { key: Schema.String } });

/** An agent's summary changed. */
export const SummaryChanged = Event.make("SummaryChanged", { payload: { summary: AgentSummary } });

/** An agent was deleted. */
export const SummaryRemoved = Event.make("SummaryRemoved", { payload: { key: Schema.String } });

/**
 * One actor, keyed `all`, that knows every agent's status, so the sidebar
 * follows all of them over one connection.
 */
export const Directory = Actor.make("Directory", {
	actions: [Statuses, Update, Remove],
	events: [SummaryChanged, SummaryRemoved],
});

// MCP SERVERS

/** A server's name prefixes its tools (`<name>__<tool>`), so it uses only characters a tool name allows. */
export const McpServerName = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,32}$/));

/** A remote MCP server as the browser sees it. The token never leaves the server. */
export const McpServerView = Schema.Struct({
	name: Schema.String,
	url: Schema.String,
	hasToken: Schema.Boolean,
	/** Connected with its tools, or the reason it could not connect. */
	status: Schema.Union([
		Schema.TaggedStruct("Connected", { tools: Schema.Array(Schema.String) }),
		Schema.TaggedStruct("Failed", { message: Schema.String }),
	]),
});
export type McpServerView = typeof McpServerView.Type;

/** The server could not be added, with a reason to show next to the form. */
export class McpServerRejected extends Schema.TaggedError<McpServerRejected>()("McpServerRejected", {
	message: Schema.String,
}) {}

/** Every connected server, with its live status. */
export const ListMcpServers = Action.make("ListMcpServers", { success: Schema.Array(McpServerView) });

/** Connects to a server and saves it only if that works. A name already in use replaces that server. */
export const AddMcpServer = Action.make("AddMcpServer", {
	payload: { name: McpServerName, url: Schema.String, token: Schema.optional(Schema.String) },
	success: McpServerView,
	error: McpServerRejected,
});

/** Forgets a server. Removing a server that is gone does nothing. */
export const RemoveMcpServer = Action.make("RemoveMcpServer", { payload: { name: Schema.String } });

/** The servers changed: one was added, replaced or removed. */
export const McpServersChanged = Event.make("McpServersChanged", { payload: { servers: Schema.Array(McpServerView) } });

/**
 * One actor, keyed `all`, that keeps the MCP servers every claptrap can use
 * in its SQLite. Its tools reach every claptrap's next model call.
 */
export const McpServers = Actor.make("McpServers", {
	actions: [ListMcpServers, AddMcpServer, RemoveMcpServer],
	events: [McpServersChanged],
});
