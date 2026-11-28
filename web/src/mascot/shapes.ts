/**
 * The mascot silhouettes. Each shape is a field over body space, where `x`
 * runs across from the middle and `y` up from the ground, in sprite pixels;
 * a point is inside when the field is at most 0. Each shape also carries its
 * face: where the eyes sit, how far apart, which eye it has, and whether it
 * blushes. The shape alone should hint at a personality.
 */
import type { MascotShape } from "../../../shared/mascot.ts";

/** A resting eye. `bean` is 2 by 3, `dot` 2 by 2, `slant` a bean with its top leaning in. */
export type EyeKind = "bean" | "dot" | "slant";

export type MouthKind = "none" | "dot" | "smile";

export interface ShapeDef {
	readonly field: (x: number, y: number) => number;
	/** The body's size at rest, for squash and stretch. */
	readonly width: number;
	readonly height: number;
	/** The eyes' centre height and the distance between their centres. */
	readonly eyeY: number;
	readonly eyeGap: number;
	readonly eye: EyeKind;
	readonly mouth: MouthKind;
	readonly blush: boolean;
	/** Where the shine sits, in body space. */
	readonly shine: readonly [x: number, y: number];
	/** The top of the head above `x = 0`, where an accessory sits. */
	readonly top: number;
	/** A resting lean, for attitude: the head's offset in pixels. */
	readonly tilt: number;
}

const ellipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) =>
	((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 - 1;

const superellipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number, n: number) =>
	Math.abs((x - cx) / rx) ** n + Math.abs((y - cy) / ry) ** n - 1;

/** Everything below the ground is outside. */
const grounded = (y: number, value: number) => (y < 0 ? 1 : value);

export const SHAPES: Record<MascotShape, ShapeDef> = {
	// Calm and steady: the plain round friend.
	round: {
		field: (x, y) => grounded(y, ellipse(x, y, 0, 7.5, 8.2, 7.5)),
		width: 16,
		height: 15,
		eyeY: 8,
		eyeGap: 6,
		eye: "bean",
		mouth: "none",
		blush: false,
		shine: [-4.5, 12],
		top: 15,
		tilt: 0,
	},
	// Tall, a little cocky: leans and narrows its eyes.
	bean: {
		field: (x, y) => grounded(y, superellipse(x, y, 0, 8.5, 6.2, 8.5, 2.4)),
		width: 12,
		height: 17,
		eyeY: 10.5,
		eyeGap: 5,
		eye: "slant",
		mouth: "none",
		blush: false,
		shine: [-3, 14],
		top: 17,
		tilt: 1,
	},
	// Squat and soft: a sleepy dumpling that blushes.
	mochi: {
		field: (x, y) =>
			grounded(y, y < 4 ? superellipse(x, y, 0, 4, 9.6, 4, 4) : ellipse(x, y, 0, 4, 9.6, 6.6)),
		width: 19,
		height: 10.6,
		eyeY: 5.5,
		eyeGap: 7,
		eye: "dot",
		mouth: "dot",
		blush: true,
		shine: [-6, 8.5],
		top: 10.6,
		tilt: 0,
	},
	// A droplet with an onion top: curious and quick.
	drop: {
		field: (x, y) => {
			if (y < 0) return 1;
			const body = ellipse(x, y, 0, 6.5, 7.2, 6.5);
			if (y < 6.5 || y > 17) return body;
			const halfWidth = 7.2 * ((17 - y) / 10.5) ** 0.8;
			return Math.min(body, Math.abs(x) - halfWidth);
		},
		width: 14,
		height: 17,
		eyeY: 6.8,
		eyeGap: 6,
		eye: "bean",
		mouth: "none",
		blush: false,
		shine: [-3.5, 10.5],
		top: 17,
		tilt: 0,
	},
	// A wobbly star: excitable, always on.
	star: {
		field: (x, y) => {
			if (y < 0) return 1;
			const dx = x;
			const dy = y - 8.6;
			const angle = Math.atan2(dy, dx);
			const radius = 7.4 + 1.5 * Math.cos(5 * (angle - Math.PI / 2)) + 0.35 * Math.sin(3 * angle + 1);
			return Math.hypot(dx, dy) - radius;
		},
		width: 17,
		height: 17.5,
		eyeY: 8.6,
		eyeGap: 4.5,
		eye: "dot",
		mouth: "smile",
		blush: false,
		shine: [-3, 11.5],
		top: 17.5,
		tilt: 0,
	},
	// Bottom-heavy and kind: a pear that blushes.
	pear: {
		field: (x, y) => {
			if (y < 0) return 1;
			const bottom = ellipse(x, y, 0, 6, 7.6, 6);
			const top = ellipse(x, y, 0, 11.6, 4.6, 4.6);
			const waist = y > 6 && y < 11.6 ? Math.abs(x) - (7.6 - (y - 6) * (3 / 5.6)) : 1;
			return Math.min(bottom, top, waist);
		},
		width: 15,
		height: 16.2,
		eyeY: 7.5,
		eyeGap: 6,
		eye: "bean",
		mouth: "none",
		blush: true,
		shine: [-2.5, 13],
		top: 16.2,
		tilt: 0,
	},
	// Puffy and dreamy: a cloud that blushes.
	cloud: {
		field: (x, y) =>
			grounded(
				y,
				Math.min(
					superellipse(x, y, 0, 2.5, 9.8, 2.5, 4),
					ellipse(x, y, -5.2, 4.8, 4.8, 4.6),
					ellipse(x, y, 5.2, 4.8, 4.8, 4.6),
					ellipse(x, y, 0, 7.6, 6.2, 6.2),
					ellipse(x, y, -3.8, 9.2, 3.6, 3.6),
					ellipse(x, y, 3.6, 8.8, 3.8, 3.8),
				),
			),
		width: 19,
		height: 13.8,
		eyeY: 7,
		eyeGap: 6,
		eye: "dot",
		mouth: "none",
		blush: true,
		shine: [-4.5, 10.5],
		top: 13.8,
		tilt: 0,
	},
	// Prim and proper: a bell with a little knob.
	bell: {
		field: (x, y) => {
			if (y < 0.5) return 1;
			const knob = ellipse(x, y, 0, 16.6, 1.5, 1.5);
			if (y >= 10) return Math.min(ellipse(x, y, 0, 10, 6, 6), knob);
			return Math.min(Math.abs(x) - (6 + (10 - y) * 0.33), knob);
		},
		width: 18,
		height: 18,
		eyeY: 9,
		eyeGap: 5.5,
		eye: "bean",
		mouth: "dot",
		blush: false,
		shine: [-3, 13],
		top: 18,
		tilt: 0,
	},
	// Wide-set and unbothered: a flat river stone.
	pebble: {
		field: (x, y) => grounded(y, superellipse(x, y * (1 + 0.025 * x), 0.4, 6, 9.6, 6, 2.6)),
		width: 19,
		height: 12,
		eyeY: 6.5,
		eyeGap: 8.5,
		eye: "dot",
		mouth: "none",
		blush: false,
		shine: [-6, 9],
		top: 12,
		tilt: -1,
	},
	// Shy and a bit spooky: a ghost with a wavy hem.
	ghost: {
		field: (x, y) => {
			if (y >= 9) return ellipse(x, y, 0, 9, 7, 7);
			const hem = 1.3 * (1 + Math.cos((x * Math.PI) / 2.35)) * 0.5;
			return Math.max(Math.abs(x) - 7, hem - y);
		},
		width: 14,
		height: 16,
		eyeY: 9.5,
		eyeGap: 5,
		eye: "bean",
		mouth: "dot",
		blush: true,
		shine: [-3.5, 13],
		top: 16,
		tilt: 0,
	},
	// Round with two round nubs set wide on top: a cub, keen and friendly.
	nubs: {
		field: (x, y) =>
			grounded(y, Math.min(ellipse(x, y, 0, 6.8, 8.2, 6.8), ellipse(x, y, -6.2, 11.4, 2.4, 2.4), ellipse(x, y, 6.2, 11.4, 2.4, 2.4))),
		width: 16,
		height: 15.4,
		eyeY: 7.5,
		eyeGap: 6,
		eye: "bean",
		mouth: "dot",
		blush: true,
		shine: [-4, 11],
		top: 14,
		tilt: 0,
	},
	// Two stacked blobs: thoughtful, with its eyes up top.
	peanut: {
		field: (x, y) => {
			if (y < 0) return 1;
			const waist = y > 5 && y < 12.5 ? Math.abs(x) - 3.8 : 1;
			return Math.min(ellipse(x, y, 0, 5, 6.6, 5.2), ellipse(x, y, 0, 12.6, 5.2, 4.7), waist);
		},
		width: 13.2,
		height: 17.3,
		eyeY: 12.5,
		eyeGap: 4.5,
		eye: "dot",
		mouth: "none",
		blush: false,
		shine: [-2.5, 15],
		top: 17.3,
		tilt: 0,
	},
};
