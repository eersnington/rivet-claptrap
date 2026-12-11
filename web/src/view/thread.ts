/**
 * The chat thread: each run, the message that waits for its run, and a quiet
 * line for what the agent does between runs.
 */
import { Option } from "effect";
import type { AgentState } from "../../../shared/conversation-api.ts";
import type { Mascot } from "../../../shared/mascot.ts";
import { runKeyOf } from "../../../shared/transcript.ts";
import { faceOfStatus } from "../mascot/face.ts";
import { MascotView } from "../mascot/view.ts";
import { Message } from "../message.ts";
import { activeRunOf, type ChatState, type Model, mascotOfChat, runsOf } from "../model.ts";
import { type RunSource, sourcesOf, summarizeRun } from "../run-summary.ts";
import { PendingRun, Run } from "./run.ts";
import { formatStamp, formatWait, type H, type Node } from "./shared.ts";
import { timeOf } from "./sidebar.ts";

/** A run that starts this long after the one before gets its own time label. */
const STAMP_GAP_MS = 30 * 60_000;

const Skeleton = (h: H): Node =>
	h.div.attrs({ "aria-busy": "true", "aria-label": "Loading the chat" }).class("skeleton").children(
		h.div.class("skeleton-block skeleton-user"),
		h.div.class("skeleton-block skeleton-line").style({ width: "72%" }),
		h.div.class("skeleton-block skeleton-line").style({ width: "58%" }),
		h.div.class("skeleton-block skeleton-line").style({ width: "40%" }),
	);

/** A designed dead end: a chat that is gone or did not load. */
export const EmptyState = (h: H, title: string, text: string): Node =>
	h.div.class("chat-empty").children(
		h.h1.class("chat-empty-title").children(title),
		h.p.class("chat-empty-text").children(text),
		h.button.attr("type", "button").on("click", Message.ClickedNewChat()).class("pill-button is-primary").children("Start a new claptrap"),
	);

/** One line on what the agent does between runs. */
const restingTextOf = (agent: AgentState, now: number): string | null => {
	switch (agent.status._tag) {
		case "Scheduled": {
			const wait = agent.status.at - now;
			return wait < 3_600_000 ? `Next run in ${formatWait(Math.max(0, wait))}` : `Next run at ${timeOf(agent.status.at)}`;
		}
		case "Stopped":
			return "Stopped by you.";
		case "Working":
		case "Waiting":
		case "Failed":
		case "Idle":
			return null;
	}
};

const RestingLine = (h: H, mascot: Mascot, agent: AgentState, now: number): ReadonlyArray<Node> => {
	const text = restingTextOf(agent, now);
	if (text === null) return [];
	return [
		h.div.key("resting").class("live resting").children(
			h.div.class("live-line").children(
				MascotView(h, { mascot, face: faceOfStatus(agent.status, false), size: "xs" }),
				h.span.attr("aria-live", "polite").class("live-word").children(text),
			),
		),
	];
};

export const Thread = (h: H, model: Model, chat: ChatState): Node => {
	switch (chat.load._tag) {
		case "Loading":
			return h.div.class("thread").children(Skeleton(h));
		case "Missing":
			return EmptyState(h, "This claptrap is gone", "No chat has this link. Start a new one.");
		case "Failed":
			return EmptyState(h, "This chat did not load", chat.load.error);
		case "Ready": {
			const mascot = mascotOfChat(chat);
			const agent = Option.getOrUndefined(chat.maybeAgent);
			const runs = runsOf(chat);
			const activeRun = Option.getOrUndefined(activeRunOf(chat));
			const hasPending = Option.isSome(chat.maybePending);
			// Each run can cite pages that earlier runs found.
			const seen: Array<Omit<RunSource, "isCited">> = [];
			const summaries = runs.map((view) => {
				const summary = summarizeRun(view, chat.maybeLive, seen);
				seen.push(...sourcesOf(summary));
				return summary;
			});
			// Steers that wait for the active run's next step: confirmed by the server, then still in flight.
			const waitingSteers = [
				...(agent?.inbox ?? [])
					.filter((item) => item.mode === "steer")
					.map((item) => ({ key: `held-${item.sendId}`, prompt: item.text, attachments: item.attachments ?? [] })),
				...chat.holds
					.filter((hold) => hold.mode === "steer")
					.map((hold, index) => ({ key: `hold-${index}-${hold.at}`, prompt: hold.prompt, attachments: hold.attachments })),
			];
			const lastIndex = runs.length - 1;
			const stampFor = (startedAt: number, previousAt: number | undefined): string | null =>
				previousAt === undefined || startedAt - previousAt > STAMP_GAP_MS ? formatStamp(startedAt, model.now) : null;
			return h.div.class("thread").children(
				...runs.map((view, index) => {
					const startedAt = view.items[0]?.at ?? 0;
					const isActive = view.run === activeRun;
					return Run(h, view.run, summaries[index]!, {
						chatKey: chat.key,
						runKey: runKeyOf(chat.key, view.run),
						now: model.now,
						isLast: index === lastIndex && !hasPending,
						isCopied: Option.contains(model.maybeCopiedKey, runKeyOf(chat.key, view.run)),
						isStopping: Option.contains(chat.maybeStopping, view.run),
						mascot,
						stamp: stampFor(startedAt, runs[index - 1]?.items[0]?.at),
						waitingSteers: isActive ? waitingSteers : [],
						maybeAsk: isActive ? Option.fromNullishOr(agent?.ask) : Option.none(),
					});
				}),
				...Option.match(chat.maybePending, {
					onNone: () => [],
					onSome: (pending) => [
						PendingRun(h, pending, (runs.at(-1)?.run ?? 0) + 1, {
							now: model.now,
							mascot,
							stamp: stampFor(pending.at, runs.at(-1)?.items[0]?.at),
						}),
					],
				}),
				...(agent === undefined || hasPending ? [] : RestingLine(h, mascot, agent, model.now)),
				...Option.match(chat.maybeSendError, {
					onNone: () => [],
					onSome: (error) => [h.div.attr("role", "alert").class("send-error").children(h.span.attr("aria-hidden", "true").class("send-error-dot"), h.span.children(error))],
				}),
				...Option.match(chat.maybeAgentError, {
					onNone: () => [],
					onSome: (error) => [h.p.attr("role", "alert").class("turn-note is-bad").children(error)],
				}),
			);
		}
	}
};
