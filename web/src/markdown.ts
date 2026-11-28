/**
 * A small Markdown parser for the model's answers and thinking: headings,
 * paragraphs, nested lists, block quotes, fenced code, tables, rules, and
 * inline code, bold, italics and links. It builds a tree, never HTML, so the
 * view renders text as text.
 */

export type Inline =
	| { readonly _tag: "Text"; readonly text: string }
	| { readonly _tag: "Strong"; readonly children: ReadonlyArray<Inline> }
	| { readonly _tag: "Em"; readonly children: ReadonlyArray<Inline> }
	| { readonly _tag: "Code"; readonly text: string }
	| { readonly _tag: "Link"; readonly href: string; readonly children: ReadonlyArray<Inline> }
	| { readonly _tag: "Break" };

export type Align = "left" | "center" | "right" | "none";

export type Block =
	| { readonly _tag: "Paragraph"; readonly inlines: ReadonlyArray<Inline> }
	| { readonly _tag: "Heading"; readonly level: number; readonly inlines: ReadonlyArray<Inline> }
	| {
			readonly _tag: "List";
			readonly ordered: boolean;
			readonly start: number;
			readonly items: ReadonlyArray<ReadonlyArray<Block>>;
	  }
	| { readonly _tag: "CodeBlock"; readonly lang: string; readonly text: string }
	| { readonly _tag: "Quote"; readonly blocks: ReadonlyArray<Block> }
	| {
			readonly _tag: "Table";
			readonly align: ReadonlyArray<Align>;
			readonly head: ReadonlyArray<ReadonlyArray<Inline>>;
			readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<Inline>>>;
	  }
	| { readonly _tag: "Rule" };

// INLINE

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Finds the `)` that closes a link target, allowing one level of parentheses, as in Wikipedia titles. */
const closingParen = (text: string, from: number) => {
	let depth = 0;
	for (let index = from; index < text.length; index++) {
		const char = text[index];
		if (char === "(") depth++;
		else if (char === ")") {
			if (depth === 0) return index;
			depth--;
		} else if (char === " " || char === "\n") return -1;
	}
	return -1;
};

const pushText = (out: Array<Inline>, text: string) => {
	if (text === "") return;
	const last = out.at(-1);
	if (last?._tag === "Text") out[out.length - 1] = { _tag: "Text", text: last.text + text };
	else out.push({ _tag: "Text", text });
};

export const parseInline = (text: string): ReadonlyArray<Inline> => {
	const out: Array<Inline> = [];
	let index = 0;
	let plainFrom = 0;
	const flush = (to: number) => pushText(out, text.slice(plainFrom, to));

	while (index < text.length) {
		const char = text[index];
		const rest = text.slice(index);

		if (char === "\\" && index + 1 < text.length && /[\\`*_[\]()#|>-]/.test(text[index + 1] ?? "")) {
			flush(index);
			pushText(out, text[index + 1] ?? "");
			index += 2;
			plainFrom = index;
			continue;
		}

		if (char === "\n") {
			flush(index);
			out.push({ _tag: "Break" });
			index += 1;
			plainFrom = index;
			continue;
		}

		if (char === "`") {
			const end = text.indexOf("`", index + 1);
			if (end > index + 1) {
				flush(index);
				out.push({ _tag: "Code", text: text.slice(index + 1, end) });
				index = end + 1;
				plainFrom = index;
				continue;
			}
		}

		if (rest.startsWith("**") || rest.startsWith("__")) {
			const marker = rest.slice(0, 2);
			const end = text.indexOf(marker, index + 2);
			if (end > index + 2) {
				flush(index);
				out.push({ _tag: "Strong", children: parseInline(text.slice(index + 2, end)) });
				index = end + 2;
				plainFrom = index;
				continue;
			}
		}

		// `_` only opens emphasis at a word start, so snake_case stays text.
		if ((char === "*" || char === "_") && text[index + 1] !== " " && text[index + 1] !== char) {
			const before = text[index - 1] ?? " ";
			if (char === "*" || !/\w/.test(before)) {
				const end = text.indexOf(char, index + 1);
				if (end > index + 1 && text[end - 1] !== " " && (char === "*" || !/\w/.test(text[end + 1] ?? " "))) {
					flush(index);
					out.push({ _tag: "Em", children: parseInline(text.slice(index + 1, end)) });
					index = end + 1;
					plainFrom = index;
					continue;
				}
			}
		}

		if (char === "[") {
			const labelEnd = text.indexOf("](", index + 1);
			if (labelEnd > index && !text.slice(index + 1, labelEnd).includes("\n")) {
				const hrefEnd = closingParen(text, labelEnd + 2);
				const href = hrefEnd === -1 ? "" : text.slice(labelEnd + 2, hrefEnd).trim();
				if (SAFE_URL.test(href)) {
					flush(index);
					out.push({ _tag: "Link", href, children: parseInline(text.slice(index + 1, labelEnd)) });
					index = hrefEnd + 1;
					plainFrom = index;
					continue;
				}
			}
		}

		if (char === "h" && /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/.test(rest) && !/\w/.test(text[index - 1] ?? " ")) {
			const match = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"]/.exec(rest);
			if (match !== null) {
				flush(index);
				out.push({ _tag: "Link", href: match[0], children: [{ _tag: "Text", text: match[0] }] });
				index += match[0].length;
				plainFrom = index;
				continue;
			}
		}

		index += 1;
	}
	flush(text.length);
	return out;
};

/** The plain text of inline content, for labels and word counts. */
export const inlineText = (inlines: ReadonlyArray<Inline>): string =>
	inlines
		.map((inline) => {
			switch (inline._tag) {
				case "Text":
				case "Code":
					return inline.text;
				case "Strong":
				case "Em":
				case "Link":
					return inlineText(inline.children);
				case "Break":
					return " ";
			}
		})
		.join("");

// BLOCKS

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const isBlank = (line: string) => line.trim() === "";

const splitRow = (line: string) => {
	const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
	return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
};

const alignOf = (cell: string): Align => {
	const left = cell.startsWith(":");
	const right = cell.endsWith(":");
	if (left && right) return "center";
	if (right) return "right";
	if (left) return "left";
	return "none";
};

const startsBlock = (line: string, next: string | undefined) =>
	FENCE.test(line) ||
	HEADING.test(line) ||
	RULE.test(line) ||
	LIST_ITEM.test(line) ||
	QUOTE.test(line) ||
	(line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next));

const indentOf = (line: string) => line.length - line.trimStart().length;

const parseLines = (lines: ReadonlyArray<string>): ReadonlyArray<Block> => {
	const blocks: Array<Block> = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index] ?? "";
		const next = lines[index + 1];

		if (isBlank(line)) {
			index += 1;
			continue;
		}

		const fence = FENCE.exec(line);
		if (fence !== null) {
			const body: Array<string> = [];
			index += 1;
			while (index < lines.length && !(lines[index] ?? "").trim().startsWith(fence[1] ?? "```")) {
				body.push(lines[index] ?? "");
				index += 1;
			}
			index += 1;
			blocks.push({ _tag: "CodeBlock", lang: fence[2] ?? "", text: body.join("\n") });
			continue;
		}

		const heading = HEADING.exec(line);
		if (heading !== null) {
			blocks.push({ _tag: "Heading", level: heading[1]?.length ?? 1, inlines: parseInline(heading[2] ?? "") });
			index += 1;
			continue;
		}

		if (RULE.test(line)) {
			blocks.push({ _tag: "Rule" });
			index += 1;
			continue;
		}

		if (line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next)) {
			const head = splitRow(line);
			const align = splitRow(next).map(alignOf);
			const rows: Array<ReadonlyArray<ReadonlyArray<Inline>>> = [];
			index += 2;
			while (index < lines.length && (lines[index] ?? "").includes("|") && !isBlank(lines[index] ?? "")) {
				const cells = splitRow(lines[index] ?? "");
				rows.push(head.map((_, column) => parseInline(cells[column] ?? "")));
				index += 1;
			}
			blocks.push({ _tag: "Table", align, head: head.map(parseInline), rows });
			continue;
		}

		if (QUOTE.test(line)) {
			const body: Array<string> = [];
			while (index < lines.length && QUOTE.test(lines[index] ?? "")) {
				body.push(QUOTE.exec(lines[index] ?? "")?.[1] ?? "");
				index += 1;
			}
			blocks.push({ _tag: "Quote", blocks: parseLines(body) });
			continue;
		}

		const item = LIST_ITEM.exec(line);
		if (item !== null) {
			const baseIndent = item[1]?.length ?? 0;
			const ordered = /\d/.test(item[2] ?? "");
			const items: Array<ReadonlyArray<Block>> = [];
			let body: Array<string> = [];
			const endItem = () => {
				if (body.length > 0) items.push(parseLines(body));
				body = [];
			};

			while (index < lines.length) {
				const current = lines[index] ?? "";
				const match = LIST_ITEM.exec(current);
				if (match !== null && (match[1]?.length ?? 0) <= baseIndent + 1 && /\d/.test(match[2] ?? "") === ordered) {
					endItem();
					body.push(match[3] ?? "");
					index += 1;
					continue;
				}
				if (isBlank(current)) {
					// A blank line ends the list unless the next line still belongs to it.
					const following = lines[index + 1] ?? "";
					const continues = !isBlank(following) && (indentOf(following) > baseIndent || LIST_ITEM.test(following));
					if (!continues) break;
					body.push("");
					index += 1;
					continue;
				}
				if (indentOf(current) > baseIndent) {
					body.push(current.slice(Math.min(indentOf(current), baseIndent + 2)));
					index += 1;
					continue;
				}
				if (match !== null || startsBlock(current, lines[index + 1])) break;
				// A lazy continuation of the item's paragraph.
				body.push(current.trim());
				index += 1;
			}
			endItem();
			const start = ordered ? Number.parseInt(item[2] ?? "1", 10) : 1;
			blocks.push({ _tag: "List", ordered, start, items });
			continue;
		}

		const paragraph: Array<string> = [line.trim()];
		index += 1;
		while (index < lines.length && !isBlank(lines[index] ?? "") && !startsBlock(lines[index] ?? "", lines[index + 1])) {
			paragraph.push((lines[index] ?? "").trim());
			index += 1;
		}
		blocks.push({ _tag: "Paragraph", inlines: parseInline(paragraph.join("\n")) });
	}
	return blocks;
};

export const parseMarkdown = (text: string): ReadonlyArray<Block> => parseLines(text.replaceAll("\r\n", "\n").split("\n"));

// LINKS

const inlineLinks = (inlines: ReadonlyArray<Inline>): ReadonlyArray<{ readonly href: string; readonly label: string }> =>
	inlines.flatMap((inline) => {
		switch (inline._tag) {
			case "Link":
				return [{ href: inline.href, label: inlineText(inline.children) }];
			case "Strong":
			case "Em":
				return inlineLinks(inline.children);
			case "Text":
			case "Code":
			case "Break":
				return [];
		}
	});

const blockLinks = (block: Block): ReadonlyArray<{ readonly href: string; readonly label: string }> => {
	switch (block._tag) {
		case "Paragraph":
		case "Heading":
			return inlineLinks(block.inlines);
		case "List":
			return block.items.flatMap((item) => item.flatMap(blockLinks));
		case "Quote":
			return block.blocks.flatMap(blockLinks);
		case "Table":
			return [...block.head, ...block.rows.flat()].flatMap(inlineLinks);
		case "CodeBlock":
		case "Rule":
			return [];
	}
};

/** A link whose text is only a number, like `[2](url)`, is a citation. */
export const isCitationLabel = (label: string) => /^\s*\d{1,3}\s*$/.test(label);

/** The URLs that the text cites, in the order of their first citation. */
export const citedUrls = (blocks: ReadonlyArray<Block>): ReadonlyArray<string> => {
	const seen = new Set<string>();
	const urls: Array<string> = [];
	for (const { href, label } of blocks.flatMap(blockLinks)) {
		if (!isCitationLabel(label)) continue;
		const key = normalizeUrl(href);
		if (seen.has(key)) continue;
		seen.add(key);
		urls.push(href);
	}
	return urls;
};

/** Two spellings of one page compare equal: scheme, case of the host, escapes, spaces and a trailing slash. */
export const normalizeUrl = (url: string) => {
	try {
		const parsed = new URL(url);
		const host = parsed.host.toLowerCase().replace(/^www\./, "").replace(/^([a-z]{2,3})\.m\.wikipedia/, "$1.wikipedia");
		let path = parsed.pathname;
		try {
			path = decodeURIComponent(path);
		} catch {
			// A malformed escape keeps the raw path.
		}
		path = path.replaceAll(" ", "_").replace(/\/$/, "");
		return `${host}${path}${parsed.search}`;
	} catch {
		return url.trim();
	}
};

/** The host of a URL without `www.`, or the URL itself when it does not parse. */
export const hostOf = (url: string) => {
	try {
		return new URL(url).host.replace(/^www\./, "");
	} catch {
		return url;
	}
};
