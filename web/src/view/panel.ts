/**
 * The claptrap panel beside the chat, one column with no tabs. At the top,
 * the claptrap on its tile, its name and what it does now. Under it, the
 * model and effort, then the schedule, which can grow long, last: each
 * routine at its next time, with a switch to pause it.
 */
import { Switch } from "@effect/ui-kit";
import { Option } from "effect";
import { type AgentState, type Effort, MODELS, type Routine } from "../../../shared/conversation-api.ts";
import { STEP_VERBS } from "../../../shared/steps.ts";
import { faceOfStatus } from "../mascot/face.ts";
import { MascotView } from "../mascot/view.ts";
import { titleWithKey } from "../keys.ts";
import { Message } from "../message.ts";
import { type ChatState, type Model, mascotOfChat, pickableModels, runsOf } from "../model.ts";
import { Icon, IconView } from "./icon.ts";
import { MascotPicker } from "./picker.ts";
import { formatWait, type H, KbdFor, type Node } from "./shared.ts";
import { timeOf } from "./sidebar.ts";

const EVERY_LABEL: Record<NonNullable<Routine["every"]>, string> = { hour: "Every hour", day: "Every day", week: "Every week" };

/** What the models are good at, in a few words. */
const MODEL_NOTE: Record<(typeof MODELS)[number]["id"], string> = {
	"claude-fable-5-2": "Newest, for the hardest work",
	"claude-opus-5-5": "Deep research and long tasks",
	"claude-sonnet-5-5": "Balanced speed and depth",
	"claude-haiku-5-5": "Fastest, for quick checks",
};

type Tone = "working" | "you" | "resting" | "plain" | "bad";

/** Where the claptrap is now, in a few words, and how it reads. */
const stateOf = (agent: AgentState, now: number): { readonly text: string; readonly tone: Tone } => {
	switch (agent.status._tag) {
		case "Working": {
			const { kind, detail } = agent.status.step;
			const verb = STEP_VERBS[kind][0];
			return { text: detail === "" || kind === "think" || kind === "tool" ? verb : `${verb} ${detail}`, tone: "working" };
		}
		case "Waiting":
			return { text: "Waiting on your answer", tone: "you" };
		case "Scheduled": {
			const wait = agent.status.at - now;
			return { text: wait < 3_600_000 ? `Resting, next run in ${formatWait(Math.max(0, wait))}` : `Resting until ${timeOf(agent.status.at)}`, tone: "resting" };
		}
		case "Stopped":
			return { text: "Stopped by you", tone: "plain" };
		case "Failed":
			return { text: "Ran into a problem", tone: "bad" };
		case "Idle":
			return { text: "Done, resting", tone: "plain" };
	}
};

/** The time half of an agenda row: a big clock time and the day under it. */
const whenParts = (routine: Routine, now: number): { readonly time: string; readonly day: string } => {
	if (!routine.enabled || routine.nextAt === null) return { time: "Paused", day: "" };
	const date = new Date(routine.nextAt);
	const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	const today = new Date(now);
	const tomorrow = new Date(now + 86_400_000);
	const day =
		date.toDateString() === today.toDateString()
			? "Today"
			: date.toDateString() === tomorrow.toDateString()
				? "Tomorrow"
				: date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
	return { time, day };
};

/** On while the routine runs on its schedule, off while it is paused. */
const RoutineSwitch = (h: H, chatKey: string, routine: Routine): Node =>
	Switch(h, {
		props: { checked: routine.enabled },
		onToggle: ({ checked }) => Message.ToggledRoutine({ chatKey, id: routine.id, enabled: checked }),
		view: (parts) =>
			parts
				.root(h.button.attrs({ "aria-label": routine.enabled ? "Pause the routine" : "Resume the routine", title: routine.enabled ? "On" : "Paused" }).class("switch"))
				.children(parts.thumb(h.span.class("switch-thumb"))),
	});

const AgendaItem = (h: H, chatKey: string, routine: Routine, now: number): Node => {
	const { time, day } = whenParts(routine, now);
	return h.li.key(routine.id).attr("data-enabled", String(routine.enabled)).class("agenda-item").children(
		h.div.class("agenda-head").children(
			h.span.attr("aria-hidden", "true").class("agenda-dot"),
			h.span.class("agenda-time").children(time),
			day !== "" && h.span.class("agenda-day").children(day),
			h.span.class("agenda-actions").children(
				h.button
					.attrs({ type: "button", "aria-label": "Remove the routine", title: "Remove" })
					.on("click", Message.ClickedDeleteRoutine({ chatKey, id: routine.id }))
					.class("tool-button is-danger")
					.children(IconView(h, Icon.trash, "icon-sm")),
				RoutineSwitch(h, chatKey, routine),
			),
		),
		h.p.attr("title", routine.task).class("agenda-task").children(routine.task),
		h.span.class("agenda-every").children(IconView(h, Icon.retry, "icon-xs"), routine.every === null ? "Once" : EVERY_LABEL[routine.every]),
	);
};

const Schedule = (h: H, chatKey: string, agent: AgentState, name: string, now: number): Node => {
	const routines = agent.routines.toSorted((a, b) => {
		if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
		return (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity);
	});
	return h.section.attrs({ id: "schedule", "aria-labelledby": "schedule-title" }).class("panel-section").children(
		h.div.class("section-head").children(
			h.h3.attr("id", "schedule-title").class("section-title").children("Schedule"),
			routines.length > 0 && h.span.class("section-count").children(String(routines.length)),
		),
		routines.length === 0
			? h.div.class("agenda-empty").children(
					IconView(h, Icon.clock, "icon-sm"),
					h.p.children(`Nothing scheduled. Ask ${name} for something that repeats, like “every morning at 8, check…”.`),
				)
			: h.ol.class("agenda").children(...routines.map((routine) => AgendaItem(h, chatKey, routine, now))),
	);
};

const EFFORT_LABEL: Record<Effort, string> = { low: "Low", medium: "Med", high: "High", xhigh: "Extra", max: "Max" };

/** How hard the claptrap thinks, from the levels its model takes. */
const EffortChoice = (h: H, chatKey: string, agent: AgentState): Node => {
	const efforts: ReadonlyArray<Effort> = MODELS.find((known) => known.id === agent.model)?.efforts ?? [];
	if (efforts.length === 0) return null;
	return h.div.class("effort").children(
		h.div.class("section-head is-sub").children(
			h.h3.attr("id", "effort-title").class("section-title").children("Effort"),
			KbdFor(h, "cycleEffort", "section-key"),
		),
		h.div.attrs({ role: "radiogroup", "aria-labelledby": "effort-title" }).class("segmented is-wide").children(
			...efforts.map((effort) =>
				h.button
					.key(effort)
					.attrs({ type: "button", role: "radio", "aria-checked": String(effort === agent.effort) })
					.on("click", Message.SelectedEffort({ chatKey, effort }))
					.class("segment")
					.children(EFFORT_LABEL[effort]),
			),
		),
	);
};

const ModelChoice = (h: H, chatKey: string, agent: AgentState): Node =>
	h.section.attr("aria-labelledby", "model-title").class("panel-section").children(
		h.div.class("section-head").children(
			h.h3.attr("id", "model-title").class("section-title").children("Model"),
			KbdFor(h, "cycleModel", "section-key"),
		),
		h.div.attrs({ role: "radiogroup", "aria-labelledby": "model-title" }).class("model-list").children(
			...pickableModels(agent.model).map(({ id, label }) =>
				h.button
					.key(id)
					.attrs({ type: "button", role: "radio", "aria-checked": String(id === agent.model) })
					.on("click", Message.SelectedModel({ chatKey, model: id }))
					.class("model-option")
					.children(
						h.span.attr("aria-hidden", "true").class("model-radio"),
						h.span.class("model-text").children(h.span.class("model-name").children(label), h.span.class("model-note").children(MODEL_NOTE[id])),
					),
			),
		),
		EffortChoice(h, chatKey, agent),
	);

/** "4 runs · since Fri 4:40 PM", from the transcript. */
const historyOf = (chat: ChatState) => {
	const runs = runsOf(chat).length;
	const first = chat.items[0];
	if (runs === 0 || first === undefined) return "";
	return `${runs} ${runs === 1 ? "run" : "runs"} · since ${timeOf(first.at)}`;
};

export const AgentPanel = (h: H, model: Model, chat: ChatState): Node => {
	const mascot = mascotOfChat(chat);
	const agent = Option.getOrUndefined(chat.maybeAgent);
	const face = agent === undefined ? "idle" : faceOfStatus(agent.status, agent.attention !== "");
	const state = agent === undefined ? undefined : stateOf(agent, model.now);
	const history = historyOf(chat);
	return h.aside.attrs({ id: "agent-panel", "aria-label": mascot.name }).class("panel").children(
		h.div.class("panel-bar").children(
			h.span.class("panel-kicker").children("Claptrap"),
			h.button
				.attrs({ type: "button", "aria-label": "Close the panel", title: titleWithKey("Close panel", "panel") })
				.on("click", Message.ClickedTogglePanel())
				.class("icon-button")
				.children(IconView(h, Icon.cross, "icon")),
		),
		h.div.class("ident").children(
			MascotPicker(h, {
				place: "panel",
				isOpen: Option.contains(model.maybePicker, "panel"),
				mascot,
				face,
				nameDraft: model.nameDraft,
				triggerClass: "ident-tile",
				triggerLabel: `Customize ${mascot.name}`,
				trigger: [MascotView(h, { mascot, face, size: "md", label: mascot.name }), h.span.class("ident-edit").children(IconView(h, Icon.pencil, "icon-xs"))],
				side: "left",
			}),
			h.div.class("ident-text").children(
				h.h2.class("ident-name").children(mascot.name),
				state !== undefined &&
					h.p.attr("data-tone", state.tone).class("ident-state").children(h.span.attr("aria-hidden", "true").class("state-pip"), h.span.class("ident-state-text").children(state.text)),
				history !== "" && h.p.class("ident-history").children(history),
			),
		),
		agent === undefined
			? h.p.class("panel-loading").children("Loading…")
			: h.div.class("panel-body").children(ModelChoice(h, chat.key, agent), Schedule(h, chat.key, agent, mascot.name, model.now)),
	);
};
