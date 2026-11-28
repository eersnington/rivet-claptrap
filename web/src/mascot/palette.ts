/**
 * The mascots' colours. Each colour is a hand-tuned ramp, not a hue shift:
 * the shade leans warmer or cooler than the base the way paint does, and the
 * light and highlight steps keep their saturation, so a mascot pops on the
 * dark UI and still reads on the light one.
 */
import type { MascotColor } from "../../../shared/mascot.ts";

export interface Ramp {
	/** The deepest step, for the far edge of a squashed body and accessory outlines. */
	readonly deep: string;
	/** The shade band along the bottom and right of the body. */
	readonly shade: string;
	readonly base: string;
	/** The rim along the top and left of the body. */
	readonly light: string;
	/** The one or two pixels of shine. */
	readonly highlight: string;
	/** The cheeks, when the shape has them. */
	readonly blush: string;
}

export const RAMPS: Record<MascotColor, Ramp> = {
	coral: { deep: "#8f1f35", shade: "#d93a4c", base: "#ff5f5a", light: "#ff8b78", highlight: "#ffd6c8", blush: "#b8203c" },
	tangerine: { deep: "#913a0a", shade: "#e2641a", base: "#ff8a2b", light: "#ffae5f", highlight: "#ffe3bd", blush: "#e0413b" },
	sun: { deep: "#8f5600", shade: "#e39b00", base: "#ffc81f", light: "#ffdf66", highlight: "#fff7cc", blush: "#ff8a4c" },
	lime: { deep: "#40660a", shade: "#86bb14", base: "#b3e533", light: "#d2f56e", highlight: "#f3ffcc", blush: "#ff8a6b" },
	leaf: { deep: "#16592b", shade: "#279c48", base: "#3fcc62", light: "#79e38f", highlight: "#d4f9da", blush: "#ff7d8c" },
	mint: { deep: "#0a5c4e", shade: "#18ad8c", base: "#38deb3", light: "#7ef0d1", highlight: "#d9fff3", blush: "#ff8aa5" },
	teal: { deep: "#094b5e", shade: "#10889e", base: "#1cb6ca", light: "#5dd7e4", highlight: "#cff8fc", blush: "#ff8aa5" },
	sky: { deep: "#0d4880", shade: "#1c82d6", base: "#38a8ff", light: "#80c9ff", highlight: "#d9f0ff", blush: "#ff8ab8" },
	cobalt: { deep: "#1a2788", shade: "#2c49de", base: "#4b69ff", light: "#8698ff", highlight: "#dde1ff", blush: "#ff86c0" },
	iris: { deep: "#38238e", shade: "#5d44df", base: "#7b63ff", light: "#a698ff", highlight: "#e6e0ff", blush: "#ff86c6" },
	grape: { deep: "#511b7d", shade: "#8636d0", base: "#a653f7", light: "#c78dff", highlight: "#f0e0ff", blush: "#ff7fc8" },
	orchid: { deep: "#781a72", shade: "#c038bb", base: "#e35ddf", light: "#f396ef", highlight: "#fde0fb", blush: "#ff6fa1" },
	bubblegum: { deep: "#8c1c52", shade: "#d93a84", base: "#ff5fa6", light: "#ff94c5", highlight: "#ffe0ee", blush: "#d42a6c" },
	snow: { deep: "#565c6b", shade: "#aab0be", base: "#e2e6ee", light: "#f4f6fa", highlight: "#ffffff", blush: "#ff98b2" },
};

/** The ink of eyes, brows and mouths. */
export const INK = "#16161d";

/** The swatch a colour picker shows: the ramp's base. */
export const swatchOf = (color: MascotColor) => RAMPS[color].base;

/** Colours of the marks around a mascot (sparkles, a "z", a "!", a sweat drop), per theme. */
export interface MarkColors {
	readonly sparkle: string;
	readonly tick: string;
	readonly z: string;
	readonly bang: string;
	readonly sweat: string;
	readonly sweatShine: string;
	readonly dizzy: string;
}

export const MARKS: Record<"dark" | "light", MarkColors> = {
	dark: {
		sparkle: "#fff0a3",
		tick: "#f4f4f6",
		z: "#c8d2ff",
		bang: "#ffd23f",
		sweat: "#7cc8ff",
		sweatShine: "#e3f4ff",
		dizzy: "#fff0a3",
	},
	light: {
		sparkle: "#e2a200",
		tick: "#3b3b45",
		z: "#5865c8",
		bang: "#ea6a10",
		sweat: "#2f9cf0",
		sweatShine: "#d6efff",
		dizzy: "#e2a200",
	},
};

/** `#rrggbb` as a little-endian RGBA word for a `Uint32Array` over `ImageData`, with `alpha` from 0 to 1. */
export const rgbaWord = (hex: string, alpha = 1) => {
	const value = Number.parseInt(hex.slice(1), 16);
	const r = (value >> 16) & 255;
	const g = (value >> 8) & 255;
	const b = value & 255;
	const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
	return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
};
