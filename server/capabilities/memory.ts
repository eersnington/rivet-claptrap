/**
 * Memory: the agent's own notes, kept in its entity's SQLite, so a later run
 * builds on what an earlier one learned.
 */
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import type { Sharding } from "effect/cluster";
import { Conversation, Note } from "../cluster-api.ts";
import type { Capability } from "./capability.ts";
import { CurrentCall } from "./current-call.ts";

const SaveNote = Tool.make("save_note", {
	description: "Save a short note for later runs: a fact, a preference of the user, or a result worth keeping.",
	parameters: Schema.Struct({ text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)) }),
	success: Note,
	dependencies: [CurrentCall],
});

const RecallNotes = Tool.make("recall_notes", {
	description: "Find your notes that contain every word of the query, newest first.",
	parameters: Schema.Struct({ query: Schema.String }),
	success: Schema.Array(Note),
	dependencies: [CurrentCall],
});

const ListNotes = Tool.make("list_notes", {
	description: "List your newest notes.",
	success: Schema.Array(Note),
	dependencies: [CurrentCall],
});

const toolkit = Toolkit.make(SaveNote, RecallNotes, ListNotes);

export const memory: Capability<Toolkit.Tools<typeof toolkit>, Sharding.Sharding> = {
	title: "Memory",
	prompt:
		"Your notes last across runs. Check them with recall_notes or list_notes when a task builds on earlier work, and save_note what a later run will need: facts you checked, the user's preferences, the last values you reported.",
	toolkit,
	handlers: toolkit.toLayer(
		Effect.gen(function* () {
			const clientOf = yield* Conversation.client;
			const entity = Effect.map(Effect.service(CurrentCall), ({ conversation }) => clientOf(conversation));
			return {
				save_note: ({ text }) =>
					Effect.gen(function* () {
						const { conversation, callId } = yield* CurrentCall;
						return yield* clientOf(conversation).SaveNote({ callId, text }).pipe(Effect.orDie);
					}),
				recall_notes: ({ query }) => Effect.flatMap(entity, (it) => it.RecallNotes({ query })).pipe(Effect.orDie),
				list_notes: () => Effect.flatMap(entity, (it) => it.RecallNotes({ query: "" })).pipe(Effect.orDie),
			};
		}),
	),
};
