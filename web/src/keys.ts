/**
 * The keymap. One table drives key handling and the `?` overlay, so the two
 * cannot drift.
 *
 * Key syntax: `"j"`, `"G"`, `"g g"` (a sequence), `"C-d"` (Ctrl), `"M-k"`
 * (⌘ on macOS, Ctrl elsewhere). Plain keys are ignored while typing in a
 * field (insert mode); Escape and ⌘ chords still fire there. Ctrl chords do
 * not, so the field keeps its own Ctrl editing keys.
 */
import type { Html, HtmlSubscription } from "@effect/ui/html";
import { Schema } from "effect";

export const KeyAction = Schema.Literals([
	"agentNext",
	"agentPrev",
	"palette",
	"sidebar",
	"newAgent",
	"help",
	"down",
	"up",
	"halfDown",
	"halfUp",
	"top",
	"bottom",
	"stop",
	"cycleModel",
	"cycleEffort",
	"rename",
	"delete",
	"settings",
	"panel",
	"insert",
	"normal",
	"steer",
	"queue",
	"choice",
	"settingsTab",
]);
export type KeyAction = typeof KeyAction.Type;

export type KeyGroup = "Navigate" | "Chat" | "Claptrap" | "Composer" | "Question" | "Settings";

export interface Binding {
	readonly action: KeyAction;
	readonly keys: ReadonlyArray<string>;
	readonly label: string;
	readonly group: KeyGroup;
	/** The key fires again while held. */
	readonly repeat?: boolean;
	/** The composer's own field handles the key, so the document listener never claims it. */
	readonly fieldOnly?: boolean;
	/** How the overlay shows the keys, when one cap per key reads badly. */
	readonly display?: string;
}

/** The keys of a claptrap's question, in the order of its choices. A written answer goes in the composer. */
export const CHOICE_KEYS = ["1", "2", "3", "4", "5"] as const;

export const KEYMAP: ReadonlyArray<Binding> = [
	{ action: "agentNext", keys: ["J"], label: "Next claptrap", group: "Navigate" },
	{ action: "agentPrev", keys: ["K"], label: "Previous claptrap", group: "Navigate" },
	{ action: "palette", keys: ["M-k"], label: "Switch claptrap", group: "Navigate" },
	{ action: "sidebar", keys: ["[", "M-b"], label: "Toggle sidebar", group: "Navigate" },
	{ action: "newAgent", keys: ["n"], label: "New claptrap", group: "Navigate" },
	{ action: "help", keys: ["?"], label: "Keyboard shortcuts", group: "Navigate" },
	{ action: "settings", keys: [","], label: "Settings", group: "Navigate" },
	{ action: "down", keys: ["j"], label: "Scroll down", group: "Chat", repeat: true },
	{ action: "up", keys: ["k"], label: "Scroll up", group: "Chat", repeat: true },
	{ action: "halfDown", keys: ["C-d"], label: "Half page down", group: "Chat", repeat: true },
	{ action: "halfUp", keys: ["C-u"], label: "Half page up", group: "Chat", repeat: true },
	{ action: "top", keys: ["g g"], label: "Top", group: "Chat" },
	{ action: "bottom", keys: ["G"], label: "Bottom", group: "Chat" },
	{ action: "stop", keys: ["."], label: "Stop the run", group: "Chat" },
	{ action: "panel", keys: ["p"], label: "Toggle the panel", group: "Claptrap" },
	{ action: "cycleModel", keys: ["m"], label: "Switch the model", group: "Claptrap" },
	{ action: "cycleEffort", keys: ["e"], label: "Raise the effort (wraps to the lowest)", group: "Claptrap" },
	{ action: "rename", keys: ["r"], label: "Rename", group: "Claptrap" },
	{ action: "delete", keys: ["d"], label: "Delete", group: "Claptrap" },
	{ action: "insert", keys: ["i", "a", "/"], label: "Type a message", group: "Composer" },
	{ action: "normal", keys: ["Escape"], label: "Leave the composer", group: "Composer" },
	{ action: "steer", keys: ["Enter"], label: "Send now, or steer the run", group: "Composer", fieldOnly: true },
	{ action: "queue", keys: ["M-Enter"], label: "Queue after the run", group: "Composer", fieldOnly: true },
	{ action: "choice", keys: CHOICE_KEYS, label: "Pick an answer", group: "Question", display: "1–5" },
	// The settings dialog reads its arrow keys itself (see `subscription.ts`), so this row only shows them.
	{ action: "settingsTab", keys: ["j", "k"], label: "Next or previous tab (or j, k)", group: "Settings", display: "↓ ↑", fieldOnly: true },
];

export const KEY_GROUPS: ReadonlyArray<KeyGroup> = ["Navigate", "Chat", "Claptrap", "Composer", "Question", "Settings"];

export const keysFor = (action: KeyAction): ReadonlyArray<string> => KEYMAP.find((binding) => binding.action === action)?.keys ?? [];

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const NAMED_CAPS: Record<string, string> = { Escape: "Esc", Enter: "Enter" };

/** The caps of one key spec: "M-k" is ["⌘", "K"], "g g" is ["g", "g"]. */
export const keyCaps = (spec: string): ReadonlyArray<string> => {
	if (spec.includes(" ")) return spec.split(" ");
	const match = /^([CM])-(.+)$/.exec(spec);
	if (match === null) return [NAMED_CAPS[spec] ?? spec];
	const [, modifier, key = ""] = match;
	const cap = NAMED_CAPS[key] ?? key.toUpperCase();
	if (modifier === "M") return [IS_MAC ? "⌘" : "Ctrl", cap];
	return ["Ctrl", cap];
};

/** The text of an action's first key, for a `title`: "New agent (N)". */
export const titleWithKey = (label: string, action: KeyAction) => {
	const first = keysFor(action)[0];
	return first === undefined ? label : `${label} (${keyCaps(first).join(" ")})`;
};

/** The specs a key event can match, most specific first. Ctrl on Linux and Windows is both `M-` and `C-`. */
const specsOf = (event: Html.KeyPayload): ReadonlyArray<string> => {
	if (event.key === "Escape") return event.ctrl || event.meta || event.alt ? [] : ["Escape"];
	if (event.key.length !== 1 || event.alt) return [];
	const key = event.key.toLowerCase();
	if (IS_MAC && event.meta && !event.ctrl) return [`M-${key}`];
	if (event.ctrl && !event.meta) return IS_MAC ? [`C-${key}`] : [`M-${key}`, `C-${key}`];
	if (event.ctrl || event.meta) return [];
	return [event.key];
};

const isChord = (spec: string) => spec.startsWith("M-") || spec.startsWith("C-");

export type KeyMatch =
	| { readonly _tag: "Action"; readonly action: KeyAction; readonly key: string }
	| { readonly _tag: "Prefix"; readonly key: string }
	| { readonly _tag: "None" };

const NONE: KeyMatch = { _tag: "None" };

/**
 * Matches a document keydown against the keymap. `pending` is the first key
 * of a sequence pressed just before, and `isActive` says whether an action
 * applies now, so a key that does nothing keeps its browser default.
 */
export const matchKey = (
	event: HtmlSubscription.GlobalPayload<Html.KeyPayload>,
	pending: string | undefined,
	isActive: (action: KeyAction, key: string) => boolean,
): KeyMatch => {
	if (event.composing || event.defaultPrevented) return NONE;
	const specs = specsOf(event);
	const typing = event.editable;
	const usable = specs.filter((spec) => !typing || spec === "Escape" || spec.startsWith("M-"));
	const candidates = pending === undefined ? usable : [...usable.map((spec) => `${pending} ${spec}`), ...usable];

	for (const candidate of candidates) {
		for (const binding of KEYMAP) {
			if (binding.fieldOnly || !binding.keys.includes(candidate)) continue;
			if (event.repeat && !binding.repeat) continue;
			if (isActive(binding.action, candidate)) return { _tag: "Action", action: binding.action, key: candidate };
		}
	}

	// A plain key that starts a sequence, such as the first "g" of "g g", waits for the next key.
	const plain = usable.find((spec) => !isChord(spec) && spec !== "Escape");
	if (plain !== undefined && !event.repeat) {
		const starts = KEYMAP.some(
			(binding) => binding.keys.some((key) => key.startsWith(`${plain} `)) && isActive(binding.action, `${plain} `),
		);
		if (starts) return { _tag: "Prefix", key: plain };
	}
	return NONE;
};
