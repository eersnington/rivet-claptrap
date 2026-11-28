/**
 * Schedule: routines the agent creates for itself. A routine is stored on the
 * entity and fired by a Cluster `DeliverAt` message; each fire starts a run
 * with the routine's task, through the inbox like any message.
 */
import { DateTime, Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import type { Sharding } from "effect/cluster";
import { Every, Routine } from "../../shared/conversation-api.ts";
import { Conversation } from "../cluster-api.ts";
import type { Capability } from "./capability.ts";
import { CurrentCall } from "./current-call.ts";

const ScheduleTool = Tool.make("schedule", {
	description:
		"Create a routine: a task you run again later on your own. Give `at` for the first run, `every` to repeat, or both. A routine with only `every` first runs one period from now.",
	parameters: Schema.Struct({
		task: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)).annotate({
			description: "The task, written to stand on its own, for example 'Check the Hacker News front page and report new AI stories.'",
		}),
		at: Schema.optional(Schema.String).annotate({
			description: "ISO 8601 date and time with offset, for example 2026-11-28T08:00:00-08:00.",
		}),
		every: Schema.optional(Every),
	}),
	success: Routine,
	failure: Schema.String,
	failureMode: "return",
	dependencies: [CurrentCall],
});

const CancelRoutine = Tool.make("cancel_routine", {
	description: "Delete a routine by its id.",
	parameters: Schema.Struct({ id: Schema.String }),
	success: Schema.Boolean,
	dependencies: [CurrentCall],
});

const ListRoutines = Tool.make("list_routines", {
	description: "List your routines with their ids and next run times.",
	success: Schema.Array(Routine),
	dependencies: [CurrentCall],
});

const toolkit = Toolkit.make(ScheduleTool, CancelRoutine, ListRoutines);

/**
 * Reads `at` as Unix ms, or fails with a sentence the model can act on. The
 * entity checks that it is not in the past, after it looks for the routine
 * this call already made, so a retry after `at` passed still gets the routine.
 */
const parseAt = (at: string | undefined) =>
	Effect.gen(function* () {
		if (at === undefined) return null;
		const parsed = DateTime.make(at);
		if (parsed._tag === "None") return yield* Effect.fail(`"${at}" is not an ISO 8601 date and time.`);
		return DateTime.toEpochMillis(parsed.value);
	});

export const schedule: Capability<Toolkit.Tools<typeof toolkit>, Sharding.Sharding> = {
	title: "Schedule",
	prompt:
		"When the user asks for something recurring or later, such as 'every morning' or 'tomorrow at 9', create a routine with schedule instead of promising to remember. Use the user's time zone for `at`. Each run of a routine is a new run that starts from its task. Do not schedule anything the user did not ask for.",
	toolkit,
	handlers: toolkit.toLayer(
		Effect.gen(function* () {
			const clientOf = yield* Conversation.client;
			const entity = Effect.map(Effect.service(CurrentCall), ({ conversation }) => clientOf(conversation));
			return {
				schedule: ({ task, at, every }) =>
					Effect.gen(function* () {
						const first = yield* parseAt(at);
						if (first === null && every === undefined) return yield* Effect.fail("Give `at`, `every`, or both.");
						const { conversation, callId } = yield* CurrentCall;
						return yield* clientOf(conversation)
							.Schedule({ callId, task, at: first, every: every ?? null })
							.pipe(Effect.catch((error) => (typeof error === "string" ? Effect.fail(error) : Effect.die(error))));
					}),
				cancel_routine: ({ id }) =>
					Effect.gen(function* () {
						const { conversation, callId } = yield* CurrentCall;
						return yield* clientOf(conversation).CancelRoutine({ id, callId }).pipe(Effect.orDie);
					}),
				list_routines: () => Effect.flatMap(entity, (it) => it.Routines()).pipe(Effect.orDie),
			};
		}),
	),
};
