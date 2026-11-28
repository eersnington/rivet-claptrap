/**
 * Draws one frame of a mascot into a 24 by 24 pixel buffer, from a pose:
 * the body's size, lean and lift in whole pixels, the face, the accessory
 * and the marks around it. Everything lands on whole pixels, so motion never
 * shimmers. The body mask is cached by its size and lean, since most frames
 * repeat one.
 */
import type { MascotAccessory, MascotColor, MascotShape } from "../../../shared/mascot.ts";
import { INK, type MarkColors, RAMPS, type Ramp, rgbaWord } from "./palette.ts";
import { type EyeKind, type MouthKind, SHAPES, type ShapeDef } from "./shapes.ts";

export const GRID = 24;

/** Body space `y = 0` is the bottom edge of the sprite. */
const GROUND = GRID;
const CENTER_X = GRID / 2;

/** How the eyes look. `open` is the shape's own eye; the rest replace it. */
export type EyeLook = "open" | "happy" | "content" | "closed" | "dizzy" | "wide";

export type BrowLook = "none" | "worried" | "cross";

export type MouthLook = MouthKind | "o" | "frown" | "flat" | "grin";

export type GlyphName = "sparkle" | "twinkle" | "z" | "bang" | "sweat" | "tick" | "dot";

/** A small mark around the mascot, in sprite pixels from its top left corner. */
export interface Mark {
	readonly glyph: GlyphName;
	readonly x: number;
	readonly y: number;
	readonly color: keyof MarkColors;
	readonly alpha: number;
}

export interface Pose {
	readonly shape: MascotShape;
	readonly color: MascotColor;
	readonly accessory: MascotAccessory;
	/** The body's size in whole pixels. */
	readonly width: number;
	readonly height: number;
	/** How far the top of the body leans, in whole pixels; positive leans right. */
	readonly shear: number;
	/** How far the body is off the ground, in whole pixels. */
	readonly lift: number;
	readonly eyes: EyeLook;
	/** Rows of an `open` eye that show, from the bottom; 0 is a closed line. */
	readonly openRows: number;
	/** Where the face looks, in whole pixels; positive `y` looks down. */
	readonly gazeX: number;
	readonly gazeY: number;
	readonly brows: BrowLook;
	readonly mouth: MouthLook;
	readonly blush: boolean;
	readonly marks: ReadonlyArray<Mark>;
}

// MASK

const masks = new Map<string, Uint8Array>();
const MAX_MASKS = 600;

/** The body at rest on the ground: 1 inside, 0 outside. */
const maskOf = (shapeName: MascotShape, width: number, height: number, shear: number): Uint8Array => {
	const key = `${shapeName}|${width}|${height}|${shear}`;
	const cached = masks.get(key);
	if (cached !== undefined) return cached;
	const shape = SHAPES[shapeName];
	const scaleX = width / shape.width;
	const scaleY = height / shape.height;
	const mask = new Uint8Array(GRID * GRID);
	for (let gy = 0; gy < GRID; gy++) {
		const by = (GROUND - (gy + 0.5)) / scaleY;
		const lean = shear * Math.max(0, Math.min(1, by / shape.height));
		for (let gx = 0; gx < GRID; gx++) {
			const bx = (gx + 0.5 - CENTER_X - lean) / scaleX;
			if (shape.field(bx, by) <= 0) mask[gy * GRID + gx] = 1;
		}
	}
	if (masks.size >= MAX_MASKS) masks.delete(masks.keys().next().value!);
	masks.set(key, mask);
	return mask;
};

// GLYPHS

/** Pixel art as rows of characters; `.` is empty and each other letter names a colour of the caller's. */
type Art = ReadonlyArray<string>;

const GLYPHS: Record<GlyphName, Art> = {
	dot: ["#"],
	sparkle: [".#.", "###", ".#."],
	twinkle: ["#"],
	z: ["###", "..#", ".#.", "###"],
	bang: ["##", "##", "##", "..", "##"],
	sweat: [".d", "hd", "dd"],
	tick: ["#", "#"],
};

const EYES: Record<EyeKind, { readonly left: Art; readonly right: Art }> = {
	bean: { left: ["##", "##", "##"], right: ["##", "##", "##"] },
	dot: { left: ["##", "##"], right: ["##", "##"] },
	slant: { left: [".#", "##", "##"], right: ["#.", "##", "##"] },
};

const LOOKS: Record<Exclude<EyeLook, "open">, Art> = {
	happy: [".#.", "#.#"],
	content: ["#.#", ".#."],
	closed: ["###"],
	dizzy: ["#.#", ".#.", "#.#"],
	wide: ["h##", "###", "###"],
};

const MOUTHS: Record<Exclude<MouthLook, "none">, Art> = {
	dot: ["#"],
	smile: ["#..#", ".##."],
	grin: ["#...#", ".###."],
	o: ["##", "##"],
	frown: [".##.", "#..#"],
	flat: ["##"],
};

// BUFFER

/** One frame: 24 by 24 RGBA words, ready for `ImageData`. */
export type Frame = Uint32Array;

const put = (frame: Frame, x: number, y: number, word: number) => {
	if (x < 0 || y < 0 || x >= GRID || y >= GRID) return;
	frame[y * GRID + x] = word;
};

/** Blends `word` over the pixel, for marks that fade. */
const blend = (frame: Frame, x: number, y: number, hex: string, alpha: number) => {
	if (alpha <= 0.02) return;
	if (alpha >= 0.98) return put(frame, x, y, rgbaWord(hex));
	if (x < 0 || y < 0 || x >= GRID || y >= GRID) return;
	const under = frame[y * GRID + x]!;
	const underAlpha = (under >>> 24) / 255;
	if (underAlpha === 0) return put(frame, x, y, rgbaWord(hex, alpha));
	const value = Number.parseInt(hex.slice(1), 16);
	const mix = (shift: number, channel: number) => Math.round(((under >>> shift) & 255) * (1 - alpha) + channel * alpha);
	const r = mix(0, (value >> 16) & 255);
	const g = mix(8, (value >> 8) & 255);
	const b = mix(16, value & 255);
	frame[y * GRID + x] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
};

const drawArt = (
	frame: Frame,
	art: Art,
	left: number,
	top: number,
	colorOf: (char: string) => string | undefined,
	alpha = 1,
) => {
	for (let row = 0; row < art.length; row++) {
		const line = art[row]!;
		for (let col = 0; col < line.length; col++) {
			const color = colorOf(line[col]!);
			if (color !== undefined) blend(frame, left + col, top + row, color, alpha);
		}
	}
};

const widthOf = (art: Art) => Math.max(...art.map((line) => line.length));

// BODY

const paintBody = (frame: Frame, mask: Uint8Array, lift: number, ramp: Ramp, shape: ShapeDef, pose: Pose) => {
	const inside = (x: number, y: number) => {
		const ly = y + lift;
		if (x < 0 || x >= GRID || ly < 0 || ly >= GRID) return false;
		return mask[ly * GRID + x] === 1;
	};
	const words = {
		deep: rgbaWord(ramp.deep),
		shade: rgbaWord(ramp.shade),
		base: rgbaWord(ramp.base),
		light: rgbaWord(ramp.light),
		highlight: rgbaWord(ramp.highlight),
	};
	const scaleX = pose.width / shape.width;
	const scaleY = pose.height / shape.height;
	const lean = pose.shear * Math.max(0, Math.min(1, shape.shine[1] / shape.height));
	const shineX = Math.floor(CENTER_X + lean + shape.shine[0] * scaleX);
	const shineY = Math.floor(GROUND - lift - shape.shine[1] * scaleY);

	for (let y = 0; y < GRID; y++) {
		for (let x = 0; x < GRID; x++) {
			if (!inside(x, y)) continue;
			const below = !inside(x, y + 1);
			const right = !inside(x + 1, y);
			const above = !inside(x, y - 1);
			const left = !inside(x - 1, y);
			let word = words.base;
			if (below && right) word = words.deep;
			else if (below || right || !inside(x + 1, y + 1)) word = words.shade;
			else if ((above || left) && x <= CENTER_X + 1) word = words.light;
			else if ((x === shineX || x === shineX + 1) && y === shineY) word = words.highlight;
			put(frame, x, y, word);
		}
	}
};

// ACCESSORIES

/** Cool bodies wear a warm cap, and warm bodies a cool one. */
const WARM: ReadonlyArray<MascotColor> = ["coral", "tangerine", "sun", "bubblegum", "orchid", "lime"];

const SUN = RAMPS.sun;
const LEAF = RAMPS.leaf;

const paintAccessory = (frame: Frame, pose: Pose, mask: Uint8Array, shape: ShapeDef) => {
	const ramp = RAMPS[pose.color];
	const scaleY = pose.height / shape.height;
	const topX = Math.round(CENTER_X + pose.shear);
	// The first row above the head.
	const topY = Math.round(GROUND - pose.lift - shape.top * scaleY) - 1;
	switch (pose.accessory) {
		case "none":
			return;
		case "sprout":
			return drawArt(frame, ["...ll", "ll.lL", "lLs..", "..s.."], topX - 2, topY - 3, (char) =>
				char === "l" ? LEAF.light : char === "L" || char === "s" ? LEAF.shade : undefined,
			);
		case "antenna":
			return drawArt(frame, [".hb", ".bB", ".s.", ".s."], topX - 1, topY - 3, (char) =>
				char === "h" ? SUN.highlight : char === "b" ? SUN.base : char === "B" ? SUN.shade : char === "s" ? ramp.deep : undefined,
			);
		case "bow": {
			const bow = WARM.includes(pose.color) ? RAMPS.sky : RAMPS.bubblegum;
			return drawArt(frame, ["pp.pp", "pPkPp", "p...p"], topX + 1, topY - 1, (char) =>
				char === "p" ? bow.base : char === "P" ? bow.light : char === "k" ? bow.deep : undefined,
			);
		}
		case "crown":
			return drawArt(frame, ["y.y.y", "yyRyy", "YYYYY"], topX - 2, topY - 2, (char) =>
				char === "y" ? SUN.base : char === "Y" ? SUN.shade : char === "R" ? RAMPS.coral.base : undefined,
			);
		case "halo":
			return drawArt(frame, [".hhhhh.", "h.....h", ".hhhhh."], topX - 3, topY - 3, (char) =>
				char === "h" ? SUN.light : undefined,
			);
		case "beanie": {
			const cap = WARM.includes(pose.color) ? RAMPS.cobalt : RAMPS.coral;
			const capRows = Math.max(3, Math.round(4 * scaleY));
			const headTop = topY + 1;
			for (let y = headTop; y < headTop + capRows; y++) {
				for (let x = 0; x < GRID; x++) {
					const ly = y + pose.lift;
					if (ly < 0 || ly >= GRID || mask[ly * GRID + x] !== 1) continue;
					const isBrim = y === headTop + capRows - 1;
					put(frame, x, y, rgbaWord(isBrim ? cap.light : x > topX + 2 ? cap.shade : cap.base));
				}
			}
			return drawArt(frame, ["pp", "pp"], topX - 1, headTop - 2, (char) => (char === "p" ? cap.highlight : undefined));
		}
	}
};

// FACE

const paintFace = (frame: Frame, pose: Pose, shape: ShapeDef, mask: Uint8Array) => {
	const scaleX = pose.width / shape.width;
	const scaleY = pose.height / shape.height;
	const eyeY = GROUND - pose.lift - shape.eyeY * scaleY + pose.gazeY;
	const lean = pose.shear * Math.max(0, Math.min(1, shape.eyeY / shape.height));
	const half = (shape.eyeGap * scaleX) / 2;
	const leftX = CENTER_X + lean + pose.gazeX - half;
	const rightX = CENTER_X + lean + pose.gazeX + half;
	const ink = (char: string) => (char === "." ? undefined : char === "h" ? "#ffffff" : INK);

	const eyeArt =
		pose.eyes === "open"
			? (() => {
					const { left, right } = EYES[shape.eye];
					const rows = Math.max(0, Math.min(left.length, pose.openRows));
					if (rows === 0) {
						const line = "#".repeat(Math.max(2, widthOf(left)));
						return { left: [line], right: [line], bottomAligned: true };
					}
					return { left: left.slice(left.length - rows), right: right.slice(right.length - rows), bottomAligned: true };
				})()
			: { left: LOOKS[pose.eyes], right: LOOKS[pose.eyes], bottomAligned: false };

	// An `open` eye shrinks from the top, so its bottom stays where the full eye's is.
	const fullHeight = EYES[shape.eye].left.length;
	const eyeTop = (art: Art) =>
		eyeArt.bottomAligned ? Math.round(eyeY - fullHeight / 2) + (fullHeight - art.length) : Math.round(eyeY - art.length / 2);
	const leftCol = Math.round(leftX - widthOf(eyeArt.left) / 2);
	const rightCol = Math.round(rightX - widthOf(eyeArt.right) / 2);
	const leftTop = eyeTop(eyeArt.left);
	const rightTop = eyeTop(eyeArt.right);
	drawArt(frame, eyeArt.left, leftCol, leftTop, ink);
	drawArt(frame, eyeArt.right, rightCol, rightTop, ink);

	const fullTop = Math.round(eyeY - fullHeight / 2);
	const leftWidth = widthOf(EYES[shape.eye].left);
	const leftEyeCol = Math.round(leftX - leftWidth / 2);
	const rightEyeCol = Math.round(rightX - leftWidth / 2);
	if (pose.brows === "worried") {
		drawArt(frame, ["#.", ".#"].reverse(), leftEyeCol, fullTop - 3, ink);
		drawArt(frame, ["#.", ".#"], rightEyeCol, fullTop - 3, ink);
	} else if (pose.brows === "cross") {
		drawArt(frame, ["#.", ".#"], leftEyeCol, fullTop - 3, ink);
		drawArt(frame, [".#", "#."], rightEyeCol, fullTop - 3, ink);
	}

	if (pose.blush) {
		const ramp = RAMPS[pose.color];
		const cheekY = fullTop + fullHeight;
		// Cheeks stay on the body, even when the face turns to its edge.
		const onBody = (x: number, y: number) => {
			const row = y + pose.lift;
			return x >= 0 && x < GRID && row >= 0 && row < GRID && mask[row * GRID + x] === 1;
		};
		for (const left of [leftEyeCol - 1, rightEyeCol + leftWidth - 1]) {
			for (const x of [left, left + 1]) if (onBody(x, cheekY)) blend(frame, x, cheekY, ramp.blush, 0.9);
		}
	}

	if (pose.mouth !== "none") {
		const art = MOUTHS[pose.mouth];
		const mouthX = Math.round(CENTER_X + lean + pose.gazeX - widthOf(art) / 2);
		drawArt(frame, art, mouthX, fullTop + fullHeight + 1, ink);
	}
};

// MARKS

const paintMarks = (frame: Frame, marks: ReadonlyArray<Mark>, colors: MarkColors) => {
	for (const mark of marks) {
		const art = GLYPHS[mark.glyph];
		const color = colors[mark.color];
		drawArt(
			frame,
			art,
			Math.round(mark.x),
			Math.round(mark.y),
			(char) => (char === "." ? undefined : char === "h" ? colors.sweatShine : color),
			mark.alpha,
		);
	}
};

/** Draws `pose` into `frame`, which it clears first. */
export const renderPose = (frame: Frame, pose: Pose, marks: MarkColors) => {
	frame.fill(0);
	const shape = SHAPES[pose.shape];
	const mask = maskOf(pose.shape, pose.width, pose.height, pose.shear);
	paintBody(frame, mask, pose.lift, RAMPS[pose.color], shape, pose);
	paintFace(frame, pose, shape, mask);
	paintAccessory(frame, pose, mask, shape);
	paintMarks(frame, pose.marks, marks);
};

/** A mascot standing still with its resting face, for a first paint and for reduced motion. */
export const restingPose = (shape: MascotShape, color: MascotColor, accessory: MascotAccessory): Pose => {
	const def = SHAPES[shape];
	return {
		shape,
		color,
		accessory,
		width: Math.round(def.width),
		height: Math.round(def.height),
		shear: def.tilt,
		lift: 0,
		eyes: "open",
		openRows: 3,
		gazeX: 0,
		gazeY: 0,
		brows: "none",
		mouth: def.mouth,
		blush: def.blush,
		marks: [],
	};
};
