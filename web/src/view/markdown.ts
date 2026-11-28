/**
 * Renders parsed Markdown. A link whose text is a number becomes a citation
 * pill that previews its source on hover. With `reveal`, each word fades in
 * once, in order; CSS runs the whole animation, so the model holds no timer.
 */
import { type Align, type Block, type Inline, inlineText, isCitationLabel, normalizeUrl } from "../markdown.ts";
import type { RunSource } from "../run-summary.ts";
import { Favicon, type H, type Node } from "./shared.ts";

/** The reveal takes about this long, however long the answer is. */
const REVEAL_MS = 660;
const MAX_WORD_STEP_MS = 28;

interface RenderContext {
	readonly h: H;
	/** Citation number and source by normalized URL. */
	readonly citations: ReadonlyMap<string, { readonly number: number; readonly source: RunSource }>;
	/** Set while the answer reveals. `next` counts the words rendered so far. */
	readonly reveal: { next: number; readonly stepMs: number } | undefined;
}

const textView = (text: string, ctx: RenderContext): ReadonlyArray<Node> => {
	const reveal = ctx.reveal;
	if (reveal === undefined) return [text];
	return text.split(/(\s+)/).map((part) => {
		if (part === "" || /^\s+$/.test(part)) return part;
		const delay = Math.round(reveal.next * reveal.stepMs);
		reveal.next += 1;
		return ctx.h.span.class("w").style({ animationDelay: `${delay}ms` }).children(part);
	});
};

const citationView = (href: string, ctx: RenderContext): Node | undefined => {
	const citation = ctx.citations.get(normalizeUrl(href));
	if (citation === undefined) return undefined;
	const { h } = ctx;
	const { number, source } = citation;
	return h.span.class("cite").children(
		h.a
			.attrs({ href: source.url, target: "_blank", rel: "noreferrer", "aria-label": `Source ${number}: ${source.title}` })
			.class("cite-pill")
			.children(String(number)),
		h.span
			.attr("role", "tooltip")
			.class("cite-card")
			.children(
				h.span.class("cite-card-host").children(Favicon(h, source.host), source.host.replace(/^www\./, "")),
				h.span.class("cite-card-title").children(source.title),
				source.excerpt !== "" && h.span.class("cite-card-text").children(source.excerpt),
			),
	);
};

const inlinesView = (inlines: ReadonlyArray<Inline>, ctx: RenderContext): ReadonlyArray<Node> =>
	inlines.flatMap((inline): ReadonlyArray<Node> => {
		const { h } = ctx;
		switch (inline._tag) {
			case "Text":
				return textView(inline.text, ctx);
			case "Strong":
				return [h.strong.children(...inlinesView(inline.children, ctx))];
			case "Em":
				return [h.em.children(...inlinesView(inline.children, ctx))];
			case "Code":
				return [h.code.class("md-code").children(...textView(inline.text, ctx))];
			case "Break":
				return [h.br];
			case "Link": {
				if (isCitationLabel(inlineText(inline.children))) {
					const pill = citationView(inline.href, ctx);
					if (pill !== undefined) return [pill];
				}
				return [
					h.a
						.attrs({ href: inline.href, target: "_blank", rel: "noreferrer" })
						.class("md-link")
						.children(...inlinesView(inline.children, ctx)),
				];
			}
		}
	});

const ALIGN_CLASS: Record<Align, string> = { left: "text-left", center: "text-center", right: "text-right", none: "" };

const blockView = (block: Block, ctx: RenderContext): Node => {
	const { h } = ctx;
	switch (block._tag) {
		case "Paragraph":
			return h.p.children(...inlinesView(block.inlines, ctx));
		case "Heading":
			return block.level <= 2
				? h.h3.class("md-h2").children(...inlinesView(block.inlines, ctx))
				: h.h4.class("md-h3").children(...inlinesView(block.inlines, ctx));
		case "List": {
			const items = block.items.map((item) => h.li.children(...item.map((child) => blockView(child, ctx))));
			return block.ordered
				? h.ol.class("md-list md-ol").attr("start", block.start === 1 ? undefined : String(block.start)).children(...items)
				: h.ul.class("md-list md-ul").children(...items);
		}
		case "CodeBlock":
			return h.pre
				.class("md-pre")
				.attr("data-lang", block.lang === "" ? undefined : block.lang)
				.children(h.code.children(block.text));
		case "Quote":
			return h.blockquote.class("md-quote").children(...block.blocks.map((child) => blockView(child, ctx)));
		case "Table":
			return h.div.class("md-table-wrap").children(
				h.table.class("md-table").children(
					h.thead.children(
						h.tr.children(
							...block.head.map((cell, column) =>
								h.th.class(ALIGN_CLASS[block.align[column] ?? "none"]).children(...inlinesView(cell, ctx)),
							),
						),
					),
					h.tbody.children(
						...block.rows.map((row) =>
							h.tr.children(
								...row.map((cell, column) =>
									h.td.class(ALIGN_CLASS[block.align[column] ?? "none"]).children(...inlinesView(cell, ctx)),
								),
							),
						),
					),
				),
			);
		case "Rule":
			return h.hr.class("md-rule");
	}
};

const countWords = (text: string) => text.split(/\s+/).filter((word) => word !== "").length;

/**
 * Splits an answer into bubbles: a short run of paragraphs shares one, and a
 * table, a code block, a heading's section or a long list starts its own. An
 * agent then speaks in a few short bubbles instead of one wall.
 */
export const bubbleGroups = (blocks: ReadonlyArray<Block>): ReadonlyArray<ReadonlyArray<Block>> => {
	const groups: Array<Array<Block>> = [];
	let current: Array<Block> = [];
	const flush = () => {
		if (current.length > 0) groups.push(current);
		current = [];
	};
	for (const block of blocks) {
		const standsAlone = block._tag === "Table" || block._tag === "CodeBlock" || block._tag === "Rule";
		if (standsAlone || block._tag === "Heading") flush();
		if (block._tag === "Rule") continue;
		current.push(block);
		if (standsAlone || current.filter((item) => item._tag === "Paragraph").length >= 2) flush();
	}
	flush();
	return groups;
};

/**
 * Renders the answer as bubbles. `sources` numbers the citations. `reveal`
 * fades the words in; `caret` ends the last bubble with a blinking caret
 * while it streams.
 */
export const AnswerBubbles = (
	h: H,
	blocks: ReadonlyArray<Block>,
	options: {
		readonly sources: ReadonlyArray<RunSource>;
		readonly reveal?: { readonly text: string } | undefined;
		readonly caret: boolean;
	},
): ReadonlyArray<Node> => {
	const citations = new Map(options.sources.map((source, index) => [normalizeUrl(source.url), { number: index + 1, source }] as const));
	const reveal =
		options.reveal === undefined
			? undefined
			: { next: 0, stepMs: Math.min(MAX_WORD_STEP_MS, REVEAL_MS / Math.max(1, countWords(options.reveal.text))) };
	const ctx: RenderContext = { h, citations, reveal };
	const groups = bubbleGroups(blocks);
	return groups.map((group, index) => {
		const isTable = group.length === 1 && (group[0]?._tag === "Table" || group[0]?._tag === "CodeBlock");
		const isLast = index === groups.length - 1;
		return h.div
			.key(`bubble-${index}`)
			.class("bubble bubble-agent prose", isTable && "is-wide")
			.children(...group.map((block) => blockView(block, ctx)), isLast && options.caret && h.span.attr("aria-hidden", "true").class("caret"));
	});
};
