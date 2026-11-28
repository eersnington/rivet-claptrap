/**
 * What floats over the page: the `?` shortcuts, generated from the keymap,
 * and the ⌘K agent switcher, which filters the sidebar's agents by title.
 */
import { Option } from "effect";
import { PaletteInput } from "../command.ts";
import { type Binding, KEY_GROUPS, KEYMAP, keysFor } from "../keys.ts";
import { Message } from "../message.ts";
import { type Model, paletteItems } from "../model.ts";
import { Icon, IconView } from "./icon.ts";
import { SettingsDialog } from "./settings.ts";
import { type H, Kbd, KbdFor, type Node } from "./shared.ts";

const Scrim = (h: H, isTop: boolean, children: ReadonlyArray<Node>): Node =>
	h.div
		.attr("data-top", String(isTop))
		.class("overlay")
		.children(
			h.div.attr("aria-hidden", "true").on("click", Message.ClickedCloseOverlay()).class("overlay-scrim"),
			...children,
		);

/**
 * The keys a binding shows. Settings can make Enter queue and ⌘ Enter send
 * now; the help then shows the swap, so it always matches the composer.
 */
const keysOf = (binding: Binding, model: Model): ReadonlyArray<string> => {
	if (model.settings.enterMode === "steer") return binding.keys;
	if (binding.action === "steer") return keysFor("queue");
	if (binding.action === "queue") return keysFor("steer");
	return binding.keys;
};

const HelpOverlay = (h: H, model: Model): Node =>
	Scrim(h, false, [
		h.div.attrs({ role: "dialog", "aria-label": "Keyboard shortcuts" }).class("overlay-card help").children(
			...KEY_GROUPS.map((group) =>
				h.section.key(group).class("help-group").children(
					h.h2.class("help-title").children(group),
					h.dl.class("help-list").children(
						...KEYMAP.filter((binding) => binding.group === group).map((binding) =>
							h.div.key(binding.action).class("help-row").children(
								h.dt.class("help-keys").children(
									...(binding.display === undefined
										? keysOf(binding, model).flatMap((spec, index) => [
												index > 0 && h.span.class("help-or").children("or"),
												Kbd(h, spec),
											])
										: [Kbd(h, binding.display)]),
								),
								h.dd.class("help-label").children(binding.label),
							),
						),
					),
				),
			),
		),
	]);

const Palette = (h: H, model: Model): Node => {
	const items = paletteItems(model);
	return Scrim(h, true, [
		h.div.attrs({ role: "dialog", "aria-label": "Switch claptrap" }).class("overlay-card palette").children(
			h.input
				.ref(PaletteInput)
				.attrs({ type: "text", placeholder: "Search claptraps…", "aria-label": "Search claptraps", autocomplete: "off", spellcheck: "false" })
				.value(model.paletteQuery)
				.on("input", ({ value }) => Message.ChangedPaletteQuery({ value }))
				.on(
					"keydown",
					({ key, ctrl, composing }) => {
						if (composing) return undefined;
						if (key === "ArrowDown" || (ctrl && key === "n")) return Message.MovedPaletteSelection({ by: 1 });
						if (key === "ArrowUp" || (ctrl && key === "p")) return Message.MovedPaletteSelection({ by: -1 });
						if (key === "Enter") return Message.ChosePaletteItem();
						return undefined;
					},
					{ preventDefault: true },
				)
				.class("palette-input"),
			h.ul.attr("role", "listbox").class("palette-list").children(
				...(items.length === 0
					? [h.li.class("palette-empty").children("No matching claptraps")]
					: items.map((item, index) =>
							h.li
								.key(item._tag === "New" ? "new" : item.key)
								.attrs({ role: "option", "aria-selected": String(index === model.paletteIndex) })
								.on("click", Message.ClickedPaletteItem({ index }))
								.class("palette-row")
								.children(
									h.span.class("palette-title").children(item._tag === "New" ? "New claptrap" : item.title),
									item._tag === "New" && KbdFor(h, "newAgent"),
								),
						)),
			),
			h.div.class("palette-foot").children(
				h.span.children(Kbd(h, "↑"), Kbd(h, "↓"), " move"),
				h.span.children(Kbd(h, "Enter"), " open"),
				h.span.children(Kbd(h, "Escape"), " close"),
			),
		),
	]);
};

/** One image over the whole page. Escape, the close button or a click outside the image closes it. */
const LightboxOverlay = (h: H, model: Model): Node =>
	Option.match(model.maybeLightbox, {
		onNone: () => null,
		onSome: ({ src, name, mime }) =>
			h.div.attrs({ role: "dialog", "aria-label": name }).class("lightbox").children(
				h.div.attr("aria-hidden", "true").on("click", Message.ClickedCloseOverlay()).class("lightbox-scrim"),
				h.div.class("lightbox-bar").children(
					h.a
						.attrs({ href: src, download: name, "aria-label": "Download", title: "Download" })
						.class("icon-button round")
						.children(IconView(h, Icon.download, "icon")),
					h.button
						.attrs({ type: "button", "aria-label": "Close", title: "Close (Esc)" })
						.on("click", Message.ClickedCloseOverlay())
						.class("icon-button round")
						.children(IconView(h, Icon.cross, "icon")),
				),
				h.img.attrs({ src, alt: name }).class("lightbox-img"),
				h.p.class("lightbox-name").children(`${name} · ${mime.replace("image/", "").toUpperCase()}`),
			),
	});

export const Overlays = (h: H, model: Model): Node => {
	switch (model.overlay) {
		case "none":
			return null;
		case "help":
			return HelpOverlay(h, model);
		case "palette":
			return Palette(h, model);
		case "lightbox":
			return LightboxOverlay(h, model);
		case "settings":
			return SettingsDialog(h, model);
	}
};
