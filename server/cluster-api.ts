/**
 * The Effect Cluster side of the app: the `Conversation` entity, one for each
 * chat and its agent, and the `AgentRun` workflow, one execution for each
 * run. Both run on Rivet Actors through `@rivet-dev/effect-cluster`, each
 * with its own SQLite.
 *
 * Every RPC may run twice: a workflow activity that a crash cuts off runs
 * again, and Cluster replays a persisted request that has no saved reply. So
 * each handler is idempotent by its own key, written beside its data: the
 * tool call id, `run` and entry key, or the browser's `sendId`. See
 * "Idempotency" in the README.
 */
import { DateTime, PrimaryKey, Schema } from "effect";
import { ClusterSchema, DeliverAt, Entity } from "effect/cluster";
import { Rpc } from "effect/rpc";
import { DurableDeferred, Workflow } from "effect/workflow";
import {
	AgentState,
	ChatDeleted,
	Effort,
	Every,
	ModelId,
	Routine,
	SendMode,
	SendOutcome,
} from "../shared/conversation-api.ts";
import { Mascot } from "../shared/mascot.ts";
import { Step } from "../shared/steps.ts";
import { Attachment, Entry, Prompt, runKeyOf, TranscriptItem } from "../shared/transcript.ts";

// BROWSER, THROUGH THE CHAT ACTOR

/**
 * Admits a message. The primary key is the browser's `sendId`, so a send
 * delivered twice lands once and gets the same reply. A deleted chat refuses it.
 */
const Send = Rpc.make("Send", {
	payload: {
		sendId: Schema.String,
		prompt: Prompt,
		mode: SendMode,
		timeZone: Schema.String,
		attachments: Schema.optionalKey(Schema.Array(Attachment)),
	},
	primaryKey: ({ sendId }) => sendId,
	success: SendOutcome,
	error: ChatDeleted,
}).annotate(ClusterSchema.Persisted, true);

/** Answers a question. The first answer to a call wins. Persisted, so an answer a crash cut off still wakes its run. */
const Answer = Rpc.make("Answer", {
	payload: { callId: Schema.String, text: Schema.String },
	primaryKey: ({ callId }) => callId,
}).annotate(ClusterSchema.Persisted, true);

const Unqueue = Rpc.make("Unqueue", { payload: { sendId: Schema.String } });

/** Saves a stop request. The workflow reads it before each model call. */
const Stop = Rpc.make("Stop", {
	payload: { run: Schema.Number },
	primaryKey: ({ run }) => String(run),
}).annotate(ClusterSchema.Persisted, true);

const Seen = Rpc.make("Seen", {});

const SetModel = Rpc.make("SetModel", { payload: { model: ModelId } });

const SetEffort = Rpc.make("SetEffort", { payload: { effort: Effort } });

const SetRoutineEnabled = Rpc.make("SetRoutineEnabled", { payload: { id: Schema.String, enabled: Schema.Boolean } });

/**
 * Deletes a routine and says whether it existed. The browser and the
 * `cancel_routine` tool both use it; the tool passes its call id, so a retry
 * returns the first answer.
 */
const CancelRoutine = Rpc.make("CancelRoutine", {
	payload: { id: Schema.String, callId: Schema.NullOr(Schema.String) },
	success: Schema.Boolean,
});

const SetMascot = Rpc.make("SetMascot", { payload: { mascot: Mascot } });

/** Names the agent automatically. It counts only while the agent has no title, yours or an earlier automatic one. */
const SetTitle = Rpc.make("SetTitle", { payload: { title: Schema.String } });

/** Gives the agent your title, already trimmed and checked. It replaces any title. */
const Rename = Rpc.make("Rename", { payload: { title: Schema.String }, error: ChatDeleted });

/**
 * Deletes the chat and returns the run it stopped, so the `Chat` actor can
 * end that run's model call at once. Persisted, so a delete that a crash cut
 * off still stops the run and cancels the routines.
 */
const Delete = Rpc.make("Delete", {
	payload: {},
	primaryKey: () => "delete",
	success: Schema.NullOr(Schema.Number),
}).annotate(ClusterSchema.Persisted, true);

const GetChat = Rpc.make("GetChat", {
	success: Schema.Struct({ items: Schema.Array(TranscriptItem), agent: AgentState }),
});

// THE RUN WORKFLOW

/**
 * Moves the steers that wait into the transcript, before a model call. Each
 * steer moves in one transaction under its `sendId`, so a retry claims none twice.
 */
const ClaimSteers = Rpc.make("ClaimSteers", { payload: { run: Schema.Number, step: Schema.Number } });

/** A tool call that a model reply asks the run to make. */
export const UserToolCall = Schema.Struct({ id: Schema.String, name: Schema.String, params: Schema.Json });
export type UserToolCall = typeof UserToolCall.Type;

/** A model reply as the transcript saved it: the tool calls the run must make, and whether the provider paused. */
const RecordedReply = Schema.Struct({ calls: Schema.Array(UserToolCall), paused: Schema.Boolean });

/**
 * What a model call needs before it starts: a stop request, its earlier
 * attempts, the agent's model and effort, and the reply already saved for this step,
 * which a call cut off after it saved its reply returns instead of calling again.
 */
const CallStatus = Rpc.make("CallStatus", {
	payload: { run: Schema.Number, step: Schema.Number },
	success: Schema.Struct({
		stopRequested: Schema.Boolean,
		attempts: Schema.Number,
		model: ModelId,
		effort: Effort,
		recorded: Schema.NullOr(RecordedReply),
	}),
});

/** The model's view of the conversation: the system prompt, earlier runs in short, and this run in full. */
const Context = Rpc.make("Context", {
	payload: { run: Schema.Number },
	success: Schema.Array(Schema.Json),
});

/**
 * Saves a model reply under `run` and `assistant:<step>`, and returns it as
 * saved. A step keeps its first reply, so a retry gets the first reply's calls.
 */
const RecordReply = Rpc.make("RecordReply", {
	payload: { run: Schema.Number, step: Schema.Number, message: Schema.Json, paused: Schema.Boolean },
	success: RecordedReply,
});

/**
 * Saves one entry under `key`, with the message the model reads for it. A key
 * is saved once. An `Ended` entry ends the run, and the next message in the
 * inbox starts the next one.
 */
const Append = Rpc.make("Append", {
	payload: { run: Schema.Number, key: Schema.String, entry: Entry, message: Schema.NullOr(Schema.Json) },
});

/** What the active run does inside a model call, for the sidebar. The `Chat` actor sends it. */
const SetStep = Rpc.make("SetStep", { payload: { run: Schema.Number, step: Step } });

// CAPABILITIES

export const Note = Schema.Struct({ id: Schema.Number, text: Schema.String, at: Schema.Number });
export type Note = typeof Note.Type;

/** Saves a note once for each tool call: a retry returns the first note. */
const SaveNote = Rpc.make("SaveNote", { payload: { callId: Schema.String, text: Schema.String }, success: Note });

/** Notes whose text has every word of `query`, newest first. An empty query lists the newest notes. */
const RecallNotes = Rpc.make("RecallNotes", { payload: { query: Schema.String }, success: Schema.Array(Note) });

/**
 * Creates the routine of a tool call and arms its first run. The routine's id
 * is the call id, so a retry returns the first routine and arms nothing new.
 * Fails with a sentence for the model when `at` is in the past.
 */
const Schedule = Rpc.make("Schedule", {
	payload: { callId: Schema.String, task: Schema.String, at: Schema.NullOr(Schema.Number), every: Schema.NullOr(Every) },
	success: Routine,
	error: Schema.String,
});

const Routines = Rpc.make("Routines", { success: Schema.Array(Routine) });

/** Shows a question card. The run waits until `Answer` or a stop completes the call. */
const OpenAsk = Rpc.make("OpenAsk", {
	payload: { run: Schema.Number, callId: Schema.String, question: Schema.String, choices: Schema.Array(Schema.String) },
});

/** Sets the attention badge, once for each tool call, so a retry does not bring back a notice you saw. */
const Notify = Rpc.make("Notify", { payload: { callId: Schema.String, text: Schema.String } });

/**
 * A routine's alarm: Cluster delivers it at `at`, across restarts and with no
 * browser open. A fire whose `wakeId` is no longer the routine's does nothing,
 * so turning a routine off or deleting it needs no cancel.
 */
export class FirePayload extends Schema.Class<FirePayload>("FirePayload")({
	routineId: Schema.String,
	wakeId: Schema.String,
	at: Schema.Number,
}) {
	[PrimaryKey.symbol]() {
		return this.wakeId;
	}
	[DeliverAt.symbol]() {
		return DateTime.makeUnsafe(this.at);
	}
}

const Fire = Rpc.make("Fire", { payload: FirePayload }).annotate(ClusterSchema.Persisted, true);

export const Conversation = Entity.make("Conversation", [
	Send,
	Answer,
	Unqueue,
	Stop,
	Seen,
	SetModel,
	SetEffort,
	SetRoutineEnabled,
	CancelRoutine,
	SetMascot,
	SetTitle,
	Rename,
	Delete,
	GetChat,
	ClaimSteers,
	CallStatus,
	Context,
	RecordReply,
	Append,
	SetStep,
	SaveNote,
	RecallNotes,
	Schedule,
	Routines,
	OpenAsk,
	Notify,
	Fire,
]);

/** One durable run: model calls and tool calls until the model answers with no tool calls. */
export const AgentRun = Workflow.make("AgentRun", {
	payload: { conversation: Schema.String, run: Schema.Number },
	idempotencyKey: ({ conversation, run }) => runKeyOf(conversation, run),
});

/**
 * The reply to a tool call that waits on someone, such as `ask_user`. The run
 * parks on it; the entity completes it with the answer, or with a stop.
 */
export const callReply = (callId: string) => DurableDeferred.make(`reply:${callId}`, { success: Schema.Json });
