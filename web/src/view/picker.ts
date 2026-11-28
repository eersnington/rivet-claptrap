/**
 * The mascot picker: a small popover that opens from the agent's mascot. It
 * changes the shape, the colour, the accessory and the name, each at once,
 * and every option is a live mascot, so picking feels like playing with it.
 */
import { Popover } from "@effect/ui-kit";
import {
	MASCOT_ACCESSORIES,
	MASCOT_COLORS,
	MASCOT_SHAPES,
	MAX_MASCOT_NAME,
	type Mascot,
	type MascotAccessory,
} from "../../../shared/mascot.ts";
import type { FaceState } from "../mascot/face.ts";
import { swatchOf } from "../mascot/palette.ts";
import { MascotView } from "../mascot/view.ts";
import { Message } from "../message.ts";
import type { PickerPlace } from "../model.ts";
import { Icon, IconView } from "./icon.ts";
import type { H, Node } from "./shared.ts";

const ACCESSORY_LABEL: Record<MascotAccessory, string> = {
	none: "Nothing",
	sprout: "Sprout",
	antenna: "Antenna",
	bow: "Bow",
	beanie: "Beanie",
	crown: "Crown",
	halo: "Halo",
};

const Section = (h: H, label: string, children: ReadonlyArray<Node>): Node =>
	h.div.class("picker-section").children(h.p.class("picker-label").children(label), h.div.class("picker-grid").children(...children));

const PickerBody = (h: H, mascot: Mascot, face: FaceState, nameDraft: string): ReadonlyArray<Node> => [
	h.div.class("picker-head").children(
		h.div.class("picker-preview").children(MascotView(h, { mascot, face, size: "md", label: mascot.name })),
		h.div.class("picker-name").children(
			h.label.attr("for", "mascot-name").class("picker-label").children("Name"),
			h.input
				.attrs({ id: "mascot-name", maxlength: String(MAX_MASCOT_NAME), autocomplete: "off", spellcheck: "false" })
				.value(nameDraft)
				.on("input", ({ value }) => Message.UpdatedMascotName({ value }))
				.on("keydown", ({ key }) => (key === "Enter" ? Message.CommittedMascotName() : undefined), { preventDefault: true })
				.on("blur", Message.CommittedMascotName())
				.class("picker-input"),
			h.button
				.attr("type", "button")
				.on("click", Message.ClickedSurpriseMascot())
				.class("chip-button")
				.children(IconView(h, Icon.dice, "icon-sm"), h.span.children("Surprise me")),
		),
	),
	Section(
		h,
		"Shape",
		MASCOT_SHAPES.map((shape) =>
			h.button
				.key(shape)
				.attrs({ type: "button", "aria-label": shape, "aria-pressed": String(shape === mascot.shape), title: shape })
				.on("click", Message.PickedMascotShape({ shape }))
				.class("picker-option")
				.children(MascotView(h, { mascot: { ...mascot, shape, accessory: "none" }, face: "idle", size: "xs" })),
		),
	),
	Section(
		h,
		"Colour",
		MASCOT_COLORS.map((color) =>
			h.button
				.key(color)
				.attrs({ type: "button", "aria-label": color, "aria-pressed": String(color === mascot.color), title: color })
				.on("click", Message.PickedMascotColor({ color }))
				.class("picker-swatch")
				.style({ "--swatch": swatchOf(color) }),
		),
	),
	Section(
		h,
		"Wears",
		MASCOT_ACCESSORIES.map((accessory) =>
			h.button
				.key(accessory)
				.attrs({
					type: "button",
					"aria-label": ACCESSORY_LABEL[accessory],
					"aria-pressed": String(accessory === mascot.accessory),
					title: ACCESSORY_LABEL[accessory],
				})
				.on("click", Message.PickedMascotAccessory({ accessory }))
				.class("picker-option")
				.children(MascotView(h, { mascot: { ...mascot, accessory }, face: "idle", size: "xs" })),
		),
	),
];

/**
 * The picker and its trigger. `trigger` draws what opens it, from the
 * trigger builder the popover hands over.
 */
export const MascotPicker = (
	h: H,
	options: {
		readonly place: PickerPlace;
		readonly isOpen: boolean;
		readonly mascot: Mascot;
		readonly face: FaceState;
		readonly nameDraft: string;
		readonly triggerClass: string;
		readonly triggerLabel: string;
		readonly trigger: ReadonlyArray<Node>;
		readonly side: "bottom" | "left";
	},
) =>
	Popover(h, {
		key: `picker-${options.place}`,
		props: { open: options.isOpen, side: options.side, align: options.side === "left" ? "start" : "center", sideOffset: 10, collisionPadding: 12 },
		onEmit: {
			RequestedOpen: () => Message.RequestedOpenPicker({ place: options.place }),
			RequestedClose: () => Message.RequestedClosePicker(),
			Settled: () => undefined,
		},
		view: (popover) =>
			h.div.class("picker-anchor").children(
				popover
					.trigger({ element: h.button.attrs({ type: "button", "aria-label": options.triggerLabel }).class(options.triggerClass) })
					.children(...options.trigger),
				popover.portal(h.dialog)?.children(
					popover.positioner(h.div).class("picker-positioner").children(
						popover.popup(h.div).class("picker").children(
							popover.title(h.h2).class("sr-only").children(`Customize ${options.mascot.name}`),
							...PickerBody(h, options.mascot, options.face, options.nameDraft),
						),
					),
				),
			),
	});
