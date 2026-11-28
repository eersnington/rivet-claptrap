/**
 * One run of the thread: the message that started it as your bubble (or, for
 * a routine, a quiet line that names its task), the check lines of its work,
 * the answer as a few short bubbles, and the sources. A question the run
 * waits on docks into the composer, not here.
 */
import { Option } from "effect";
import type { Ask } from "../../../shared/conversation-api.ts";
import type { Attachment } from "../../../shared/transcript.ts";
import type { Mascot } from "../../../shared/mascot.ts";
import { Message } from "../message.ts";
import type { PendingSend } from "../model.ts";
import type { RunSource, RunSummary } from "../run-summary.ts";
import { Icon, IconView } from "./icon.ts";
import { AnswerBubbles } from "./markdown.ts";
import { Favicon, type H, ImageStrip, type Node } from "./shared.ts";
import { DoneTrail, LiveChecks, LiveLine, liveFaceOf, SteerBubble } from "./trail.ts";

/** At most this many sources show as cards; the rest stay in the trail. */
const MAX_SOURCE_CARDS = 4;

/** The text a message carries when it has only images, which the bubble leaves out. */
const IMAGES_ONLY_PROMPT = "(image)";

/** Your message: its images above, then its text bubble. */
const QuestionBubble = (h: H, prompt: string, attachments: ReadonlyArray<Attachment>): Node =>
	h.div.class("row row-user").children(
		h.div.class("user-stack").children(
			ImageStrip(h, attachments),
			!(attachments.length > 0 && prompt === IMAGES_ONLY_PROMPT) && h.div.class("bubble bubble-user").children(prompt),
		),
	);

/** A run a routine started: no bubble from you, just the task it runs. */
const RoutineLine = (h: H, name: string, task: string): Node =>
	h.div.class("lead-line").children(
		h.span.class("lead-name").children(name),
		h.span.class("lead-verb").children(" ran a routine: "),
		h.span.class("lead-text").children(task),
	);

const SourceCard = (h: H, source: RunSource, number: number): Node =>
	h.li.key(source.url).class("source-item").children(
		h.a
			.attrs({ href: source.url, target: "_blank", rel: "noreferrer", title: source.title })
			.class("source-card")
			.children(
				h.span.class("source-top").children(
					Favicon(h, source.host),
					h.span.class("source-host").children(source.host.replace(/^www\./, "")),
					h.span.class("source-number").children(String(number)),
				),
				h.span.class("source-title").children(source.title),
			),
	);

const Sources = (h: H, summary: RunSummary): ReadonlyArray<Node> => {
	const shown = summary.sources.slice(0, MAX_SOURCE_CARDS);
	if (shown.length === 0) return [];
	return [
		h.section
			.attr("aria-label", "Sources")
			.class("sources")
			.children(h.ol.class("source-list").children(...shown.map((source, index) => SourceCard(h, source, index + 1)))),
	];
};

const Actions = (h: H, runKey: string, summary: RunSummary, isCopied: boolean): Node =>
	h.div.class("answer-actions").children(
		summary.answerText !== "" &&
			h.button
				.attrs({ type: "button", "aria-label": isCopied ? "Copied" : "Copy answer", "data-copied": String(isCopied) })
				.on("click", Message.ClickedCopy({ runKey, text: summary.answerText }))
				.class("chip-button")
				.children(IconView(h, isCopied ? Icon.check : Icon.copy, "icon-sm"), h.span.children("Copy")),
		summary.from === "you" &&
			h.button
				.attr("type", "button")
				.on("click", Message.ClickedRetry({ prompt: summary.prompt }))
				.class("chip-button")
				.children(IconView(h, Icon.retry, "icon-sm"), h.span.children("Ask again")),
	);

const Answer = (h: H, summary: RunSummary, isAnswerLive: boolean): ReadonlyArray<Node> => {
	if (summary.answerText.trim() === "") return [];
	const reveal = summary.isAnswerFinal && isAnswerLive ? { text: summary.answerText } : undefined;
	return [
		h.div
			.key(summary.isAnswerFinal ? "answer-final" : "answer-live")
			.attrs({ "data-final": String(summary.isAnswerFinal), "data-reveal": String(reveal !== undefined) })
			.class("answer")
			.children(...AnswerBubbles(h, summary.answerBlocks, { sources: summary.sources, reveal, caret: !summary.isAnswerFinal })),
	];
};

/** What shows under the answer once the run has ended. */
const End = (h: H, runKey: string, summary: RunSummary, isCopied: boolean): ReadonlyArray<Node> => {
	switch (summary.phase._tag) {
		case "Working":
			return [];
		case "Answered":
			return [...Sources(h, summary), Actions(h, runKey, summary, isCopied)];
		case "Stopped":
			return [h.p.class("turn-note").children("You stopped this run."), Actions(h, runKey, summary, isCopied)];
		case "Failed":
			return [
				h.div.attr("role", "alert").class("turn-error bubble bubble-agent").children(
					h.p.class("turn-error-title").children("This run did not finish"),
					h.p.class("turn-error-text").children(summary.phase.message),
					summary.from === "you" &&
						h.button.attr("type", "button").on("click", Message.ClickedRetry({ prompt: summary.prompt })).class("pill-button").children("Try again"),
				),
			];
	}
};

export interface RunContext {
	readonly chatKey: string;
	readonly runKey: string;
	readonly now: number;
	readonly isLast: boolean;
	readonly isCopied: boolean;
	readonly isAnswerLive: boolean;
	readonly isStopping: boolean;
	readonly mascot: Mascot;
	/** A time label above the run, when it starts a new stretch of the chat. */
	readonly stamp: string | null;
	/** Steers that wait for this run's next step. Only the active run has any. */
	readonly waitingSteers: ReadonlyArray<{ readonly key: string; readonly prompt: string; readonly attachments: ReadonlyArray<Attachment> }>;
	/** The question this run waits on. */
	readonly maybeAsk: Option.Option<Ask>;
}

export const Run = (h: H, run: number, summary: RunSummary, context: RunContext): Node => {
	const isWorking = summary.phase._tag === "Working";
	return h.article
		.key(`run-${run}`)
		.attrs({ "data-last": String(context.isLast), "data-phase": summary.phase._tag })
		.class("turn")
		.children(
			context.stamp !== null && h.p.class("stamp").children(context.stamp),
			summary.from === "routine" ? RoutineLine(h, context.mascot.name, summary.prompt) : QuestionBubble(h, summary.prompt, summary.attachments),
			...(summary.phase._tag === "Working" ? LiveChecks(h, summary.activities) : DoneTrail(h, summary.phase, summary.activities)),
			...context.waitingSteers.map((steer) => SteerBubble(h, steer.key, steer.prompt, "waiting", steer.attachments)),
			...Answer(h, summary, context.isAnswerLive),
			summary.phase._tag === "Working" &&
				Option.isNone(context.maybeAsk) &&
				LiveLine(h, {
					mascot: context.mascot,
					face: liveFaceOf(summary.activities, summary.answerText !== ""),
					startedAt: summary.phase.startedAt,
					now: context.now,
					activities: isWorking && summary.answerText === "" ? summary.activities : [],
					isStopping: context.isStopping,
				}),
			...End(h, context.runKey, summary, context.isCopied),
		);
};

/**
 * A message that has no run yet: its bubble and a trail that waits. It has
 * the key of the run it becomes, so the trail does not restart.
 */
export const PendingRun = (h: H, pending: PendingSend, run: number, context: { readonly now: number; readonly mascot: Mascot }): Node =>
	h.article.key(`run-${run}`).attrs({ "data-last": "true", "data-phase": "Working" }).class("turn").children(
		QuestionBubble(h, pending.prompt, pending.attachments),
		LiveLine(h, { mascot: context.mascot, face: "thinking", startedAt: pending.at, now: context.now, activities: [], isStopping: false }),
	);
