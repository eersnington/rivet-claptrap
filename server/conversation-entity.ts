/**
 * The `Conversation` entity: one for each chat, and every chat is an agent.
 * It owns the transcript, the inbox, the routines, the notes and the open
 * question, each in its own table of the entity's SQLite.
 *
 * Every run starts in `drainInbox`, and nowhere else: a send, the end of a
 * run and a routine that fires each put a message in the inbox and drain it,
 * so the oldest message always runs first and no path reruns an old task.
 *
 * Any handler can run twice, so each one is idempotent: a write is keyed and
 * a repeat returns the first write, and the effects after a write (a publish,
 * an alarm, a run start, a wake) are safe to repeat, so a handler that runs
 * again also finishes what a crash cut off.
 *
 * A deleted chat keeps its tables but starts no run: its inbox and routines
 * are gone, `Send` refuses it, `GetChat` reads it as a chat with no runs, and
 * each publish takes it out of the `Directory` instead of updating it.
 */
import { ActorSqlClient } from "@rivet-dev/effect-cluster";
import { Clock, Effect, Schema } from "effect";
import { Entity } from "effect/cluster";
import { DurableDeferred } from "effect/workflow";
import { ChatDeleted, Routine, SendOutcome } from "../shared/conversation-api.ts";
import { stepOf, THINKING } from "../shared/steps.ts";
import type { Attachment, Entry } from "../shared/transcript.ts";
import { readReply, userCallsOf } from "./agent/assistant-message.ts";
import { ASK_SCHEMA, makeAskStore, type Reply } from "./agent/ask-store.ts";
import { CALL_SCHEMA, makeCallStore } from "./agent/call-store.ts";
import { excerptOf } from "./agent/excerpt.ts";
import { modelMessagesOf, runStartMessage, steerMessage, systemPromptOf } from "./agent/context.ts";
import { INBOX_SCHEMA, makeInboxStore, migrateInbox } from "./agent/inbox-store.ts";
import { makeNoteStore, NOTE_SCHEMA } from "./agent/note-store.ts";
import { makeProfileStore, migrateProfile, PROFILE_SCHEMA } from "./agent/profile-store.ts";
import { AgentPublisher } from "./agent/publisher.ts";
import { type Alarm, makeRoutineStore, ROUTINE_SCHEMA } from "./agent/routine-store.ts";
import { statusOf } from "./agent/status.ts";
import { makeTranscriptStore, TRANSCRIPT_SCHEMA } from "./agent/transcript-store.ts";
import { AgentRun, callReply, Conversation, FirePayload, Note } from "./cluster-api.ts";
import { modelProviderChoice } from "./model-provider.ts";
import { deleteUploads } from "./uploads.ts";

const SCHEMA = [
	...TRANSCRIPT_SCHEMA,
	...INBOX_SCHEMA,
	...PROFILE_SCHEMA,
	...ROUTINE_SCHEMA,
	...NOTE_SCHEMA,
	...ASK_SCHEMA,
	...CALL_SCHEMA,
];

/** The `attachments` field of an entry or inbox item: absent when there are none, so entries stay as small as before. */
const attachmentsOf = (attachments: ReadonlyArray<Attachment> | undefined) =>
	attachments === undefined || attachments.length === 0 ? {} : { attachments };

/** The text of the steer that carries the images sent with an answer. */
const ANSWER_IMAGES_TEXT = "Here are the images I sent with my answer.";

/** The model's view of a saved reply. */
const recordedOf = (entry: Entry | undefined) =>
	entry?._tag === "Assistant"
		? { calls: userCallsOf(entry).map((call) => ({ ...call, params: call.params as Schema.Json })), paused: entry.paused ?? false }
		: null;

/** Layer that runs `Conversation` entities. Needs `AgentPublisher` and a `@rivetkit/effect` `Client`. */
export const conversationEntityLayer = Conversation.toLayer(
	Effect.gen(function* () {
		const sql = yield* ActorSqlClient.orDie;
		const { entityId } = yield* Entity.CurrentAddress;
		for (const statement of SCHEMA) yield* sql.unsafe(statement).pipe(Effect.orDie);
		yield* migrateProfile(sql).pipe(Effect.orDie);
		yield* migrateInbox(sql).pipe(Effect.orDie);

		const { defaultModel } = yield* modelProviderChoice.pipe(Effect.orDie);
		const transcript = makeTranscriptStore(sql);
		const inbox = makeInboxStore(sql);
		const profile = makeProfileStore(sql, entityId, defaultModel);
		const routines = makeRoutineStore(sql);
		const notes = makeNoteStore(sql);
		const asks = makeAskStore(sql);
		const calls = makeCallStore(sql);
		const publisher = yield* AgentPublisher;
		const self = (yield* Conversation.client)(entityId);

		const agentState = Effect.gen(function* () {
			const current = yield* profile.read;
			const active = yield* transcript.active;
			const ask = active === undefined ? null : yield* asks.ofRun(active.run);
			const list = yield* routines.list;
			const times = list.flatMap((routine) => (routine.nextAt === null ? [] : [routine.nextAt]));
			return {
				status: statusOf({
					activeStep: yield* transcript.activeStep,
					ask,
					nextRoutineAt: times.length === 0 ? undefined : Math.min(...times),
					lastEnded: yield* transcript.lastEnded,
				}),
				run: active?.run ?? null,
				model: current.model,
				effort: current.effort,
				mascot: current.mascot,
				title: current.title,
				attention: current.attention,
				inbox: yield* inbox.all,
				routines: list,
				ask,
			};
		});

		/** Sends the agent to the browsers after a change. A deleted agent leaves the `Directory` instead. */
		const publishAgent = Effect.gen(function* () {
			if (yield* profile.isDeleted) return yield* publisher.removed(entityId);
			const answer = yield* transcript.lastAnswer;
			const excerpt = answer === undefined ? undefined : excerptOf(answer);
			yield* publisher.agent(entityId, yield* agentState, yield* Clock.currentTimeMillis, excerpt);
		});

		/**
		 * Saves an entry under `(run, key)` and sends the saved item to the
		 * browsers. A key saved before is sent again as it was saved, with its
		 * `seq`, which the page keeps once.
		 */
		const append = (run: number, key: string, entry: Entry, message: unknown) =>
			Effect.gen(function* () {
				const { item } = yield* transcript.append(run, key, entry, message);
				yield* publisher.item(entityId, item);
				return item;
			});

		// The workflow's idempotency key is the run key, so starting a run that already runs joins it.
		const execute = (run: number) => AgentRun.execute({ conversation: entityId, run }, { discard: true });

		/**
		 * Starts a run from the oldest message in the inbox, unless a run is
		 * active. An active run is started again, which joins it, so a crash
		 * between saving a run and starting its workflow loses no run. A deleted
		 * chat starts no run.
		 */
		const drainInbox = Effect.gen(function* () {
			const started = yield* sql.withTransaction(
				Effect.gen(function* () {
					if (yield* profile.isDeleted) return undefined;
					const active = yield* transcript.active;
					if (active !== undefined) return { run: active.run, sendId: active.send_id, item: undefined };
					const next = yield* inbox.takeOldest;
					if (next === undefined) return undefined;
					const run = yield* transcript.insertRun(next.sendId);
					const entry = { _tag: "User", text: next.text, from: next.from, ...attachmentsOf(next.attachments) } as const;
					const { item } = yield* transcript.append(run, "user", entry, runStartMessage(entry));
					return { run, sendId: next.sendId, item };
				}),
			);
			if (started === undefined) return undefined;
			if (started.item !== undefined) yield* publisher.item(entityId, started.item);
			yield* execute(started.run);
			return started;
		});

		// A wake's id is its primary key, so arming the same wake again is one alarm.
		const arm = (alarm: Alarm) => self.Fire(new FirePayload(alarm), { discard: true });

		/** Completes a parked call with its saved reply, which wakes its run. Completing it again does nothing. */
		const wake = ({ run, callId, value }: Reply) =>
			Effect.gen(function* () {
				const token = yield* DurableDeferred.tokenFromPayload(callReply(callId), {
					workflow: AgentRun,
					payload: { conversation: entityId, run },
				});
				yield* DurableDeferred.succeed(callReply(callId), { token, value });
			});

		/**
		 * Answers a question and resumes its run. The first answer is saved
		 * before the wake, so an answer delivered again wakes the run with it.
		 * An unknown call does nothing.
		 */
		const answer = (callId: string, text: string, sendId: string | null) =>
			Effect.gen(function* () {
				const ask = yield* asks.byCall(callId);
				const saved = ask === undefined ? yield* asks.replyOfCall(callId) : yield* asks.reply(callId, ask.run, { answer: text }, sendId);
				if (saved === undefined) return;
				yield* wake(saved);
				yield* transcript.setStep(saved.run, THINKING);
			});

		/**
		 * Saves a stop request for `run`. A run parked on a question wakes, sees
		 * the stop and ends. Every saved reply of the run wakes it again, in case
		 * a crash cut off its first wake.
		 */
		const stopRun = (run: number) =>
			Effect.gen(function* () {
				yield* transcript.requestStop(run);
				const ask = yield* asks.ofRun(run);
				if (ask !== null) yield* asks.reply(ask.callId, run, { stopped: true }, null);
				for (const saved of yield* asks.repliesOfRun(run)) yield* wake(saved);
			});

		/** What ends a run: the next message starts, unless you stopped it. */
		const afterEnd = (run: number, entry: Extract<Entry, { _tag: "Ended" }>) =>
			Effect.gen(function* () {
				yield* transcript.endRun(run, entry.reason);
				if (entry.reason === "stopped") return yield* inbox.queueSteers;
				yield* drainInbox;
			});

		return Conversation.of({
			Send: ({ payload: { sendId, prompt, mode, timeZone, attachments = [] } }) =>
				Effect.gen(function* () {
					// A deleted chat is not brought back, not even by a send it took before.
					if (yield* profile.isDeleted) return yield* Effect.fail(new ChatDeleted());

					// A send delivered again gets its first outcome, and finishes what a crash cut off.
					const own = yield* transcript.runOfSend(sendId);
					if (own !== undefined) {
						yield* execute(own);
						return SendOutcome.cases.Started.make({ run: own });
					}
					const answered = yield* asks.replyOfSend(sendId);
					if (answered !== undefined) {
						yield* wake(answered);
						return SendOutcome.cases.Answered.make({});
					}
					const held = yield* inbox.sent(sendId);
					if (held !== undefined) {
						yield* drainInbox;
						return SendOutcome.cases.Held.make({ item: held });
					}
					if ((yield* profile.read).timeZone !== timeZone) yield* profile.set({ timeZone });

					// While the active run waits on a question, your message is the answer.
					const active = yield* transcript.active;
					const ask = active === undefined ? null : yield* asks.ofRun(active.run);
					if (ask !== null) {
						// An answer is text only, so its images join the run as a steer right after it.
						if (attachments.length > 0) yield* inbox.admit(`${sendId}:images`, "steer", ANSWER_IMAGES_TEXT, "you", attachments);
						yield* answer(ask.callId, prompt, sendId);
						yield* publishAgent;
						return SendOutcome.cases.Answered.make({});
					}

					const item = yield* inbox.admit(sendId, active === undefined ? "queue" : mode, prompt, "you", attachments);
					const started = yield* drainInbox;
					yield* publishAgent;
					return started?.sendId === sendId
						? SendOutcome.cases.Started.make({ run: started.run })
						: SendOutcome.cases.Held.make({ item });
				}).pipe(Effect.catchTag("SqlError", Effect.die)),

			Answer: ({ payload: { callId, text } }) => answer(callId, text, null).pipe(Effect.andThen(publishAgent), Effect.orDie),

			Unqueue: ({ payload: { sendId } }) => inbox.remove(sendId).pipe(Effect.andThen(publishAgent), Effect.orDie),

			Stop: ({ payload: { run } }) => stopRun(run).pipe(Effect.andThen(publishAgent), Effect.orDie),

			Seen: () => profile.set({ attention: "" }).pipe(Effect.andThen(publishAgent), Effect.orDie),

			SetModel: ({ payload: { model } }) => profile.set({ model }).pipe(Effect.andThen(publishAgent), Effect.orDie),

			SetEffort: ({ payload: { effort } }) => profile.set({ effort }).pipe(Effect.andThen(publishAgent), Effect.orDie),

			SetRoutineEnabled: ({ payload: { id, enabled } }) =>
				Effect.gen(function* () {
					const alarm = yield* routines.setEnabled(id, enabled);
					if (alarm !== undefined) yield* arm(alarm);
					yield* publishAgent;
				}).pipe(Effect.orDie),

			CancelRoutine: ({ payload: { id, callId } }) =>
				(callId === null ? routines.remove(id) : calls.once(callId, Schema.Boolean, routines.remove(id))).pipe(
					Effect.tap(() => publishAgent),
					Effect.orDie,
				),

			SetMascot: ({ payload: { mascot } }) => profile.set({ mascot }).pipe(Effect.andThen(publishAgent), Effect.orDie),

			// A title you gave is never empty, so the automatic title never replaces it.
			SetTitle: ({ payload: { title } }) =>
				Effect.gen(function* () {
					if ((yield* profile.read).title !== "") return;
					yield* profile.set({ title });
					yield* publishAgent;
				}).pipe(Effect.orDie),

			Rename: ({ payload: { title } }) =>
				Effect.gen(function* () {
					if (yield* profile.isDeleted) return yield* Effect.fail(new ChatDeleted());
					if ((yield* profile.read).title !== title) yield* profile.set({ title });
					// Sent again on a repeat, so a rename delivered again finishes a publish a crash cut off.
					yield* publishAgent;
				}).pipe(Effect.catchTag("SqlError", Effect.die)),

			Delete: () =>
				Effect.gen(function* () {
					// The mark and the end of every queued message and routine commit together,
					// so from here no path starts a run. An alarm on its way finds no routine.
					const queued = yield* sql.withTransaction(
						Effect.gen(function* () {
							const items = yield* inbox.all;
							yield* profile.markDeleted;
							yield* inbox.clear;
							yield* routines.clear;
							return items;
						}),
					);
					// The rest runs on every delete, so a delete delivered again finishes what a crash cut off.
					const active = yield* transcript.active;
					if (active !== undefined) yield* stopRun(active.run);
					yield* publishAgent;

					// Only after the mark commits, so a crash leaves orphan uploads, never a chat that names a deleted image.
					// The inbox is empty on a delete delivered again, so its images are deleted only the first time.
					const entries = (yield* transcript.items).map((item) => item.entry);
					yield* deleteUploads(
						[...entries, ...queued].flatMap((item) => ("attachments" in item ? (item.attachments ?? []) : [])).map((attachment) => attachment.id),
					);
					return active?.run ?? null;
				}).pipe(Effect.orDie),

			GetChat: () =>
				Effect.gen(function* () {
					if (yield* profile.isDeleted) return { items: [], agent: { ...(yield* agentState), inbox: [] } };

					// A page that reads the chat rejoins its active run. After a lost node, this
					// wakes the run's workflow at once, instead of when the engine notices.
					const active = yield* transcript.active;
					if (active !== undefined) yield* execute(active.run);
					return { items: yield* transcript.items, agent: yield* agentState };
				}).pipe(Effect.orDie),

			ClaimSteers: ({ payload: { run } }) =>
				Effect.gen(function* () {
					// A steer leaves the inbox in the transaction that saves it, so a crash neither loses nor repeats it.
					const items = yield* sql.withTransaction(
						Effect.gen(function* () {
							const steers = yield* inbox.takeSteers;
							const saved = [];
							for (const steer of steers) {
								const entry = { _tag: "Steer", text: steer.text, ...attachmentsOf(steer.attachments) } as const;
								saved.push((yield* transcript.append(run, `steer:${steer.sendId}`, entry, steerMessage(entry))).item);
							}
							return saved;
						}),
					);
					if (items.length === 0) return;
					for (const item of items) yield* publisher.item(entityId, item);
					yield* publishAgent;
				}).pipe(Effect.orDie),

			CallStatus: ({ payload: { run, step } }) =>
				Effect.gen(function* () {
					const status = yield* transcript.callStatus(run, step);
					const recorded = recordedOf(yield* transcript.entryAt(run, `assistant:${step}`));
					const { model, effort } = yield* profile.read;
					return { ...status, model, effort, recorded };
				}).pipe(Effect.orDie),

			Context: ({ payload: { run } }) =>
				Effect.gen(function* () {
					const { timeZone } = yield* profile.read;
					const system = systemPromptOf(yield* Clock.currentTimeMillis, timeZone);
					// Encoded prompt messages are plain JSON.
					return modelMessagesOf(system, yield* transcript.contextRows(run), run) as unknown as Array<Schema.Json>;
				}).pipe(Effect.orDie),

			RecordReply: ({ payload: { run, step, message, paused } }) =>
				Effect.gen(function* () {
					// The reply and the results of the provider's tools commit together.
					// A step keeps its first reply: a later one for the same step saves nothing.
					const read = readReply(step, message, paused);
					const items = yield* sql.withTransaction(
						Effect.gen(function* () {
							const assistant = yield* transcript.append(run, `assistant:${step}`, read.assistant, message);
							if (!assistant.isNew) return [assistant.item];
							const saved = [assistant.item];
							for (const result of read.providerResults) {
								saved.push((yield* transcript.append(run, `result:${result.callId}`, result, null)).item);
							}
							return saved;
						}),
					);
					for (const item of items) yield* publisher.item(entityId, item);
					return recordedOf(items[0]!.entry)!;
				}).pipe(Effect.orDie),

			Append: ({ payload: { run, key, entry, message } }) =>
				Effect.gen(function* () {
					yield* append(run, key, entry, message);
					// What follows a saved entry runs on every delivery, so a retry finishes it.
					switch (entry._tag) {
						case "Thinking":
							yield* transcript.setStep(run, THINKING);
							return yield* publishAgent;
						case "Ended":
							yield* afterEnd(run, entry);
							return yield* publishAgent;
						case "User":
						case "Steer":
						case "Assistant":
						case "ToolResult":
						case "Notice":
							return;
					}
				}).pipe(Effect.orDie),

			SetStep: ({ payload: { run, step } }) =>
				transcript.setStep(run, step).pipe(Effect.andThen(publishAgent), Effect.orDie),

			SaveNote: ({ payload: { callId, text } }) => calls.once(callId, Note, notes.save(text)).pipe(Effect.orDie),

			RecallNotes: ({ payload: { query } }) => notes.recall(query).pipe(Effect.orDie),

			Schedule: ({ payload: { callId, task, at, every } }) =>
				Effect.gen(function* () {
					if (yield* profile.isDeleted) return yield* Effect.fail("This chat was deleted, so it takes no routines.");
					const routine = yield* calls.once(callId, Routine, routines.create(callId, task, at, every));
					// The armed wake, sent again on a retry, is the same alarm.
					const alarm = yield* routines.alarmOf(routine.id);
					if (alarm !== undefined) yield* arm(alarm).pipe(Effect.orDie);
					yield* publishAgent;
					return routine;
				}).pipe(Effect.catchTag("SqlError", Effect.die)),

			Routines: () => routines.list.pipe(Effect.orDie),

			OpenAsk: ({ payload: { run, callId, question, choices } }) =>
				Effect.gen(function* () {
					// Once per call, so a retry after you answered does not ask again.
					yield* calls.once(callId, Schema.Null, Effect.as(asks.open(run, callId, question, choices), null));
					yield* transcript.setStep(run, stepOf("ask_user", JSON.stringify({ question })));
					yield* publishAgent;
				}).pipe(Effect.orDie),

			Notify: ({ payload: { callId, text } }) =>
				calls
					.once(callId, Schema.Null, Effect.as(profile.set({ attention: text }), null))
					.pipe(Effect.andThen(publishAgent), Effect.orDie),

			Fire: ({ payload: { routineId, wakeId } }) =>
				Effect.gen(function* () {
					// Taking the wake and admitting its task commit together, under the wake's id.
					yield* sql.withTransaction(
						Effect.gen(function* () {
							const task = yield* routines.fire(routineId, wakeId);
							if (task !== undefined) yield* inbox.admit(`routine:${wakeId}`, "queue", task, "routine");
						}),
					);
					// The rest runs on every fire, stale ones too, so a replayed fire finishes what a crash cut off.
					const alarm = yield* routines.alarmOf(routineId);
					if (alarm !== undefined) yield* arm(alarm);
					yield* drainInbox;
					yield* publishAgent;
				}).pipe(Effect.orDie),
		});
	}),
);
