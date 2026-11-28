/**
 * Sends a conversation's changes to the browsers: new entries and the full
 * agent to its chat page through the `Chat` actor, and the agent's summary to
 * the sidebar through the `Directory` actor, or a deleted agent's removal from
 * it. A send that fails is not retried, because a page reads the chat again
 * when it reconnects.
 */
import { Context, Effect, Layer } from "effect";
import { type AgentState, Chat, Directory } from "../../shared/conversation-api.ts";
import type { TranscriptItem } from "../../shared/transcript.ts";

export class AgentPublisher extends Context.Service<
	AgentPublisher,
	{
		readonly item: (key: string, item: TranscriptItem) => Effect.Effect<void>;
		/** `excerpt` is the last line of the latest answer, or `undefined` before the first. */
		readonly agent: (key: string, agent: AgentState, updatedAt: number, excerpt: string | undefined) => Effect.Effect<void>;
		readonly removed: (key: string) => Effect.Effect<void>;
	}
>()("claptraps/AgentPublisher") {}

/** Publishes through the Rivet client. Needs a `@rivetkit/effect` `Client`. */
export const agentPublisherLayer = Layer.effect(
	AgentPublisher,
	Effect.gen(function* () {
		const chats = yield* Chat.client;
		const directory = (yield* Directory.client).getOrCreate("all");
		return AgentPublisher.of({
			item: (key, item) => chats.getOrCreate(key).Publish({ item }).pipe(Effect.ignore),
			agent: (key, agent, updatedAt, excerpt) =>
				Effect.all(
					[
						chats.getOrCreate(key).PublishAgent({ agent }).pipe(Effect.ignore),
						directory
							.Update({
								summary: {
									key,
									status: agent.status,
									title: agent.title,
									mascot: agent.mascot,
									attention: agent.attention,
									...(excerpt === undefined ? {} : { excerpt }),
									at: updatedAt,
								},
							})
							.pipe(Effect.ignore),
					],
					{ concurrency: "unbounded", discard: true },
				),
			removed: (key) => directory.Remove({ key }).pipe(Effect.ignore),
		});
	}),
);
