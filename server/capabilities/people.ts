/**
 * People: the agent reaches you. `ask_user` shows a question card and parks
 * the run, durably, until you answer. `notify` sets the attention badge in
 * the sidebar.
 */
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import type { Sharding } from "effect/cluster";
import { Conversation } from "../cluster-api.ts";
import type { Capability } from "./capability.ts";
import { CurrentCall } from "./current-call.ts";

const AskUser = Tool.make("ask_user", {
	description:
		"Ask the user a question and wait for the answer. Only for a real decision or an action only they can take. Never to ask permission to keep working.",
	parameters: Schema.Struct({
		question: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
		choices: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(120))).check(Schema.isMaxLength(4))).annotate({
			description: "Up to 4 short answers to pick from. The user can always write their own.",
		}),
	}),
	/** The answer arrives through the call's reply after the run parks, so the handler returns nothing. */
	success: Schema.Void,
	dependencies: [CurrentCall],
});

const NotifyTool = Tool.make("notify", {
	description: "Put a short notice on your row in the user's sidebar, for something they should see soon.",
	parameters: Schema.Struct({ text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)) }),
	success: Schema.Void,
	dependencies: [CurrentCall],
});

const toolkit = Toolkit.make(AskUser, NotifyTool);

export const people: Capability<Toolkit.Tools<typeof toolkit>, Sharding.Sharding> = {
	title: "People",
	prompt:
		"Keep working until the task is done; do not stop to check in. Use ask_user only when you need a decision or an action from the user, with 2 to 4 short choices when they fit. Use notify when a run finds something the user should see soon, such as a change a routine was watching for.",
	toolkit,
	handlers: toolkit.toLayer(
		Effect.gen(function* () {
			const clientOf = yield* Conversation.client;
			return {
				ask_user: ({ question, choices }) =>
					Effect.gen(function* () {
						const call = yield* CurrentCall;
						yield* clientOf(call.conversation)
							.OpenAsk({ run: call.run, callId: call.callId, question, choices: choices ?? [] })
							.pipe(Effect.orDie);
						yield* call.park;
					}),
				notify: ({ text }) =>
					Effect.gen(function* () {
						const call = yield* CurrentCall;
						yield* clientOf(call.conversation).Notify({ callId: call.callId, text }).pipe(Effect.orDie);
					}),
			};
		}),
	),
};
