/**
 * The home page: the next agent, already alive, waiting for its task. A
 * click plays with it, and the shuffle button meets a different one.
 */
import { Option } from "effect";
import { defaultMascot } from "../../../shared/mascot.ts";
import { MascotView } from "../mascot/view.ts";
import { Message } from "../message.ts";
import type { Model } from "../model.ts";
import { Composer, ModeHint } from "./composer.ts";
import { SidebarButtons } from "./header.ts";
import { Icon, IconView } from "./icon.ts";
import type { H, Node } from "./shared.ts";

export const Home = (h: H, model: Model): Node => {
	const mascot = defaultMascot(model.nextKey);
	return h.main.class("home").children(
		h.header.class("topbar is-bare").children(h.div.class("topbar-start").children(...SidebarButtons(h))),
		h.div.class("home-inner").children(
			h.div.class("home-mascot rise").children(
				MascotView(h, { mascot, face: model.draft.trim() === "" ? "idle" : "thinking", size: "xl", label: mascot.name }),
			),
			h.div.class("home-meet rise").style({ animationDelay: "40ms" }).children(
				h.span.children(`Meet ${mascot.name}`),
				h.button
					.attrs({ type: "button", "aria-label": "Meet another claptrap", title: "Meet another" })
					.on("click", Message.ClickedNextMascot())
					.class("icon-button round small")
					.children(IconView(h, Icon.shuffle, "icon-sm")),
			),
			h.h1.class("home-title rise").style({ animationDelay: "80ms" }).children("What should we work on?"),
			h.p.class("home-sub rise").style({ animationDelay: "120ms" }).children(
				"Your claptrap searches the web, runs code, keeps notes, asks when it needs you, and runs routines while you are away.",
			),
			h.div.class("home-composer rise").style({ animationDelay: "160ms" }).children(
				Composer(h, model, {
					placeholder: `Give ${mascot.name} a task`,
					variant: "hero",
					maybeStop: Option.none(),
					isWorking: false,
				}),
				ModeHint(h, model),
			),
		),
	);
};
