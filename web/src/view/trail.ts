/**
 * The trail of a run, as check lines: each tool call is one line,
 * "✓ Searched eiffel tower height → 6 results", and the step that runs has a
 * soft pulse instead of the check. While the run works, the agent's mascot
 * sits under the lines with one muted word for what it does. Once the run
 * ends, the lines fold into one ("Read 4 sources · 12s") that opens to all of
 * them; the browser owns the open state, so a re-render keeps it.
 */
import { Option } from "effect";
import type { Mascot } from "../../../shared/mascot.ts";
import type { Attachment } from "../../../shared/transcript.ts";
import { FACE_LABEL, type FaceState, faceOfStep } from "../mascot/face.ts";
import { MascotView } from "../mascot/view.ts";
import { type Activity, liveKindOf, type RunPhase } from "../run-summary.ts";
import { Icon, IconView } from "./icon.ts";
import { Favicon, formatWait, type H, ImageStrip, type Node } from "./shared.ts";

type ToolActivity = Extract<Activity, { readonly _tag: "Tool" }>;

/** The live line shows about this much of the latest thought. */
const THOUGHT_TAIL_CHARS = 220;

/** The host a read went to. */
const hostOf = (tool: ToolActivity) => (tool.kind === "read" ? tool.maybeSubject : Option.none());

const markOf = (h: H, tool: ToolActivity): Node => {
	switch (tool.status) {
		case "running":
			return h.span.attr("aria-hidden", "true").class("check-mark is-running");
		case "done":
			return h.span.attr("aria-hidden", "true").class("check-mark is-done").children(IconView(h, Icon.check, "icon-xs"));
		case "failed":
			return h.span.attr("aria-hidden", "true").class("check-mark is-failed").children(IconView(h, Icon.cross, "icon-xs"));
		case "stopped":
			return h.span.attr("aria-hidden", "true").class("check-mark is-stopped");
	}
};

const STATUS_LABEL: Record<ToolActivity["status"], string> = {
	running: "In progress",
	done: "Done",
	failed: "Failed",
	stopped: "Stopped",
};

const lineBody = (h: H, tool: ToolActivity): ReadonlyArray<Node> => [
	markOf(h, tool),
	h.span.class("check-text").children(
		h.span.class("sr-only").children(`${STATUS_LABEL[tool.status]}: `),
		h.strong.class("check-verb").children(tool.verb),
		...Option.match(tool.maybeSubject, {
			onNone: () => [],
			onSome: (subject) => [" ", h.span.class("check-subject").children(subject)],
		}),
		...Option.match(tool.maybeResult, {
			onNone: () => [],
			onSome: (result) => [h.span.class("check-arrow").children(" → "), h.span.class("check-result").children(result)],
		}),
	),
	...Option.match(hostOf(tool), { onNone: () => [], onSome: (host) => [Favicon(h, host, "favicon check-favicon")] }),
];

/** One tool call. A call with details opens to show them. */
const CheckLine = (h: H, tool: ToolActivity): Node => {
	const hasBody = tool.details.length > 0 || Option.isSome(tool.maybeLink);
	const item = h.li.key(tool.key).attrs({ "data-status": tool.status, "data-kind": tool.kind }).class("check");
	if (!hasBody) return item.children(h.div.class("check-line").children(...lineBody(h, tool)));
	return item.children(
		h.details.class("check-details").children(
			h.summary.class("check-line check-toggle").children(...lineBody(h, tool)),
			h.div.class("check-body").children(
				...(tool.kind === "search"
					? [h.ul.class("check-results").children(...tool.details.map((title) => h.li.children(title)))]
					: tool.kind === "code"
					? tool.details.map((line) => h.pre.class("check-excerpt check-code").children(line))
					: tool.details.map((line) => h.p.class("check-excerpt").children(line))),
				...Option.match(tool.maybeLink, {
					onNone: () => [],
					onSome: (url) => [
						h.a
							.attrs({ href: url, target: "_blank", rel: "noreferrer" })
							.class("check-link")
							.children(h.span.class("truncate-text").children(url.replace(/^https?:\/\//, "")), IconView(h, Icon.arrowUpRight, "icon-xs")),
					],
				}),
			),
		),
	);
};

const NoteLine = (h: H, key: string, text: string): Node => h.li.key(key).class("check check-note").children(h.p.children(text));

/** Plain text of a thought, without Markdown marks. */
const plainThought = (text: string) =>
	text
		.replace(/^#+\s*/gm, "")
		.replaceAll("**", "")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();

const lastThoughtOf = (activities: ReadonlyArray<Activity>) => {
	const thought = activities.findLast((activity) => activity._tag === "Thought");
	return thought?._tag === "Thought" ? plainThought(thought.text) : "";
};

const tailOf = (text: string) => {
	if (text.length <= THOUGHT_TAIL_CHARS) return text;
	const cut = text.slice(-THOUGHT_TAIL_CHARS);
	return `…${cut.slice(cut.indexOf(" ") + 1)}`;
};

const linesOf = (h: H, activities: ReadonlyArray<Activity>): ReadonlyArray<Node> =>
	activities.flatMap((activity) => {
		switch (activity._tag) {
			case "Tool":
				return [CheckLine(h, activity)];
			case "Note":
				return [NoteLine(h, activity.key, activity.text)];
			case "Thought":
			case "Steer":
				return [];
		}
	});

/** A message the user sent while the run worked: read at a step, or waiting for the next one. */
export const SteerBubble = (
	h: H,
	key: string,
	prompt: string,
	state: "read" | "waiting" | "queued",
	attachments: ReadonlyArray<Attachment> = [],
): Node =>
	h.div.key(key).attr("data-state", state).class("row row-user row-steer").children(
		h.div.class("steer").children(
			ImageStrip(h, attachments),
			h.div.class("bubble bubble-user").children(prompt),
			h.span.class("steer-state").children(
				state === "read" ? "Read" : state === "waiting" ? "Will be read at the next step" : "Queued",
			),
		),
	);

/** The activities split at each steer, so a steer sits between the steps before and after it. */
const segmentsOf = (activities: ReadonlyArray<Activity>) => {
	const segments: Array<{ readonly steps: Array<Activity>; readonly steer?: Extract<Activity, { _tag: "Steer" }> }> = [{ steps: [] }];
	for (const activity of activities) {
		if (activity._tag === "Steer") segments.push({ steps: [], steer: activity });
		else segments.at(-1)!.steps.push(activity);
	}
	return segments;
};

/** What a working run does now, for the agent's face. */
export const liveFaceOf = (activities: ReadonlyArray<Activity>, isWriting: boolean): FaceState =>
	isWriting ? "writing" : faceOfStep(liveKindOf(activities));

/** The check lines of a run that works now. */
export const LiveChecks = (h: H, activities: ReadonlyArray<Activity>): ReadonlyArray<Node> =>
	segmentsOf(activities).flatMap((segment, index) => {
		const lines = linesOf(h, segment.steps);
		return [
			...(segment.steer === undefined ? [] : [SteerBubble(h, segment.steer.key, segment.steer.prompt, "read", segment.steer.attachments)]),
			...(lines.length === 0 ? [] : [h.ol.key(`checks-${index}`).class("checks bubble bubble-agent").children(...lines)]),
		];
	});

/** The agent at work: its mascot, one muted word for what it does, and its latest thought. */
export const LiveLine = (
	h: H,
	options: {
		readonly mascot: Mascot;
		readonly face: FaceState;
		readonly startedAt: number;
		readonly now: number;
		readonly activities: ReadonlyArray<Activity>;
		readonly isStopping: boolean;
	},
): Node => {
	const thought = lastThoughtOf(options.activities);
	const word = options.isStopping ? "Stopping" : FACE_LABEL[options.face];
	return h.div.key("live-line").attr("aria-label", "Work in progress").class("live").children(
		h.div.class("live-line").children(
			MascotView(h, { mascot: options.mascot, face: options.face, size: "xs" }),
			h.span.attr("aria-live", "polite").class("live-word").children(word),
			h.span.class("live-timer").children(formatWait(options.now - options.startedAt)),
		),
		thought !== "" && h.p.class("live-thought").children(tailOf(thought)),
	);
};

const sourceStepsOf = (activities: ReadonlyArray<Activity>) =>
	activities.filter((activity): activity is ToolActivity => activity._tag === "Tool" && activity.kind === "read" && activity.status === "done");

const summaryLabel = (phase: Exclude<RunPhase, { _tag: "Working" }>, activities: ReadonlyArray<Activity>) => {
	const sources = sourceStepsOf(activities).length;
	const tools = activities.filter((activity) => activity._tag === "Tool").length;
	const work =
		sources > 0 ? `${sources} ${sources === 1 ? "source" : "sources"}` : tools > 0 ? `${tools} ${tools === 1 ? "step" : "steps"}` : "";
	switch (phase._tag) {
		case "Answered":
			return { text: work === "" ? "Thought it through" : sources > 0 ? `Read ${work}` : `Took ${work}`, meta: formatWait(phase.tookMs) };
		case "Stopped":
			return { text: work === "" ? "Stopped" : `Stopped after ${work}`, meta: formatWait(phase.tookMs) };
		case "Failed":
			return { text: work === "" ? "Run failed" : `Run failed after ${work}`, meta: "" };
	}
};

/** The folded trail of a run that has ended. */
export const DoneTrail = (h: H, phase: Exclude<RunPhase, { _tag: "Working" }>, activities: ReadonlyArray<Activity>): ReadonlyArray<Node> => {
	const steers = activities.flatMap((activity) =>
		activity._tag === "Steer" ? [SteerBubble(h, activity.key, activity.prompt, "read", activity.attachments)] : [],
	);
	if (activities.every((activity) => activity._tag === "Thought" || activity._tag === "Steer")) return steers;
	const { text, meta } = summaryLabel(phase, activities);
	const hosts = [...new Set(sourceStepsOf(activities).flatMap((tool) => Option.toArray(hostOf(tool))))].slice(0, 3);
	return [
		h.details.key("trail-done").class("trail trail-done").children(
			h.summary.class("trail-line").children(
				h.span.attr("aria-hidden", "true").class("check-mark is-done").children(IconView(h, Icon.check, "icon-xs")),
				h.span.class("trail-line-text").children(text),
				meta !== "" && h.span.class("trail-line-meta").children(meta),
				hosts.length > 0 && h.span.class("favicon-stack").children(...hosts.map((host) => Favicon(h, host))),
				IconView(h, Icon.chevron, "icon-xs trail-chevron"),
			),
			h.ol.class("checks bubble bubble-agent").children(...linesOf(h, activities)),
		),
		...steers,
	];
};
