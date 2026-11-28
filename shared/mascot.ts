/**
 * An agent's mascot: a small pixel creature with a shape, a colour, an
 * accessory and a name. Each agent gets one at random when its chat is made,
 * derived from the chat key, so every page draws the same creature before
 * the server answers. A choice the user makes in the picker is saved with
 * the conversation and wins over the default.
 */
import { Schema } from "effect";

export const MascotShape = Schema.Literals([
	"round",
	"bean",
	"mochi",
	"drop",
	"star",
	"pear",
	"cloud",
	"bell",
	"pebble",
	"ghost",
	"nubs",
	"peanut",
]);
export type MascotShape = typeof MascotShape.Type;

export const MascotColor = Schema.Literals([
	"coral",
	"tangerine",
	"sun",
	"lime",
	"leaf",
	"mint",
	"teal",
	"sky",
	"cobalt",
	"iris",
	"grape",
	"orchid",
	"bubblegum",
	"snow",
]);
export type MascotColor = typeof MascotColor.Type;

export const MascotAccessory = Schema.Literals(["none", "sprout", "antenna", "bow", "beanie", "crown", "halo"]);
export type MascotAccessory = typeof MascotAccessory.Type;

/** A name is short, so it fits under a mascot in the sidebar. */
export const MAX_MASCOT_NAME = 18;

export const MascotName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_MASCOT_NAME));

export const Mascot = Schema.Struct({
	shape: MascotShape,
	color: MascotColor,
	accessory: MascotAccessory,
	name: MascotName,
});
export type Mascot = typeof Mascot.Type;

export const MASCOT_SHAPES = MascotShape.literals;
export const MASCOT_COLORS = MascotColor.literals;
export const MASCOT_ACCESSORIES = MascotAccessory.literals;

/** Original short names, easy to say and to tell apart. */
export const MASCOT_NAMES = [
	"Pim",
	"Moss",
	"Juno",
	"Tali",
	"Bram",
	"Nori",
	"Quill",
	"Sable",
	"Odo",
	"Fig",
	"Wren",
	"Kit",
	"Lumi",
	"Bo",
	"Pip",
	"Tuck",
	"Mira",
	"Ozzy",
	"Fen",
	"Rue",
	"Dot",
	"Zola",
	"Hobb",
	"Inka",
	"Remy",
	"Suki",
	"Tov",
	"Yuna",
	"Coby",
	"Elm",
	"Gus",
	"Ivo",
] as const;

/** A 32-bit FNV-1a hash of `text`, mixed with `salt`, so each part of a mascot picks on its own. */
const hashOf = (text: string, salt: number) => {
	let value = 2166136261 ^ salt;
	for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
	return value >>> 0;
};

const pick = <A>(items: ReadonlyArray<A>, key: string, salt: number): A => items[hashOf(key, salt) % items.length]!;

/** The mascot a chat gets before anyone picks one. Most mascots wear nothing. */
export const defaultMascot = (chatKey: string): Mascot => ({
	shape: pick(MASCOT_SHAPES, chatKey, 1),
	color: pick(MASCOT_COLORS, chatKey, 2),
	accessory: hashOf(chatKey, 3) % 3 === 0 ? pick(MASCOT_ACCESSORIES.slice(1), chatKey, 4) : "none",
	name: pick(MASCOT_NAMES, chatKey, 5),
});
