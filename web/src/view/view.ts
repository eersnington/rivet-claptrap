import { FileDrop } from "@effect/ui-kit";
import { Option } from "effect";
import { IMAGE_TYPES } from "../command.ts";
import { Message } from "../message.ts";
import { activeRunOf, type ChatState, isChatBusy, mascotOfChat, type Model } from "../model.ts";
import { FollowScroll } from "../scroll-follow.ts";
import { AskDock, Composer, ModeHint } from "./composer.ts";
import { Icon, IconView } from "./icon.ts";
import { ChatHeader, SidebarButtons } from "./header.ts";
import { Home } from "./home.ts";
import { Overlays } from "./overlays.ts";
import { AgentPanel } from "./panel.ts";
import type { H, Node } from "./shared.ts";
import { Sidebar } from "./sidebar.ts";
import { EmptyState, Thread } from "./thread.ts";

/** The messages that wait to start their own runs, each removable until it starts. */
const QueuedStack = (h: H, chat: ChatState): ReadonlyArray<Node> => {
	const confirmed = Option.match(chat.maybeAgent, { onNone: () => [], onSome: (agent) => agent.inbox.filter((item) => item.mode === "queue") });
	const inFlight = chat.holds.filter((hold) => hold.mode === "queue");
	if (confirmed.length === 0 && inFlight.length === 0) return [];
	return [
		h.ul.attr("aria-label", "Queued messages").class("queued").children(
			...confirmed.map((item, index) =>
				h.li.key(item.sendId).class("queued-item").children(
					h.span.class("queued-index").children(String(index + 1)),
					h.span.class("queued-text").children(item.from === "routine" ? `Routine: ${item.text}` : item.text),
					h.button
						.attrs({ type: "button", "aria-label": "Remove from the queue", title: "Remove" })
						.on("click", Message.ClickedRemoveQueued({ chatKey: chat.key, sendId: item.sendId }))
						.class("icon-button small")
						.children(IconView(h, Icon.cross, "icon-sm")),
				),
			),
			...inFlight.map((hold, index) =>
				h.li.key(`hold-${index}-${hold.at}`).class("queued-item is-sending").children(
					h.span.class("queued-index").children(String(confirmed.length + index + 1)),
					h.span.class("queued-text").children(hold.prompt),
				),
			),
		),
	];
};

const Dock = (h: H, model: Model, chat: ChatState): ReadonlyArray<Node> => {
	if (chat.load._tag !== "Ready") return [];
	const mascot = mascotOfChat(chat);
	const maybeAsk = Option.flatMap(chat.maybeAgent, (agent) => Option.fromNullishOr(agent.ask));
	const isAsking = Option.isSome(maybeAsk);
	return [
		h.div.attr("data-asking", String(isAsking)).class("dock").children(
			...QueuedStack(h, chat),
			...Option.match(maybeAsk, { onNone: () => [], onSome: (ask) => [AskDock(h, { chatKey: chat.key, ask, mascot })] }),
			Composer(h, model, {
				placeholder: isAsking ? "Or write your own answer" : `Message ${mascot.name}`,
				variant: "dock",
				maybeStop: Option.map(
					Option.filter(activeRunOf(chat), (run) => !Option.contains(chat.maybeStopping, run)),
					(run) => ({ chatKey: chat.key, run }),
				),
				isWorking: isChatBusy(chat) && !isAsking,
			}),
			ModeHint(h, model, "chat"),
		),
	];
};

const NotFound = (h: H): Node =>
	h.main.class("chat").children(
		h.header.class("topbar is-bare").children(h.div.class("topbar-start").children(...SidebarButtons(h))),
		EmptyState(h, "Nothing lives here", "This link does not open a claptrap."),
	);

/**
 * The page takes dropped images anywhere. The drop root has `display:
 * contents`, so the page keeps its grid; while a file is dragged over it, a
 * card says it attaches on drop.
 */
const DropZone = (h: H, page: ReadonlyArray<Node>): Node =>
	FileDrop(h, {
		key: "drop",
		props: { accept: [...IMAGE_TYPES], multiple: true },
		onEmit: {
			Picked: ({ files }) => Message.AddedFiles({ files: [...files] }),
			Rejected: ({ reason }) => Message.RejectedFiles({ reason }),
		},
		view: (drop) =>
			drop.root(h.div.class("drop-root")).children(
				...page,
				drop.dragOver &&
					h.div.key("drop-hint").attr("aria-hidden", "true").class("drop-hint").children(
						h.div.class("drop-card").children(h.span.class("drop-icon").children(IconView(h, Icon.plus, "icon")), "Drop images to attach"),
					),
			),
	});

const ChatPage = (h: H, model: Model, chat: ChatState): ReadonlyArray<Node> => [
	h.main.class("chat").children(
		ChatHeader(h, model, chat),
		h.div.class("chat-scroll").onMount(FollowScroll({ chatKey: chat.key })).children(Thread(h, model, chat)),
		...Dock(h, model, chat),
	),
	model.isPanelOpen && chat.load._tag === "Ready" && AgentPanel(h, model, chat),
];

const Page = (h: H, model: Model): ReadonlyArray<Node> => {
	switch (model.route._tag) {
		case "Home":
			return [Home(h, model)];
		case "Chat":
			return Option.match(model.maybeChat, { onNone: () => [NotFound(h)], onSome: (chat) => ChatPage(h, model, chat) });
		case "NotFound":
			return [NotFound(h)];
	}
};

export const view = (h: H, model: Model) =>
	h.div
		.attrs({
			"data-theme": model.theme,
			"data-text": model.settings.textSize,
			"data-sidebar": String(model.isSidebarOpen),
			"data-panel": String(model.isPanelOpen && model.route._tag === "Chat"),
			"data-route": model.route._tag,
		})
		.class("app")
		.children(...Sidebar(h, model), DropZone(h, Page(h, model)), Overlays(h, model));
