/**
 * The chat header: the claptrap standing on a pill with its name, which
 * opens the claptrap picker, and on the right the panel switch.
 */
import { Option } from "effect";
import { faceOfStatus } from "../mascot/face.ts";
import { MascotView } from "../mascot/view.ts";
import { Message } from "../message.ts";
import { type ChatState, type Model, mascotOfChat } from "../model.ts";
import { Icon, IconView } from "./icon.ts";
import { MascotPicker } from "./picker.ts";
import { titleWithKey } from "../keys.ts";
import type { H, Node } from "./shared.ts";

/** The buttons that bring the sidebar back: the drawer on a narrow screen, the sidebar when it is closed. */
export const SidebarButtons = (h: H): ReadonlyArray<Node> => [
	h.button
		.attrs({ type: "button", "aria-label": "Open claptraps", "aria-controls": "sidebar" })
		.on("click", Message.ClickedOpenDrawer())
		.class("icon-button only-narrow")
		.children(IconView(h, Icon.menu, "icon")),
	h.button
		.attrs({ type: "button", "aria-label": "Open sidebar", title: titleWithKey("Open sidebar", "sidebar") })
		.on("click", Message.ClickedToggleSidebar())
		.class("icon-button only-collapsed")
		.children(IconView(h, Icon.sidebar, "icon")),
];

export const ChatHeader = (h: H, model: Model, chat: ChatState): Node => {
	const mascot = mascotOfChat(chat);
	const face = Option.match(chat.maybeAgent, {
		onNone: () => "idle" as const,
		onSome: (agent) => faceOfStatus(agent.status, agent.attention !== ""),
	});
	return h.header.class("topbar").children(
		h.div.class("topbar-start").children(...SidebarButtons(h)),
		h.div.class("topbar-center").children(
			MascotPicker(h, {
				place: "header",
				isOpen: Option.contains(model.maybePicker, "header"),
				mascot,
				face,
				nameDraft: model.nameDraft,
				triggerClass: "agent-badge",
				triggerLabel: `${mascot.name}. Customize`,
				trigger: [MascotView(h, { mascot, face, size: "sm" }), h.span.class("agent-badge-name").children(mascot.name)],
				side: "bottom",
			}),
		),
		h.div.class("topbar-end").children(
			h.button
				.attrs({
					type: "button",
					"aria-label": model.isPanelOpen ? "Hide the claptrap panel" : "Show the claptrap panel",
					"aria-pressed": String(model.isPanelOpen),
					"aria-controls": "agent-panel",
					title: titleWithKey("Claptrap panel", "panel"),
				})
				.on("click", Message.ClickedTogglePanel())
				.class("icon-button")
				.children(IconView(h, Icon.panel, "icon")),
		),
	);
};
