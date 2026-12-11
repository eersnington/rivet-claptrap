import { type Align, type Block, type Inline, inlineText, isCitationLabel, normalizeUrl } from "../markdown.ts";
import type { RunSource } from "../run-summary.ts";
import { Favicon, type H, type Node } from "./shared.ts";

interface RenderContext {
	readonly h: H;
	/** Citation number and source by normalized URL. */
	readonly citations: ReadonlyMap<string, { readonly number: number; readonly source: RunSource }>;
}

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
				return [inline.text];
			case "Strong":
				return [h.strong.children(...inlinesView(inline.children, ctx))];
			case "Em":
				return [h.em.children(...inlinesView(inline.children, ctx))];
			case "Code":
				return [h.code.class("md-code").children(inline.text)];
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

const caretNode = (h: H): Node => h.span.key("caret").attr("aria-hidden", "true").class("caret");

const blockView = (block: Block, ctx: RenderContext, showCaret: boolean): Node => {
	const { h } = ctx;
	const trailing = showCaret ? [caretNode(h)] : [];
	switch (block._tag) {
		case "Paragraph":
			return h.p.children(...inlinesView(block.inlines, ctx), ...trailing);
		case "Heading":
			return block.level <= 2
				? h.h3.class("md-h2").children(...inlinesView(block.inlines, ctx), ...trailing)
				: h.h4.class("md-h3").children(...inlinesView(block.inlines, ctx), ...trailing);
		case "List": {
			const lastItemIndex = block.items.length - 1;
			const items = block.items.map((item, itemIndex) => {
				const lastChildIndex = item.length - 1;
				return h.li.children(
					...item.map((child, childIndex) =>
						blockView(child, ctx, showCaret && itemIndex === lastItemIndex && childIndex === lastChildIndex),
					),
				);
			});
			return block.ordered
				? h.ol.class("md-list md-ol").attr("start", block.start === 1 ? undefined : String(block.start)).children(...items)
				: h.ul.class("md-list md-ul").children(...items);
		}
		case "CodeBlock":
			return h.pre
				.class("md-pre")
				.attr("data-lang", block.lang === "" ? undefined : block.lang)
				.children(h.code.children(block.text, ...trailing));
		case "Quote": {
			const lastChildIndex = block.blocks.length - 1;
			return h.blockquote
				.class("md-quote")
				.children(...block.blocks.map((child, childIndex) => blockView(child, ctx, showCaret && childIndex === lastChildIndex)));
		}
		case "Table": {
			const hasRows = block.rows.length > 0;
			const lastRowIndex = block.rows.length - 1;
			const lastHeadColumn = block.head.length - 1;
			return h.div.class("md-table-wrap").children(
				h.table.class("md-table").children(
					h.thead.children(
						h.tr.children(
							...block.head.map((cell, column) =>
								h.th
									.class(ALIGN_CLASS[block.align[column] ?? "none"])
									.children(...inlinesView(cell, ctx), ...(showCaret && !hasRows && column === lastHeadColumn ? trailing : [])),
							),
						),
					),
					h.tbody.children(
						...block.rows.map((row, rowIndex) => {
							const isCaretRow = showCaret && rowIndex === lastRowIndex;
							let caretColumn = -1;
							if (isCaretRow) {
								caretColumn = row.length - 1;
								while (caretColumn > 0 && (row[caretColumn]?.length ?? 0) === 0) caretColumn -= 1;
							}
							return h.tr.children(
								...row.map((cell, column) =>
									h.td
										.class(ALIGN_CLASS[block.align[column] ?? "none"])
										.children(...inlinesView(cell, ctx), ...(column === caretColumn ? trailing : [])),
								),
							);
						}),
					),
				),
			);
		}
		case "Rule":
			return h.hr.class("md-rule");
	}
};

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

export const AnswerBubbles = (
	h: H,
	blocks: ReadonlyArray<Block>,
	options: {
		readonly sources: ReadonlyArray<RunSource>;
		readonly caret: boolean;
	},
): ReadonlyArray<Node> => {
	const citations = new Map(options.sources.map((source, index) => [normalizeUrl(source.url), { number: index + 1, source }] as const));
	const ctx: RenderContext = { h, citations };
	const groups = bubbleGroups(blocks);
	return groups.map((group, index) => {
		const isWide = group.length === 1 && (group[0]?._tag === "Table" || group[0]?._tag === "CodeBlock");
		const isLastGroup = index === groups.length - 1;
		const lastBlockIndex = group.length - 1;
		return h.div
			.key(`bubble-${index}`)
			.class("bubble bubble-agent prose", isWide && "is-wide")
			.children(...group.map((block, blockIndex) => blockView(block, ctx, isLastGroup && options.caret && blockIndex === lastBlockIndex)));
	});
};
