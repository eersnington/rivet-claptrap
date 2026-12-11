import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { Effect, Option, Schema } from "effect";
import { scrollChatToEnd } from "./command.ts";
import { inlineText, parseMarkdown } from "./markdown.ts";
import { Message } from "./message.ts";
import type { LiveCall, RunView } from "./model.ts";
import { summarizeRun } from "./run-summary.ts";
import { attachDomFollow, initialFollowState, transitionFollowState } from "./scroll-follow.ts";
import { AnswerBubbles, bubbleGroups } from "./view/markdown.ts";

describe("streaming markdown", () => {
	it("holds incomplete table openings out of the preceding prose bubble until the divider completes", () => {
		const intro = "I can help with several tasks.\n\n";
		const partialHeader = parseMarkdown(`${intro}| Capability |`, { streaming: true });
		assert.deepEqual(
			partialHeader.map((b) => b._tag),
			["Paragraph"],
		);
		assert.equal(bubbleGroups(partialHeader).length, 1);

		const partialDivider = parseMarkdown(`${intro}| Capability | Description |\n|---|`, { streaming: true });
		assert.deepEqual(
			partialDivider.map((b) => b._tag),
			["Paragraph"],
		);

		const tableReady = parseMarkdown(`${intro}| Capability | Description |\n|---|---|\n|`, { streaming: true });
		assert.deepEqual(
			tableReady.map((b) => b._tag),
			["Paragraph", "Table"],
		);
		assert.deepEqual(tableReady[1]?._tag === "Table" ? tableReady[1].rows : [], []);

		const firstRow = parseMarkdown(`${intro}| Capability | Description |\n|---|---|\n| Web research | Searches pages`, { streaming: true });
		assert.deepEqual(
			firstRow.map((b) => b._tag),
			["Paragraph", "Table"],
		);
		assert.equal(firstRow[1]?._tag === "Table" ? firstRow[1].rows.length : 0, 1);
	});

	it("mounts outer-pipeless tables exactly once only after both divider columns are valid", () => {
		const header = "A | B\n";
		const prefixes = ["--", "--|-", "--|--"];
		const tags = prefixes.map((divider) => parseMarkdown(`${header}${divider}`, { streaming: true }).map((b) => b._tag));
		assert.deepEqual(tags, [["Paragraph"], ["Paragraph"], ["Table"]]);
	});

	it("stabilizes unclosed inline markers without corrupting closed links, delimited cells, or invalid link tails", () => {
		const codePartial = parseMarkdown("Compute with `bash_code", { streaming: true });
		assert.deepEqual(codePartial, [
			{
				_tag: "Paragraph",
				inlines: [
					{ _tag: "Text", text: "Compute with " },
					{ _tag: "Code", text: "bash_code" },
				],
			},
		]);

		const boldPartial = parseMarkdown("Work **from start*", { streaming: true });
		assert.deepEqual(boldPartial, [
			{
				_tag: "Paragraph",
				inlines: [
					{ _tag: "Text", text: "Work " },
					{ _tag: "Strong", children: [{ _tag: "Text", text: "from start" }] },
				],
			},
		]);

		const intraWordAsterisk = parseMarkdown("Compute 2*3 = 6", { streaming: true });
		assert.deepEqual(intraWordAsterisk, [{ _tag: "Paragraph", inlines: [{ _tag: "Text", text: "Compute 2*3 = 6" }] }]);

		const spacedDoubleAsterisk = parseMarkdown("a ** b", { streaming: true });
		assert.deepEqual(spacedDoubleAsterisk, [{ _tag: "Paragraph", inlines: [{ _tag: "Text", text: "a ** b" }] }]);

		const linkPartial = parseMarkdown("Read [the docs](https://example.com/a", { streaming: true });
		assert.deepEqual(linkPartial, [
			{
				_tag: "Paragraph",
				inlines: [{ _tag: "Text", text: "Read the docs" }],
			},
		]);

		const closedLinkWithAsterisk = parseMarkdown("Calc [2*3](https://example.org) and more", { streaming: true });
		const closedLinkBlock = closedLinkWithAsterisk[0];
		assert.equal(closedLinkBlock?._tag, "Paragraph");
		assert.equal(closedLinkBlock?._tag === "Paragraph" ? inlineText(closedLinkBlock.inlines) : "", "Calc 2*3 and more");
		assert.deepEqual(closedLinkWithAsterisk, parseMarkdown("Calc [2*3](https://example.org) and more", { streaming: false }));

		const tableWithDelimitedAsterisk = parseMarkdown("| Expr | Note |\n|---|---|\n| 2*3 | still *typ", { streaming: true });
		const tableBlock = tableWithDelimitedAsterisk[0];
		assert.equal(tableBlock?._tag, "Table");
		if (tableBlock?._tag === "Table") {
			assert.deepEqual(tableBlock.rows[0]?.[0], [{ _tag: "Text", text: "2*3" }]);
			assert.deepEqual(tableBlock.rows[0]?.[1], [
				{ _tag: "Text", text: "still " },
				{ _tag: "Em", children: [{ _tag: "Text", text: "typ" }] },
			]);
		}

		const invalidLinkWithTail = parseMarkdown("Read [docs](bad target) and keep this sentence.", { streaming: true });
		assert.deepEqual(invalidLinkWithTail, parseMarkdown("Read [docs](bad target) and keep this sentence.", { streaming: false }));
		assert.equal(
			invalidLinkWithTail[0]?._tag === "Paragraph" ? inlineText(invalidLinkWithTail[0].inlines) : "",
			"Read [docs](bad target) and keep this sentence.",
		);

		const citationPartial = parseMarkdown("Claim[1](https://example.com/a", { streaming: true });
		assert.deepEqual(citationPartial, [
			{
				_tag: "Paragraph",
				inlines: [{ _tag: "Text", text: "Claim" }],
			},
		]);

		assert.deepEqual(
			parseMarkdown("Intro\n\n``", { streaming: true }).map((b) => b._tag),
			["Paragraph"],
		);
		assert.deepEqual(
			parseMarkdown("Intro\n\n```ts\n", { streaming: true }).map((b) => b._tag),
			["Paragraph"],
		);
		assert.deepEqual(
			parseMarkdown("Intro\n\n```ts\nconst x = 1;", { streaming: true }).map((b) => b._tag),
			["Paragraph", "CodeBlock"],
		);
	});

	it("parses pipe-led prose and list continuations deterministically without hidden cache state", () => {
		assert.deepEqual(
			parseMarkdown("- a\n---x", { streaming: true }).map((b) => b._tag),
			["List"],
		);
		assert.deepEqual(
			parseMarkdown("| note\n\n", { streaming: true }).map((b) => b._tag),
			["Paragraph"],
		);

		const doc = [
			"Intro with **bold** and `code`.",
			"",
			"- First item",
			"---x",
			"",
			"- Second loose item",
			"",
			"---",
			"",
			"| Capability | Description |",
			"|---|---|",
			"| Web research | Finds sources |",
			"| Routines | Runs on schedule |",
			"",
			"```ts",
			"export const add = (a: number, b: number) => a + b;",
			"```",
			"",
			"Closing paragraph one.",
			"",
			"Closing paragraph two.",
		].join("\n");

		assert.deepEqual(
			parseMarkdown(doc, { streaming: false }).map((b) => b._tag),
			["Paragraph", "List", "Rule", "Table", "CodeBlock", "Paragraph", "Paragraph"],
		);
	});
});

describe("summarizeRun live-to-final continuity", () => {
	it("never drops answerText between Assistant append and Ended append", () => {
		const userItem = { seq: 1, run: 1, at: 1000, entry: { _tag: "User" as const, text: "Hello", from: "you" as const } };
		const live: LiveCall = { run: 1, step: 1, text: "Streamed reply", reasoning: "Thought", tools: [] };

		const duringStream = summarizeRun({ run: 1, items: [userItem] }, Option.some(live));
		assert.equal(duringStream.answerText, "Streamed reply");
		assert.equal(duringStream.isAnswerStreaming, true);
		assert.equal(duringStream.isAnswerFinal, false);

		const assistantItem = {
			seq: 2,
			run: 1,
			at: 2000,
			entry: { _tag: "Assistant" as const, step: 1, text: "Streamed reply", reasoning: "Thought", calls: [] },
		};
		const betweenAssistantAndEnded = summarizeRun({ run: 1, items: [userItem, assistantItem] }, Option.none());
		assert.equal(betweenAssistantAndEnded.answerText, "Streamed reply");
		assert.equal(betweenAssistantAndEnded.isAnswerStreaming, false);
		assert.equal(betweenAssistantAndEnded.isAnswerFinal, false);

		const endedItem = { seq: 3, run: 1, at: 2100, entry: { _tag: "Ended" as const, reason: "done" as const, message: "" } };
		const afterEnded: RunView = { run: 1, items: [userItem, assistantItem, endedItem] };
		const settled = summarizeRun(afterEnded, Option.none());
		assert.equal(settled.answerText, "Streamed reply");
		assert.equal(settled.isAnswerStreaming, false);
		assert.equal(settled.isAnswerFinal, true);
	});
});

describe("transitionFollowState", () => {
	it("keeps follow off after small upward scroll and browser scroll anchoring, and re-arms only on downward user input", () => {
		let state = transitionFollowState(initialFollowState, {
			_tag: "Scroll",
			programmatic: true,
			metrics: { scrollTop: 400, scrollHeight: 900, clientHeight: 500 },
		});
		assert.deepEqual(state, { following: true, lastScrollTop: 400, downwardIntent: false });

		state = transitionFollowState(state, { _tag: "WheelUp", scrollable: true });
		assert.equal(state.following, false);

		state = transitionFollowState(state, {
			_tag: "Scroll",
			programmatic: false,
			metrics: { scrollTop: 390, scrollHeight: 900, clientHeight: 500 },
		});
		assert.deepEqual(state, { following: false, lastScrollTop: 390, downwardIntent: false });

		state = transitionFollowState(state, {
			_tag: "Scroll",
			programmatic: false,
			metrics: { scrollTop: 430, scrollHeight: 940, clientHeight: 500 },
		});
		assert.deepEqual(state, { following: false, lastScrollTop: 430, downwardIntent: false });

		state = transitionFollowState(state, { _tag: "WheelDown" });
		state = transitionFollowState(state, {
			_tag: "Scroll",
			programmatic: false,
			metrics: { scrollTop: 438, scrollHeight: 940, clientHeight: 500 },
		});
		assert.equal(state.following, true);

		state = transitionFollowState(state, { _tag: "ScrollCommand", move: "halfUp" });
		assert.equal(state.following, false);

		state = transitionFollowState(state, { _tag: "PinToEnd" });
		assert.equal(state.following, true);
	});

	it("stays following when content shrinks at exact bottom while pinned", () => {
		const pinned = transitionFollowState(initialFollowState, {
			_tag: "Scroll",
			programmatic: true,
			metrics: { scrollTop: 400, scrollHeight: 900, clientHeight: 500 },
		});
		const shrunk = transitionFollowState(pinned, {
			_tag: "Scroll",
			programmatic: false,
			metrics: { scrollTop: 320, scrollHeight: 820, clientHeight: 500 },
		});
		assert.deepEqual(shrunk, { following: true, lastScrollTop: 320, downwardIntent: false });
	});
});

describe("attachDomFollow lifecycle", () => {
	it("preserves wheel momentum, ignores margin clicks, handles overlay scrollbars and touch drags, blocks anchoring re-arm, and guards ownership on dispose", () => {
		const listeners = new Map<string, Set<(event: unknown) => void>>();
		const frames = new Map<number, () => void>();
		let nextFrameId = 1;
		const resizeRef: { current?: () => void } = {};
		let writes = 0;
		let scrollToCalls = 0;

		const originalRaf = globalThis.requestAnimationFrame;
		const originalCancel = globalThis.cancelAnimationFrame;
		const originalRO = globalThis.ResizeObserver;
		const originalMO = globalThis.MutationObserver;
		const originalDocument = globalThis.document;

		globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
			const id = nextFrameId++;
			frames.set(id, () => cb(0));
			return id;
		}) as typeof requestAnimationFrame;
		globalThis.cancelAnimationFrame = ((id: number) => {
			frames.delete(id);
		}) as typeof cancelAnimationFrame;
		globalThis.ResizeObserver = class {
			constructor(cb: ResizeObserverCallback) {
				resizeRef.current = () => cb([], this as unknown as ResizeObserver);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;
		globalThis.MutationObserver = class {
			observe() {}
			disconnect() {}
		} as unknown as typeof MutationObserver;

		const flushFrames = () => {
			const batch = Array.from(frames.entries());
			frames.clear();
			for (const [, fn] of batch) fn();
		};

		try {
			let docScrollTop = 0;
			let chatBScrollTop = 300;
			let activeScroller: Element | null = null;
			const fakeDocScroller = {
				get scrollTop() {
					return docScrollTop;
				},
				set scrollTop(value: number) {
					docScrollTop = value;
				},
				scrollHeight: 1200,
				clientHeight: 500,
				scrollTo(options: { top?: number }) {
					if (typeof options.top === "number") docScrollTop = options.top;
				},
			};
			const fakeChatB = {
				get scrollTop() {
					return chatBScrollTop;
				},
				set scrollTop(value: number) {
					chatBScrollTop = value;
				},
				scrollHeight: 900,
				clientHeight: 500,
				scrollTo(options: { top?: number }) {
					if (typeof options.top === "number") chatBScrollTop = options.top;
				},
			};
			globalThis.document = {
				querySelector: (selector: string) => (selector === ".chat-scroll" ? activeScroller : null),
				scrollingElement: fakeDocScroller,
				documentElement: fakeDocScroller,
			} as unknown as Document;

			assert.equal(scrollChatToEnd(false, false), false);
			assert.equal(frames.size, 0);
			activeScroller = fakeChatB as unknown as Element;
			flushFrames();
			assert.equal(chatBScrollTop, 300);
			assert.equal(docScrollTop, 0);

			let scrollTopValue = 0;
			let scrollHeightValue = 900;
			const clientHeightValue = 500;
			const node = {
				dataset: {} as Record<string, string | undefined>,
				firstElementChild: null,
				offsetWidth: 1280,
				clientWidth: 1280,
				scrollWidth: 1280,
				offsetHeight: 500,
				get scrollTop() {
					return scrollTopValue;
				},
				set scrollTop(value: number) {
					writes += 1;
					scrollTopValue = Math.max(0, Math.min(value, scrollHeightValue - clientHeightValue));
				},
				get scrollHeight() {
					return scrollHeightValue;
				},
				get clientHeight() {
					return clientHeightValue;
				},
				getBoundingClientRect() {
					return { left: 0, top: 0, width: 1280, height: 500 };
				},
				scrollTo(options: { top?: number }) {
					scrollToCalls += 1;
					if (typeof options.top === "number") this.scrollTop = options.top;
				},
				addEventListener(type: string, fn: (event: unknown) => void) {
					const set = listeners.get(type) ?? new Set();
					set.add(fn);
					listeners.set(type, set);
				},
				removeEventListener(type: string, fn: (event: unknown) => void) {
					listeners.get(type)?.delete(fn);
				},
			};

			const emit = (type: string, event: unknown = {}) => {
				for (const fn of listeners.get(type) ?? []) fn(event);
			};

			const handle = attachDomFollow(node as unknown as HTMLElement);
			flushFrames();
			assert.equal(node.scrollTop, 400);
			assert.equal(node.dataset["following"], "true");

			emit("pointerdown", { target: node, clientX: 100, clientY: 200 });
			assert.equal(node.dataset["following"], "true");

			emit("pointerdown", { target: node, clientX: 1272, clientY: 200 });
			assert.equal(node.dataset["following"], "false");
			scrollTopValue = 400;
			emit("scroll");
			assert.equal(node.dataset["following"], "true");

			const scrollToBeforeWheel = scrollToCalls;
			emit("wheel", { deltaY: -8, ctrlKey: false });
			assert.equal(node.dataset["following"], "false");
			assert.equal(scrollToCalls, scrollToBeforeWheel);

			scrollTopValue = 390;
			emit("scroll");
			scrollHeightValue = 940;
			scrollTopValue = 430;
			emit("scroll");
			assert.equal(node.dataset["following"], "false");

			emit("wheel", { deltaY: 12, ctrlKey: false });
			scrollTopValue = 440;
			emit("scroll");
			assert.equal(node.dataset["following"], "true");

			emit("wheel", { deltaY: -12, ctrlKey: false });
			scrollTopValue = 390;
			emit("scroll");
			assert.equal(node.dataset["following"], "false");

			emit("keydown", { key: "End", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, target: node });
			scrollTopValue = 440;
			emit("scroll");
			assert.equal(node.dataset["following"], "true");

			scrollHeightValue = 1000;
			resizeRef.current?.();
			assert.equal(node.scrollTop, 500);

			emit("touchstart", { touches: [{ clientY: 300 }] });
			emit("touchmove", { touches: [{ clientY: 312 }] });
			scrollTopValue = 492;
			emit("scroll");
			assert.equal(node.dataset["following"], "false");

			scrollHeightValue = 1120;
			resizeRef.current?.();
			flushFrames();
			assert.equal(node.scrollTop, 492);
			assert.equal(node.dataset["following"], "false");

			emit("touchmove", { touches: [{ clientY: 260 }] });
			scrollTopValue = 620;
			emit("scroll");
			assert.equal(node.dataset["following"], "true");

			handle.pinToEnd(true, false);
			flushFrames();
			const scrollToAfterSmooth = scrollToCalls;
			emit("wheel", { deltaY: -10, ctrlKey: false });
			assert.equal(scrollToCalls, scrollToAfterSmooth + 1);

			handle.reset();
			flushFrames();
			assert.equal(node.dataset["following"], "true");

			const writesBeforeDispose = writes;
			handle.pinToEnd(false, false);
			handle.dispose(false);
			flushFrames();
			assert.equal(writes, writesBeforeDispose);
			assert.equal(node.dataset["following"], "true");
		} finally {
			globalThis.requestAnimationFrame = originalRaf;
			globalThis.cancelAnimationFrame = originalCancel;
			globalThis.ResizeObserver = originalRO;
			globalThis.MutationObserver = originalMO;
			globalThis.document = originalDocument;
		}
	});
});

describe("streaming table caret", () => {
	it("renders one caret inside the last visible table cell while streaming and removes it when final", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const TableProbe = Html.component({
					name: "TableProbe",
					props: Schema.Struct({ text: Schema.String, caret: Schema.Boolean }),
					model: Schema.Struct({ text: Schema.String, caret: Schema.Boolean }),
					message: Message,
				}).make({
					init: ($) => $.set($.props),
					update: ($) => $,
					view: (h, model) =>
						h.div.children(
							...AnswerBubbles(h, parseMarkdown(model.text, { streaming: model.caret }), {
								sources: [],
								caret: model.caret,
							}),
						),
				});

				const headerOnly = yield* HtmlServer.renderToHtml(TableProbe, {
					text: "| Capability | Description |\n|---|---|\n",
					caret: true,
				});
				assert.equal(headerOnly.html.match(/class="caret"/g)?.length, 1);
				assert.ok(headerOnly.html.includes('Description<span aria-hidden="true" class="caret"></span></th>'));

				const partialRow = yield* HtmlServer.renderToHtml(TableProbe, {
					text: "| Capability | Description |\n|---|---|\n| Web research | Finds sources",
					caret: true,
				});
				assert.equal(partialRow.html.match(/class="caret"/g)?.length, 1);
				assert.ok(partialRow.html.includes('Finds sources<span aria-hidden="true" class="caret"></span></td>'));

				const finalized = yield* HtmlServer.renderToHtml(TableProbe, {
					text: "| Capability | Description |\n|---|---|\n| Web research | Finds sources |",
					caret: false,
				});
				assert.ok(!finalized.html.includes('class="caret"'));
			}),
		));
});
