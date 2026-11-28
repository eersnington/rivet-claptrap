/**
 * The excerpt of an answer that the sidebar shows: its last line that has
 * text, with the Markdown marks taken out. It has no I/O.
 */
import { MAX_EXCERPT_LENGTH } from "../../shared/conversation-api.ts";

/** One line of Markdown as plain text. */
const plainLine = (line: string) =>
	line
		// Block marks: table rules, headings, quotes, list items, table pipes and code fences.
		.replace(/^[\s|:-]+$/, "")
		.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+|\|)+/, "")
		.replace(/\|\s*$/, "")
		.replace(/^\s*(?:```|~~~).*$/, "")
		.replace(/^\s*(?:[-*_]\s*){3,}$/, "")
		// Inline marks: images and links keep their text, then code, emphasis and strikethrough.
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`+([^`]*)`+/g, "$1")
		.replace(/(\*\*|\*|~~)(\S(?:.*?\S)?)\1/g, "$2")
		.replace(/(^|\W)(__|_)(\S(?:.*?\S)?)\2(?=\W|$)/g, "$1$3")
		.replace(/\s*\|\s*/g, " · ")
		.replace(/\s+/g, " ")
		.trim();

/** The excerpt of `answer`, or `undefined` when no line has text. */
export const excerptOf = (answer: string): string | undefined => {
	const lines = answer.split("\n").map(plainLine).filter((line) => line !== "");
	const last = lines.at(-1);
	if (last === undefined) return undefined;
	return last.length > MAX_EXCERPT_LENGTH ? `${last.slice(0, MAX_EXCERPT_LENGTH - 1).trimEnd()}…` : last;
};
