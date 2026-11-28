/**
 * The sidebar: one row per claptrap, newest first by creation, so opening a
 * chat never moves anything. Each row has the claptrap, its title and one
 * line on what it does now, from the `Directory` events. One that waits on
 * you says so in the accent colour; one with news since you last looked has
 * a dot. A right click or the "…" button opens Rename and Delete, and
 * resting on a row shows a peek card beside it.
 */
import { AlertDialog, Menu, PreviewCard } from "@effect/ui-kit";
import { Option } from "effect";
import { type AgentSummary, MAX_TITLE_LENGTH } from "../../../shared/conversation-api.ts";
import type { Mascot } from "../../../shared/mascot.ts";
import { RenameInput } from "../command.ts";
import { STEP_VERBS, type Step } from "../../../shared/steps.ts";
import { faceOfSummary } from "../mascot/face.ts";
import { MascotView } from "../mascot/view.ts";
import { Message } from "../message.ts";
import { titleWithKey } from "../keys.ts";
import { type Model, mascotOfSummary, type RecentChat, rowContextId, rowMenuId, rowPeekId, titleOfRecent } from "../model.ts";
import { chatPath, homePath } from "../route.ts";
import { Icon, IconView } from "./icon.ts";
import { SettingsButton } from "./settings.ts";
import type { H, Node } from "./shared.ts";

type Tone = "you" | "working" | "news" | "plain";

/** A time today, or a day and time later: "8:00 AM", "Fri 8:00 AM". */
export const timeOf = (at: number) => {
	const date = new Date(at);
	const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
};

/** What a working agent does, with what it touches: "searching “eiffel tower”". */
const workingText = (step: Step) => {
	const verb = STEP_VERBS[step.kind][0].toLowerCase();
	if (step.detail === "" || step.kind === "think" || step.kind === "tool") return verb;
	return step.kind === "search" ? `${verb} “${step.detail}”` : `${verb} ${step.detail}`;
};

/** The one line under a row's title, and how it reads. */
export const statusOf = (summary: AgentSummary | undefined): { readonly text: string; readonly tone: Tone } => {
	if (summary === undefined) return { text: "", tone: "plain" };
	if (summary.status._tag === "Waiting") return { text: `Waiting for you: ${summary.status.question}`, tone: "you" };
	if (summary.attention !== "") return { text: summary.attention, tone: "news" };
	switch (summary.status._tag) {
		case "Working":
			return { text: `Working: ${workingText(summary.status.step)}`, tone: "working" };
		case "Scheduled":
			return { text: `Next run at ${timeOf(summary.status.at)}`, tone: "plain" };
		case "Stopped":
			return { text: "Stopped by you", tone: "plain" };
		case "Failed":
			return { text: "Ran into a problem", tone: "plain" };
		case "Idle":
			return { text: "Done", tone: "plain" };
	}
};

const ROW_ACTIONS = [
	{ value: "rename", label: "Rename" },
	{ value: "delete", label: "Delete" },
];

/** A row's mascot, title and status line, shared by the link and the rename field. */
const RowFace = (h: H, mascot: Mascot, summary: AgentSummary | undefined): Node =>
	h.span.class("agent-row-mascot").children(MascotView(h, { mascot, face: faceOfSummary(summary), size: "xs" }));

/** The row while its title is renamed: the same row with a field in place of the title. */
const RenameRow = (h: H, chat: RecentChat, summary: AgentSummary | undefined, draft: string): Node =>
	h.li.key(`row-${chat.key}`).class("agent-item").children(
		h.div.attr("data-active", "true").class("agent-row is-renaming").children(
			RowFace(h, mascotOfSummary(chat.key, summary), summary),
			h.span.class("agent-row-text").children(
				h.input
					.ref(RenameInput)
					.attrs({ "aria-label": "Title", maxlength: String(MAX_TITLE_LENGTH), autocomplete: "off", spellcheck: "false" })
					.value(draft)
					.on("input", ({ value }) => Message.ChangedRenameDraft({ value }))
					.on(
						"keydown",
						({ key }) => (key === "Enter" ? Message.CommittedRename() : key === "Escape" ? Message.CancelledRename() : undefined),
						{ preventDefault: true },
					)
					.on("blur", Message.CommittedRename())
					.class("rename-input"),
				h.span.class("agent-row-line").children("Enter saves · Esc cancels"),
			),
		),
	);

interface RowParts {
	readonly menu: Parameters<Parameters<typeof Menu>[1]["view"]>[0];
	readonly peek: Parameters<Parameters<typeof PreviewCard>[1]["view"]>[0];
}

const Row = (h: H, model: Model, parts: RowParts, chat: RecentChat, summary: AgentSummary | undefined, isActive: boolean): Node => {
	const mascot = mascotOfSummary(chat.key, summary);
	const title = summary !== undefined && summary.title !== "" ? summary.title : chat.title;
	const status = statusOf(summary);
	const isUnread = !isActive && summary !== undefined && chat.seenAt !== undefined && summary.at > chat.seenAt;
	const isDeleting = model.deleting.includes(chat.key);
	return h.li.key(`row-${chat.key}`).attr("data-deleting", String(isDeleting)).class("agent-item").children(
		parts.menu.contextTrigger(h.div.attr("id", rowContextId(chat.key)).class("agent-row-area")).children(
			parts.peek
				.trigger({
					element: h.a
						.attrs({
							id: rowPeekId(chat.key),
							href: chatPath(chat.key),
							"aria-current": isActive ? "page" : undefined,
							"data-active": String(isActive),
							"data-tone": status.tone,
						})
						.class("agent-row"),
					delay: 300,
					closeDelay: 120,
				})
				.children(
					RowFace(h, mascot, summary),
					h.span.class("agent-row-text").children(
						h.span.class("agent-row-name").children(title),
						status.text !== "" && h.span.class("agent-row-line").children(status.text),
					),
					(isUnread || status.tone === "you") &&
						h.span.attr("aria-label", status.tone === "you" ? "Waiting for you" : "New since you looked").class("need-dot"),
				),
			parts.menu
				.trigger({ element: h.button.attrs({ id: rowMenuId(chat.key), type: "button", "aria-label": `Actions for ${title}`, title: "Actions" }).class("row-more") })
				.children(IconView(h, Icon.more, "icon-sm")),
		),
	);
};

/** The muted word at the right of the peek card's status line. */
const peekStateOf = (summary: AgentSummary): string => {
	switch (summary.status._tag) {
		case "Working":
			return "Working";
		case "Waiting":
			return "Your turn";
		case "Scheduled":
			return "Scheduled";
		case "Stopped":
			return "Stopped";
		case "Failed":
			return "Failed";
		case "Idle":
			return "Done";
	}
};

/** What the claptrap does now, for the peek card: its step, its question, or its next run. */
const peekNowOf = (summary: AgentSummary): string => {
	switch (summary.status._tag) {
		case "Working": {
			const text = workingText(summary.status.step);
			return text.charAt(0).toUpperCase() + text.slice(1);
		}
		case "Waiting":
			return summary.status.question;
		case "Scheduled":
			return `Next run ${timeOf(summary.status.at)}`;
		case "Stopped":
			return "Stopped by you";
		case "Failed":
			return summary.status.message === "" ? "Ran into a problem" : summary.status.message;
		case "Idle":
			return "Finished its last run";
	}
};

/** The card beside a hovered row: the title, what the claptrap does now, and the last line of its reply. */
const PeekCard = (h: H, model: Model, key: string): ReadonlyArray<Node> => {
	const chat = model.recent.find((recent) => recent.key === key);
	if (chat === undefined) return [];
	const summary = model.statuses.find((known) => known.key === key);
	const title = titleOfRecent(model, chat);
	return [
		h.p.class("peek-title").children(title),
		summary !== undefined &&
			h.div.attr("data-status", summary.status._tag).class("peek-line").children(
				MascotView(h, { mascot: summary.mascot, face: faceOfSummary(summary), size: "xs" }),
				h.span.class("peek-now").children(peekNowOf(summary)),
				h.span.class("peek-state").children(peekStateOf(summary)),
			),
		summary?.excerpt !== undefined && summary.excerpt !== "" && h.p.class("peek-excerpt").children(summary.excerpt),
	];
};

/** Asks before a claptrap is deleted, because its chat and routines go with it. */
const DeleteConfirm = (h: H, model: Model): Node => {
	const key = Option.getOrUndefined(model.maybeDeleteKey);
	const chat = key === undefined ? undefined : model.recent.find((recent) => recent.key === key);
	const title = chat === undefined ? "" : titleOfRecent(model, chat);
	return AlertDialog(h, {
		key: "delete-confirm",
		props: { open: key !== undefined },
		onEmit: {
			RequestedOpen: () => undefined,
			RequestedClose: () => Message.RequestedCloseDeleteConfirm(),
			Settled: () => undefined,
		},
		view: (dialog) =>
			h.div.children(
				dialog.portal(h.dialog)?.children(
					dialog.backdrop(h.div.class("confirm-backdrop")),
					dialog.viewport(h.div.class("confirm-viewport")).children(
						dialog.popup(h.div.class("confirm")).children(
							dialog.title(h.h2.class("confirm-title")).children(`Delete “${title}”?`),
							dialog.description(h.p.class("confirm-text")).children("Its run stops, its routines end, and its chat is gone for good."),
							h.div.class("confirm-actions").children(
								dialog.initialFocus(dialog.close(h.button.attr("type", "button").class("pill-button"))).children("Cancel"),
								h.button.attr("type", "button").on("click", Message.ConfirmedDelete()).class("pill-button is-danger").children("Delete"),
							),
						),
					),
				),
			),
	});
};

const ThemeSwitch = (h: H, model: Model): Node =>
	h.button
		.attrs({
			type: "button",
			"aria-label": model.theme === "dark" ? "Use the light theme" : "Use the dark theme",
			title: model.theme === "dark" ? "Light theme" : "Dark theme",
		})
		.on("click", Message.ClickedToggleTheme())
		.class("icon-button round")
		.children(IconView(h, model.theme === "dark" ? Icon.sun : Icon.moon, "icon"));

/** The rows, with one menu and one peek card that each row's triggers open. */
const AgentList = (h: H, model: Model, activeKey: string | undefined, summaryOf: (key: string) => AgentSummary | undefined): Node => {
	const menuKey = Option.getOrUndefined(model.maybeRowMenu);
	const peekKey = Option.getOrUndefined(model.maybePeekKey);
	return PreviewCard(h, {
		key: "row-peek",
		props: { open: peekKey !== undefined, triggerId: peekKey === undefined ? null : rowPeekId(peekKey), side: "right", align: "start", sideOffset: 12 },
		onEmit: {
			RequestedOpen: ({ triggerId }) => Message.RequestedOpenPeek({ triggerId }),
			RequestedClose: () => Message.RequestedClosePeek(),
			Settled: () => undefined,
		},
		view: (peek) =>
			Menu(h, {
				key: "row-menu",
				props: { open: menuKey !== undefined, items: ROW_ACTIONS, side: "bottom", align: "end", sideOffset: 4 },
				onEmit: {
					RequestedOpen: ({ triggerId }) => Message.RequestedOpenRowMenu({ triggerId }),
					RequestedClose: () => Message.RequestedCloseRowMenu(),
					Picked: ({ value }) => Message.PickedRowAction({ value }),
					Highlighted: () => undefined,
					RequestedQuery: () => undefined,
					Settled: () => undefined,
				},
				view: (menu) =>
					h.div.class("agent-list-wrap").children(
						h.ul.class("agent-list").children(
							...model.recent.map((chat) =>
								Option.match(
									Option.filter(model.maybeRename, (rename) => rename.key === chat.key),
									{
										onNone: () => Row(h, model, { menu, peek }, chat, summaryOf(chat.key), chat.key === activeKey),
										onSome: (rename) => RenameRow(h, chat, summaryOf(chat.key), rename.draft),
									},
								),
							),
						),
						menu.positioner(h.div.class("row-menu-positioner")).children(
							menu.popup(h.div.class("row-menu")).children(
								...ROW_ACTIONS.map(({ value, label }) =>
									menu.item({ element: h.div.class("row-menu-item").attr("data-value", value), value }).children(
										IconView(h, value === "rename" ? Icon.pencil : Icon.trash, "icon-sm"),
										h.span.children(label),
										h.span.class("row-menu-key").children(value === "rename" ? "R" : "D"),
									),
								),
							),
						),
						peek.portal(h.div)?.children(
							peek.positioner(h.div.class("peek-positioner")).children(
								peek.popup(h.div.class("peek")).children(...(peekKey === undefined ? [] : PeekCard(h, model, peekKey))),
							),
						),
					),
			}),
	});
};

export const Sidebar = (h: H, model: Model): ReadonlyArray<Node> => {
	const activeKey = Option.getOrUndefined(Option.map(model.maybeChat, (chat) => chat.key));
	const summaryOf = (key: string) => model.statuses.find((summary) => summary.key === key);
	return [
		h.aside
			.attrs({ id: "sidebar", "aria-label": "Claptraps", "data-open": String(model.isSidebarOpen), "data-drawer": String(model.isDrawerOpen) })
			.class("sidebar")
			.children(
				h.div.class("sidebar-top").children(
					h.a.attrs({ href: homePath, "aria-label": "Claptraps, home" }).class("brand").children("Claptraps"),
					h.div.class("sidebar-tools").children(
						h.button
							.attrs({ type: "button", "aria-label": "Close sidebar", title: titleWithKey("Close sidebar", "sidebar") })
							.on("click", model.isDrawerOpen ? Message.ClickedCloseDrawer() : Message.ClickedToggleSidebar())
							.class("icon-button round only-wide")
							.children(IconView(h, Icon.sidebar, "icon")),
						h.button
							.attrs({ type: "button", "aria-label": "New claptrap", title: titleWithKey("New claptrap", "newAgent") })
							.on("click", Message.ClickedNewChat())
							.class("icon-button round")
							.children(IconView(h, Icon.plus, "icon")),
					),
				),
				model.recent.length === 0
					? h.div.class("sidebar-empty").children(
							h.p.class("sidebar-empty-title").children("No claptraps yet"),
							h.p.class("sidebar-empty-text").children("Each claptrap you start keeps working on the server and shows up here."),
						)
					: h.nav.attr("aria-label", "Your claptraps").class("agents").children(AgentList(h, model, activeKey, summaryOf)),
				h.div.class("sidebar-foot").children(
					model.notifications === "default" &&
						h.button
							.attr("type", "button")
							.on("click", Message.ClickedEnableNotifications())
							.class("chip-button")
							.children(IconView(h, Icon.bell, "icon-sm"), h.span.children("Notify me")),
					h.div.class("sidebar-foot-end").children(
						h.button
							.attrs({ type: "button", "aria-label": "Keyboard shortcuts", title: titleWithKey("Keyboard shortcuts", "help") })
							.on("click", Message.ClickedShortcuts())
							.class("icon-button round keys-button")
							.children("?"),
						SettingsButton(h),
						ThemeSwitch(h, model),
					),
				),
				DeleteConfirm(h, model),
			),
		h.div
			.attrs({ "aria-hidden": "true", "data-open": String(model.isDrawerOpen) })
			.on("click", Message.ClickedCloseDrawer())
			.class("scrim"),
	];
};
