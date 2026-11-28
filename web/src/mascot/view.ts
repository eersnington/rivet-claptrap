/**
 * A mascot in a view: a 24 by 24 canvas, scaled by CSS in whole steps, with
 * a mount that hands it to the engine. The view passes the mascot and its
 * face; when they change, the running mascot moves into the new ones instead
 * of starting over.
 */
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";
import { Mascot } from "../../../shared/mascot.ts";
import { paintStill, startMascot } from "./engine.ts";
import { FACE_LABEL, type FaceState } from "./face.ts";
import { GRID } from "./sprite.ts";

const Face = Schema.Literals([
	"idle",
	"thinking",
	"searching",
	"reading",
	"calculating",
	"writing",
	"waiting",
	"done",
	"error",
	"stopped",
	"found",
]);

/** Runs a mascot on its canvas for as long as the canvas lives. It reports nothing. */
export const AnimateMascot = Mount.makeStream(
	"AnimateMascot",
	{
		args: { mascot: Mascot, face: Face },
		paint: (node: HTMLCanvasElement, { mascot }) => paintStill(node, mascot),
	},
	(node: HTMLCanvasElement, { mascot, face }, changes) =>
		Stream.callback<never>(
			Effect.fnUntraced(function* () {
				const handle = yield* Effect.acquireRelease(
					Effect.sync(() => startMascot(node, mascot, face)),
					(running) => Effect.sync(running.stop),
				);
				yield* Stream.runForEach(changes, (next) => Effect.sync(() => handle.set(next.mascot, next.face))).pipe(
					Effect.forkScoped,
				);
			}),
		),
);

/** Sizes in CSS pixels: whole multiples of the 24 pixel grid. */
export type MascotSize = "xs" | "sm" | "md" | "lg" | "xl";

/** A live mascot. `label` names it for screen readers; leave it out when text beside it says the same. */
export const MascotView = <M>(
	h: Html.H<M>,
	options: {
		readonly mascot: Mascot;
		readonly face: FaceState;
		readonly size: MascotSize;
		readonly label?: string | undefined;
	},
) =>
	h.canvas
		.attrs({
			width: String(GRID),
			height: String(GRID),
			role: options.label === undefined ? undefined : "img",
			"aria-label": options.label === undefined ? undefined : `${options.label}, ${FACE_LABEL[options.face].toLowerCase()}`,
			"aria-hidden": options.label === undefined ? "true" : undefined,
		})
		.class("mascot", `mascot-${options.size}`)
		.onMount(AnimateMascot({ mascot: options.mascot, face: options.face }));
