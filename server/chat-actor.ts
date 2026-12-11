/**
 * The `Chat` actor: the live channel of one conversation and its agent. The
 * browser calls only this actor. It forwards sends, answers, stops and reads
 * to the `Conversation` entity, relays the entity's changes to the browsers,
 * and runs each model call of the run's workflow, so thinking, tokens and the
 * provider's tool steps reach the browsers as they arrive and a stop ends the
 * call at once. What it holds in memory, the call in progress and the stop
 * signals, is lost on a restart, and the workflow runs the cut-off call again.
 *
 * Its SQLite holds the chat's uploads, the images attached to its messages.
 */
import { Actor, db } from "@rivetkit/effect";
import { Clock, Deferred, Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { LanguageModel, Prompt, type Response, type Toolkit } from "effect/ai";
import {
	AgentChanged,
	Appended,
	Chat,
	InvalidTitle,
	MAX_TITLE_LENGTH,
	ModelCallError,
	type ModelReply,
	Reasoning,
	Token,
	ToolStreamed,
} from "../shared/conversation-api.ts";
import { stepOf } from "../shared/steps.ts";
import type { LiveTool, Streaming } from "../shared/transcript.ts";
import { resultView } from "./agent/assistant-message.ts";
import { makeDeltaCoalescer } from "./agent/delta-coalescer.ts";
import { McpTools } from "./capabilities/mcp.ts";
import { AgentTools } from "./capabilities/registry.ts";
import { Conversation } from "./cluster-api.ts";
import { Models } from "./model-provider.ts";
import { agentModelTimeout } from "./run-workflow.ts";
import { TitleWriter } from "./title-writer.ts";
import { chatKeyOfUpload, inlineUploads, makeUploadStore, type StoredUpload, UPLOAD_SCHEMA } from "./uploads.ts";

/** An action may run this much longer than a model call, so the call's own timeout always fires first. */
const ACTION_TIMEOUT_MARGIN = Duration.seconds(30);

/**
 * The agent's tools as the model sees them, MCP tools included. The run makes
 * the tool calls in its own activities, so a model call never resolves one here.
 */
const toolDefinitions = (mcpTools: Toolkit.WithHandler<{}>): Toolkit.WithHandler<Toolkit.Tools<typeof AgentTools>> => ({
	// MCP tools are known only at runtime, so the type names the built-in tools alone.
	tools: { ...AgentTools.tools, ...mcpTools.tools } as Toolkit.Tools<typeof AgentTools>,
	handle: () => Effect.die("tool calls run in the AgentRun workflow"),
});

/** Your title for an agent, trimmed, or the reason it is not one. */
const checkTitle = (title: string): Effect.Effect<string, InvalidTitle> => {
	const trimmed = title.trim();
	if (trimmed === "") return Effect.fail(new InvalidTitle({ message: "A title needs at least one character." }));
	if (trimmed.length > MAX_TITLE_LENGTH) {
		return Effect.fail(new InvalidTitle({ message: `A title has at most ${MAX_TITLE_LENGTH} characters.` }));
	}
	return Effect.succeed(trimmed);
};

/** Layer that runs `Chat` actors. Needs `Models`, `McpTools`, `TitleWriter`, `Sharding` and a `@rivetkit/effect` `Client`. */
export const chatActorLayer = Layer.unwrap(
	Effect.gen(function* () {
		const modelTimeout = yield* agentModelTimeout;
		return Chat.toLayer(
			Effect.gen(function* () {
				const { key } = yield* Actor.CurrentAddress;
				const chatKey = key.join(",");
				const events = yield* Chat.events;
				const entity = (yield* Conversation.client)(chatKey);
				const titles = yield* TitleWriter;
				const models = yield* Models;
				const mcpTools = yield* McpTools;
				const uploads = makeUploadStore(yield* Chat.sql);
				const chats = yield* Chat.client;

				/** An upload by id: from this chat's SQLite, or from the chat that holds it. */
				const readUpload = (id: string) => {
					const owner = chatKeyOfUpload(id);
					if (owner === undefined) return Effect.succeed(null);
					const read: Effect.Effect<StoredUpload | null, unknown> = owner === chatKey ? uploads.read(id) : chats.getOrCreate(owner).ReadUpload({ id });
					return read.pipe(
						Effect.catch((error) =>
							Effect.logWarning("could not read upload").pipe(
								Effect.annotateLogs({ upload: id, error: String(error) }),
								Effect.as(null),
							),
						),
					);
				};

				/** The model call in progress of each run, so a reload sees it. */
				const live = new Map<number, Streaming>();
				/** One stop signal for each run that this wake has seen. */
				const stops = new Map<number, Deferred.Deferred<void>>();
				const stopOf = (run: number) => {
					const existing = stops.get(run);
					if (existing !== undefined) return existing;
					const signal = Deferred.makeUnsafe<void>();
					stops.set(run, signal);
					return signal;
				};

				return Chat.of({
					Send: ({ payload }) =>
						entity.Send(payload).pipe(
							Effect.catch((error) => (error._tag === "ChatDeleted" ? Effect.fail(error) : Effect.die(error))),
							// The first message also names the agent, beside its first run and never in its way.
							Effect.tap((outcome) =>
								outcome._tag === "Started" && outcome.run === 1
									? titles.write(payload.prompt).pipe(
											Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (title) => entity.SetTitle({ title }) })),
											Effect.ignore,
											Effect.forkDetach,
										)
									: Effect.void,
							),
						),

					Answer: ({ payload }) => entity.Answer(payload).pipe(Effect.orDie),

					Unqueue: ({ payload }) => entity.Unqueue(payload).pipe(Effect.orDie),

					Stop: ({ payload: { run } }) =>
						entity.Stop({ run }).pipe(Effect.orDie, Effect.andThen(Deferred.succeed(stopOf(run), undefined)), Effect.asVoid),

					Seen: () => entity.Seen().pipe(Effect.orDie),

					SetModel: ({ payload }) => entity.SetModel(payload).pipe(Effect.orDie),

					SetEffort: ({ payload }) => entity.SetEffort(payload).pipe(Effect.orDie),

					SetRoutineEnabled: ({ payload }) => entity.SetRoutineEnabled(payload).pipe(Effect.orDie),

					DeleteRoutine: ({ payload: { id } }) => entity.CancelRoutine({ id, callId: null }).pipe(Effect.orDie, Effect.asVoid),

					SetMascot: ({ payload }) => entity.SetMascot(payload).pipe(Effect.orDie),

					Rename: ({ payload }) =>
						checkTitle(payload.title).pipe(
							Effect.flatMap((title) =>
								entity
									.Rename({ title })
									.pipe(Effect.catch((error) => (error._tag === "ChatDeleted" ? Effect.fail(error) : Effect.die(error)))),
							),
						),

					// The entity saves the stop; the signal ends this run's model call at once, as `Stop` does.
					Delete: () =>
						entity.Delete({}).pipe(
							Effect.orDie,
							Effect.flatMap((run) => (run === null ? Effect.void : Deferred.succeed(stopOf(run), undefined))),
							Effect.asVoid,
						),

					GetChat: () =>
						entity.GetChat().pipe(
							Effect.map(({ items, agent }) => {
								const streaming = agent.run === null ? undefined : live.get(agent.run);
								return { items, agent, streaming: agent.run === null || streaming === undefined ? null : { run: agent.run, ...streaming } };
							}),
							Effect.orDie,
						),

					StreamModel: ({ payload: { run, step, model, effort, messages, timeoutMs } }) =>
						Effect.gen(function* () {
							const stop = stopOf(run);
							const parts: Array<Response.AnyPart> = [];
							let text = "";
							let reasoning = "";
							// A reply can carry several thinking blocks. A blank line separates them.
							let reasoningBlockStarted = false;
							let tools: Array<LiveTool> = [];
							let paused = false;
							const remember = () => live.set(run, { step, text, reasoning, tools });
							remember();

							const coalescer = yield* makeDeltaCoalescer((chunk) =>
								chunk.kind === "text"
									? events.broadcast(Token, { run, step, offset: chunk.offset, delta: chunk.delta })
									: events.broadcast(Reasoning, { run, step, offset: chunk.offset, delta: chunk.delta }),
							);

							/** A provider tool started or returned: show it, and tell the sidebar what the run does. */
							const toolChanged = (tool: LiveTool) =>
								Effect.gen(function* () {
									yield* coalescer.flush;
									tools = [...tools.filter((known) => known.id !== tool.id), tool];
									remember();
									yield* events.broadcast(ToolStreamed, { run, step, tool });
									if (tool.output === null) yield* entity.SetStep({ run, step: stepOf(tool.name, tool.input) }).pipe(Effect.ignore);
								});

							// Saved messages name each image by its upload id; the bytes join only here.
							const prompt = yield* inlineUploads(messages as unknown as ReadonlyArray<Prompt.MessageEncoded>, readUpload);
							// Servers added in Settings reach the next model call.
							const toolkit = toolDefinitions(yield* mcpTools.current);
							const finished = yield* LanguageModel.streamText({
								prompt,
								toolkit,
								disableToolCallResolution: true,
							}).pipe(
								Stream.interruptWhen(Deferred.await(stop)),
								Stream.runForEach((part) => {
									parts.push(part as Response.AnyPart);
									switch (part.type) {
										case "reasoning-start":
											reasoningBlockStarted = true;
											return Effect.void;
										case "reasoning-delta": {
											if (part.delta === "") return Effect.void;
											const delta = reasoningBlockStarted && reasoning !== "" ? `\n\n${part.delta}` : part.delta;
											reasoningBlockStarted = false;
											const offset = reasoning.length;
											reasoning += delta;
											remember();
											return coalescer.push("reasoning", offset, delta);
										}
										case "text-delta": {
											if (part.delta === "") return Effect.void;
											const offset = text.length;
											text += part.delta;
											remember();
											return coalescer.push("text", offset, part.delta);
										}
										case "tool-call":
											if (part.providerExecuted !== true) return Effect.void;
											// The text so far was a note on the way, not the answer.
											text = "";
											return toolChanged({ id: part.id, name: part.name, input: JSON.stringify(part.params), output: null, isFailure: false });
										case "tool-result": {
											if (part.providerExecuted !== true) return Effect.void;
											const known = tools.find((tool) => tool.id === part.id);
											return toolChanged({
												id: part.id,
												name: part.name,
												input: known?.input ?? "{}",
												output: resultView(part.name, part.encodedResult),
												isFailure: part.isFailure,
											});
										}
										case "finish":
											paused = part.reason === "pause";
											return coalescer.flush;
										default:
											return Effect.void;
									}
								}),
								models.use(model, effort),
								Effect.timeoutOption(Duration.millis(timeoutMs)),
								Effect.ensuring(coalescer.close),
							);

							const stopped = yield* Deferred.isDone(stop);
							const timedOut = finished._tag === "None" && !stopped;
							const [message] = stopped || timedOut ? [] : Prompt.fromResponseParts(parts).content;
							return {
								message: message === undefined ? null : ((yield* Schema.encodeEffect(Prompt.Message)(message)) as unknown as Schema.Json),
								paused,
								stopped,
								timedOut,
							} satisfies ModelReply;
						}).pipe(
							Effect.catchTag("AiError", (error) => Effect.fail(new ModelCallError({ message: error.message }))),
							Effect.ensuring(Effect.sync(() => live.delete(run))),
							Effect.catchTag("SchemaError", Effect.die),
						),

					Publish: ({ payload }) => events.broadcast(Appended, payload),

					PublishAgent: ({ payload }) => events.broadcast(AgentChanged, payload),

					SaveUpload: ({ payload }) =>
						Clock.currentTimeMillis.pipe(
							Effect.flatMap((now) => uploads.save(payload, now)),
							Effect.orDie,
						),

					ReadUpload: ({ payload: { id } }) => uploads.read(id).pipe(Effect.orDie),

					DeleteUploads: ({ payload: { ids } }) => uploads.delete(ids).pipe(Effect.orDie),
				});
			}),
			{
				actionTimeout: Duration.sum(modelTimeout, ACTION_TIMEOUT_MARGIN),
				db: db({
					onMigrate: async (client) => {
						for (const statement of UPLOAD_SCHEMA) await client.execute(statement);
					},
				}),
			},
		);
	}).pipe(Effect.orDie),
);
