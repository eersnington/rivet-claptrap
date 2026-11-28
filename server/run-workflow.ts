/**
 * The `AgentRun` workflow: one durable run. It loops: claim the steers that
 * wait, call the model, make the tool calls the reply asks for, until the
 * model answers with no tool calls.
 *
 * Each model call and each tool call is an activity, so a restart replays the
 * finished ones from the workflow's SQLite and runs only the unfinished one
 * again. The run keeps no prompt of its own: each model call reads it from
 * the transcript, which the entity saves before anything is shown.
 */
import { Cause, Config, Duration, Effect, Option, Predicate, Ref, Schema, Stream } from "effect";
import { Activity, DurableClock, DurableDeferred } from "effect/workflow";
import { Chat } from "../shared/conversation-api.ts";
import { stepOf } from "../shared/steps.ts";
import type { EndReason, Entry } from "../shared/transcript.ts";
import { resultView } from "./agent/assistant-message.ts";
import { CurrentCall } from "./capabilities/current-call.ts";
import { McpTools } from "./capabilities/mcp.ts";
import { AgentTools } from "./capabilities/registry.ts";
import { AgentRun, callReply, Conversation, UserToolCall } from "./cluster-api.ts";

/** A run ends after this many model calls, so a confused model cannot loop forever. */
const MAX_STEPS = 30;

/** A run fails after this many model calls in a row time out. */
const MAX_TIMEOUTS_IN_A_ROW = 3;

/** A model call runs at most this many times, counting attempts that a crash cut off. */
const MODEL_ATTEMPTS = 3;

/** How long the run waits after a timeout before it calls the model again. */
const RETRY_BACK_OFF = Duration.seconds(2);

/** How long one model call may take, including its streamed reply and the provider's tools. */
export const agentModelTimeout = Config.Duration("AGENT_MODEL_TIMEOUT").pipe(Config.withDefault(Duration.seconds(120)));

/** A model call that failed. The activity retries it, then the run fails. */
class ModelCallFailed extends Schema.TaggedError<ModelCallFailed>()("ModelCallFailed", { message: Schema.String }) {}

/** What one model call left the run with. */
const StepReply = Schema.Union([
	Schema.TaggedStruct("Replied", { calls: Schema.Array(UserToolCall), paused: Schema.Boolean }),
	Schema.TaggedStruct("Stopped", {}),
	Schema.TaggedStruct("TimedOut", {}),
]);

/** A tool call that finished, or one that parked to wait on someone. */
const ToolOutcome = Schema.Struct({ parked: Schema.Boolean });

const failureMessageOf = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause);
	if (error instanceof ModelCallFailed) return `The model call failed: ${error.message}`;
	return error instanceof Error ? error.message : "The run failed.";
};

/** The last result of a tool call, or its failure, as the output the model gets back. */
const toolOutcome = <E, R>(
	handled: Effect.Effect<Stream.Stream<{ readonly encodedResult: unknown; readonly isFailure: boolean }, E, R>, E, R>,
): Effect.Effect<{ output: Schema.Json; isFailure: boolean }, never, R> =>
	handled.pipe(
		Effect.flatMap(Stream.runLast),
		Effect.map(
			Option.match({
				onNone: () => ({ output: "the tool returned nothing" as Schema.Json, isFailure: true }),
				onSome: (result) => ({ output: (result.encodedResult ?? null) as Schema.Json, isFailure: result.isFailure }),
			}),
		),
		Effect.catch((error) => Effect.succeed({ output: failureText(error) as Schema.Json, isFailure: true })),
	);

const failureText = (error: unknown) => {
	if (Predicate.hasProperty(error, "message")) return String(error.message);
	if (Predicate.hasProperty(error, "type")) return String(error.type);
	return String(error);
};

/**
 * Model calls that started in this process. A call with earlier attempts that
 * is not here was cut off by a restart.
 */
const startedHere = new Set<string>();

/** Layer that runs `AgentRun` executions. Needs the tool handlers, `McpTools`, a Rivet `Client` and `Sharding`. */
export const agentRunLayer = AgentRun.toLayer(
	Effect.fnUntraced(function* ({ conversation, run }, executionId) {
		const entity = (yield* Conversation.client)(conversation);
		const chat = (yield* Chat.client).getOrCreate(conversation);
		const toolkit = yield* AgentTools;
		const mcpTools = yield* McpTools;
		const timeout = yield* agentModelTimeout.pipe(Effect.orDie);

		const append = (key: string, entry: Entry, message: Schema.Json | null = null) =>
			entity.Append({ run, key, entry, message }).pipe(Effect.orDie);

		const end = (reason: EndReason, message = "") =>
			Activity.make({ name: "ended", execute: append("ended", { _tag: "Ended", reason, message }) });

		const notice = (name: string, text: string) =>
			Activity.make({ name, execute: append(name, { _tag: "Notice", text }) });

		/** Saves a tool result with the message the model reads for it. */
		const recordResult = (call: UserToolCall, output: Schema.Json, isFailure: boolean) =>
			append(
				`result:${call.id}`,
				{ _tag: "ToolResult", callId: call.id, name: call.name, output: resultView(call.name, output), isFailure },
				{
					role: "tool",
					content: [{ type: "tool-result", id: call.id, name: call.name, isFailure, result: output, providerExecuted: false }],
				},
			);

		/** The steers that wait join the transcript before the model call. */
		const claimSteers = (step: number) =>
			Activity.make({ name: `steers-${step}`, execute: entity.ClaimSteers({ run, step }).pipe(Effect.orDie) });

		/**
		 * One model call, which the `Chat` actor streams to the browsers. A stop
		 * saved before it ends the run. A step saves one reply, under
		 * `assistant:<step>`: a call cut off after it saved its reply returns that
		 * reply and does not call the model again.
		 */
		const callModel = (step: number) =>
			Activity.make({
				name: `model-${step}`,
				success: StepReply,
				error: ModelCallFailed,
				execute: Effect.gen(function* () {
					const status = yield* entity.CallStatus({ run, step }).pipe(Effect.orDie);
					if (status.stopRequested) return { _tag: "Stopped" } as const;
					if (status.recorded !== null) return { _tag: "Replied", ...status.recorded } as const;
					// A call that a crash cut off counts as a failed attempt, so a call that keeps killing the process ends.
					if (status.attempts >= MODEL_ATTEMPTS) {
						return yield* new ModelCallFailed({ message: `it was cut off ${status.attempts} times` });
					}

					// Attempts are counted from the saved `Thinking` entries, so the count holds across restarts.
					const attempt = status.attempts + 1;
					const callKey = `${executionId}:${step}`;
					const resumed = status.attempts > 0 && !startedHere.has(callKey);
					startedHere.add(callKey);
					yield* append(`thinking:${step}:${attempt}`, { _tag: "Thinking", step, attempt, resumed });

					const messages = yield* entity.Context({ run }).pipe(Effect.orDie);
					const reply = yield* chat
						.StreamModel({ run, step, model: status.model, effort: status.effort, messages, timeoutMs: Duration.toMillis(timeout) })
						.pipe(
							Effect.tapError((error) =>
								attempt < MODEL_ATTEMPTS
									? append(`retry:${step}:${attempt}`, { _tag: "Notice", text: `Attempt ${attempt} failed: ${error.message}. Trying again.` })
									: Effect.void,
							),
							Effect.mapError((error) => new ModelCallFailed({ message: error.message })),
						);
					if (reply.stopped) return { _tag: "Stopped" } as const;
					if (reply.timedOut) return { _tag: "TimedOut" } as const;
					if (reply.message === null) return { _tag: "Replied", calls: [], paused: reply.paused } as const;
					const recorded = yield* entity.RecordReply({ run, step, message: reply.message, paused: reply.paused }).pipe(Effect.orDie);
					return { _tag: "Replied", ...recorded } as const;
				}),
			}).pipe(Activity.retry({ times: MODEL_ATTEMPTS - 1 }));

		/** Runs one tool call. A tool failure goes back to the model as a result. A stop skips the call. */
		const runTool = (call: UserToolCall) =>
			Activity.make({
				name: `tool-${call.id}`,
				success: ToolOutcome,
				execute: Effect.gen(function* () {
					const { stopRequested } = yield* entity.CallStatus({ run, step: 0 }).pipe(Effect.orDie);
					if (stopRequested) {
						yield* recordResult(call, "The user stopped the run.", true);
						return { parked: false };
					}
					yield* entity.SetStep({ run, step: stepOf(call.name, JSON.stringify(call.params)) }).pipe(Effect.orDie);

					const parked = yield* Ref.make(false);
					const mcp = yield* mcpTools.current;
					const outcome = yield* (
						call.name in mcp.tools
							? toolOutcome(mcp.handle(call.name, call.params, call.id))
							: toolOutcome(toolkit.handle(call.name as keyof typeof toolkit.tools, call.params, call.id))
					).pipe(Effect.provideService(CurrentCall, { conversation, run, callId: call.id, park: Ref.set(parked, true) }));
					if (yield* Ref.get(parked)) return { parked: true };
					yield* recordResult(call, outcome.output, outcome.isFailure);
					return { parked: false };
				}),
			});

		/** A parked call waits, durably, for its reply: your answer, or a stop. */
		const awaitReply = (call: UserToolCall) =>
			Effect.gen(function* () {
				const value = yield* DurableDeferred.await(callReply(call.id));
				yield* Activity.make({ name: `reply-${call.id}`, execute: recordResult(call, value, false) });
			});

		const loop = Effect.gen(function* () {
			// Everything below is rebuilt from activity results on replay.
			let timeoutsInARow = 0;
			for (let step = 1; step <= MAX_STEPS; step++) {
				if (timeoutsInARow > 0) yield* DurableClock.sleep({ name: `back-off-${step}`, duration: RETRY_BACK_OFF });

				// A steer joins at the step boundary: after the last tool results, before the next model call.
				yield* claimSteers(step);
				const reply = yield* callModel(step);
				switch (reply._tag) {
					case "Stopped":
						return yield* end("stopped");
					case "TimedOut":
						timeoutsInARow += 1;
						yield* notice(`timeout:${step}`, `The model took longer than ${Math.round(Duration.toSeconds(timeout))} s. Asking again.`);
						if (timeoutsInARow >= MAX_TIMEOUTS_IN_A_ROW) {
							return yield* end("failed", `The model timed out ${timeoutsInARow} times in a row.`);
						}
						continue;
					case "Replied":
						timeoutsInARow = 0;
						// A paused reply is a long turn the provider split; the next call continues it.
						if (reply.calls.length === 0 && !reply.paused) return yield* end("done");
						for (const call of reply.calls) {
							const outcome = yield* runTool(call);
							if (outcome.parked) yield* awaitReply(call);
						}
				}
			}
			return yield* end("failed", `Stopped after ${MAX_STEPS} model calls.`);
		});

		// A failure ends the run. An interrupt is not a failure: the workflow
		// suspends that way, and it resumes later.
		return yield* loop.pipe(
			Effect.catchCause((cause) =>
				Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause as Cause.Cause<never>) : end("failed", failureMessageOf(cause)),
			),
		);
	}),
);
