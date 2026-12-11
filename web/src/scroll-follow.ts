import { Mount } from "@effect/ui";
import { Effect, Schema, Stream } from "effect";
import type { ScrollMove } from "./command.ts";

export const FOLLOW_SLACK_PX = 36;
const SMOOTH_SCROLL_GUARD_MS = 600;
const OVERLAY_SCROLLBAR_GUTTER_PX = 16;

export interface ScrollMetrics {
	readonly scrollTop: number;
	readonly scrollHeight: number;
	readonly clientHeight: number;
}

export interface FollowState {
	readonly following: boolean;
	readonly lastScrollTop: number;
	readonly downwardIntent: boolean;
}

export type FollowEvent =
	| { readonly _tag: "WheelUp"; readonly scrollable: boolean }
	| { readonly _tag: "WheelDown" }
	| { readonly _tag: "TouchDragDown" }
	| { readonly _tag: "ScrollbarPointerDown"; readonly scrollable: boolean }
	| { readonly _tag: "ScrollCommand"; readonly move: ScrollMove }
	| { readonly _tag: "PinToEnd" }
	| { readonly _tag: "Scroll"; readonly metrics: ScrollMetrics; readonly programmatic: boolean };

export const initialFollowState: FollowState = { following: true, lastScrollTop: 0, downwardIntent: false };

export const distanceFromBottom = (metrics: ScrollMetrics): number =>
	Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);

export const isAtBottom = (metrics: ScrollMetrics, slack: number = FOLLOW_SLACK_PX): boolean =>
	distanceFromBottom(metrics) <= slack;

export const isScrollable = (metrics: ScrollMetrics): boolean => metrics.scrollHeight > metrics.clientHeight + 1;

export const transitionFollowState = (state: FollowState, event: FollowEvent): FollowState => {
	switch (event._tag) {
		case "WheelUp":
			return event.scrollable ? { ...state, following: false, downwardIntent: false } : state;
		case "WheelDown":
		case "TouchDragDown":
			return { ...state, downwardIntent: true };
		case "ScrollbarPointerDown":
			return event.scrollable ? { ...state, following: false, downwardIntent: true } : state;
		case "ScrollCommand":
			if (event.move === "bottom") return { ...state, following: true, downwardIntent: false };
			if (event.move === "down" || event.move === "halfDown") {
				return { ...state, downwardIntent: true };
			}
			return { ...state, following: false, downwardIntent: false };
		case "PinToEnd":
			return { ...state, following: true, downwardIntent: false };
		case "Scroll": {
			const nextTop = event.metrics.scrollTop;
			if (event.programmatic) return { ...state, lastScrollTop: nextTop };
			const atExactBottom = distanceFromBottom(event.metrics) <= 1;
			if (state.following && atExactBottom) {
				return { following: true, lastScrollTop: nextTop, downwardIntent: false };
			}
			if (nextTop < state.lastScrollTop - 1) {
				return { following: false, lastScrollTop: nextTop, downwardIntent: false };
			}
			if (state.following) {
				return { following: true, lastScrollTop: nextTop, downwardIntent: false };
			}
			const movedDown = nextTop > state.lastScrollTop + 1;
			if (state.downwardIntent && ((movedDown && isAtBottom(event.metrics)) || atExactBottom)) {
				return { following: true, lastScrollTop: nextTop, downwardIntent: false };
			}
			return { following: false, lastScrollTop: nextTop, downwardIntent: state.downwardIntent };
		}
	}
};

export interface FollowHandle {
	readonly pinToEnd: (smooth: boolean, onlyIfNear: boolean) => void;
	readonly notifyMove: (move: ScrollMove) => void;
	readonly reset: () => void;
	readonly dispose: (clearDataset?: boolean) => void;
}

const handles = new WeakMap<Element, FollowHandle>();

const readMetrics = (node: HTMLElement): ScrollMetrics => ({
	scrollTop: node.scrollTop,
	scrollHeight: node.scrollHeight,
	clientHeight: node.clientHeight,
});

const isEditableTarget = (target: EventTarget | null): boolean => {
	if (target === null || typeof target !== "object") return false;
	const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean };
	if (el.isContentEditable === true) return true;
	const tag = el.tagName?.toUpperCase();
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
};

const isPointOnScrollbar = (node: HTMLElement, event: PointerEvent): boolean => {
	const rect = typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
	if (rect === null) return false;
	const verticalBar =
		node.scrollHeight > node.clientHeight + 1 &&
		event.clientX >= rect.left + node.offsetWidth - Math.max(node.offsetWidth - node.clientWidth, OVERLAY_SCROLLBAR_GUTTER_PX);
	const horizontalBar =
		node.scrollWidth > node.clientWidth + 1 &&
		event.clientY >= rect.top + node.offsetHeight - Math.max(node.offsetHeight - node.clientHeight, OVERLAY_SCROLLBAR_GUTTER_PX);
	return verticalBar || horizontalBar;
};

export const attachDomFollow = (node: HTMLElement): FollowHandle => {
	let state: FollowState = { following: true, lastScrollTop: node.scrollTop, downwardIntent: false };
	let contentNode: Element | null = null;
	let programmaticCount = 0;
	let programmaticTarget = node.scrollTop;
	let smoothScrollActive = false;
	let smoothTimer: ReturnType<typeof setTimeout> | null = null;
	let lastTouchY: number | null = null;
	let disposed = false;
	const scheduledFrames = new Set<number>();

	const scheduleFrame = (task: () => void) => {
		const id = requestAnimationFrame(() => {
			scheduledFrames.delete(id);
			if (!disposed) task();
		});
		scheduledFrames.add(id);
	};

	const clearSmoothGuard = () => {
		smoothScrollActive = false;
		if (smoothTimer !== null) {
			clearTimeout(smoothTimer);
			smoothTimer = null;
		}
	};

	const cancelScheduledFrames = () => {
		for (const id of scheduledFrames) cancelAnimationFrame(id);
		scheduledFrames.clear();
		programmaticCount = 0;
		clearSmoothGuard();
	};

	const syncDataset = () => {
		node.dataset["following"] = String(state.following);
	};

	const withProgrammaticInstant = (write: () => void) => {
		programmaticCount += 1;
		write();
		programmaticTarget = node.scrollTop;
		state = { ...state, lastScrollTop: node.scrollTop };
		scheduleFrame(() => {
			programmaticCount = Math.max(0, programmaticCount - 1);
		});
	};

	const setScrollTopInstant = (top: number) => {
		clearSmoothGuard();
		withProgrammaticInstant(() => {
			node.scrollTop = top;
		});
	};

	const haltSmoothScroll = () => {
		if (!smoothScrollActive) return;
		clearSmoothGuard();
		withProgrammaticInstant(() => {
			const currentTop = node.scrollTop;
			node.scrollTo({ top: currentTop, behavior: "instant" });
		});
	};

	const dispatch = (event: FollowEvent) => {
		const before = state.following;
		state = transitionFollowState(state, event);
		if (before && !state.following) haltSmoothScroll();
		syncDataset();
	};

	const pinNow = (smooth: boolean) => {
		if (smooth) {
			clearSmoothGuard();
			smoothScrollActive = true;
			smoothTimer = setTimeout(() => {
				smoothTimer = null;
				smoothScrollActive = false;
			}, SMOOTH_SCROLL_GUARD_MS);
			node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
			state = { following: true, lastScrollTop: node.scrollTop, downwardIntent: false };
			syncDataset();
			return;
		}
		setScrollTopInstant(node.scrollHeight);
	};

	const handleWheel = (event: WheelEvent) => {
		if (event.ctrlKey || event.deltaY === 0) return;
		if (event.deltaY < 0) {
			dispatch({ _tag: "WheelUp", scrollable: isScrollable(readMetrics(node)) });
			return;
		}
		dispatch({ _tag: "WheelDown" });
	};

	const handlePointerDown = (event: PointerEvent) => {
		if (event.target !== node || !isPointOnScrollbar(node, event)) return;
		dispatch({ _tag: "ScrollbarPointerDown", scrollable: isScrollable(readMetrics(node)) });
	};

	const handleTouchStart = (event: TouchEvent) => {
		lastTouchY = event.touches?.[0]?.clientY ?? null;
	};

	const handleTouchEnd = () => {
		lastTouchY = null;
	};

	const handleTouchMove = (event: TouchEvent) => {
		const currentY = event.touches?.[0]?.clientY;
		if (currentY !== undefined) {
			const previousY = lastTouchY;
			lastTouchY = currentY;
			if (previousY !== null) {
				if (currentY > previousY + 1) {
					dispatch({ _tag: "WheelUp", scrollable: isScrollable(readMetrics(node)) });
				} else if (currentY < previousY - 1) {
					dispatch({ _tag: "TouchDragDown" });
				}
			}
			return;
		}
		const metrics = readMetrics(node);
		if (!isAtBottom(metrics)) dispatch({ _tag: "WheelUp", scrollable: isScrollable(metrics) });
	};

	const handleScrollEnd = () => {
		clearSmoothGuard();
	};

	const handleKeyDown = (event: KeyboardEvent) => {
		if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) return;
		if (event.key === "End" || event.key === "PageDown" || event.key === "ArrowDown" || (event.key === " " && !event.shiftKey)) {
			dispatch({ _tag: "WheelDown" });
			return;
		}
		if (event.key === "Home" || event.key === "PageUp" || event.key === "ArrowUp" || (event.key === " " && event.shiftKey)) {
			dispatch({ _tag: "WheelUp", scrollable: isScrollable(readMetrics(node)) });
		}
	};

	const handleScroll = () => {
		const metrics = readMetrics(node);
		const isProgrammatic =
			(smoothScrollActive && metrics.scrollTop >= state.lastScrollTop - 1) ||
			(programmaticCount > 0 && Math.abs(metrics.scrollTop - programmaticTarget) <= 1);
		dispatch({ _tag: "Scroll", metrics, programmatic: isProgrammatic });
	};

	const resizeObserver = new ResizeObserver(() => {
		if (!disposed && state.following) setScrollTopInstant(node.scrollHeight);
	});

	const observeContent = () => {
		const nextContent = node.firstElementChild;
		if (nextContent === contentNode) return;
		if (contentNode !== null) resizeObserver.unobserve(contentNode);
		contentNode = nextContent;
		if (contentNode !== null) resizeObserver.observe(contentNode);
	};

	const mutationObserver = new MutationObserver(() => {
		observeContent();
		if (!disposed && state.following) setScrollTopInstant(node.scrollHeight);
	});

	const boundListeners: ReadonlyArray<readonly [string, EventListener]> = [
		["wheel", handleWheel as EventListener],
		["pointerdown", handlePointerDown as EventListener],
		["touchstart", handleTouchStart as EventListener],
		["touchmove", handleTouchMove as EventListener],
		["touchend", handleTouchEnd as EventListener],
		["touchcancel", handleTouchEnd as EventListener],
		["scroll", handleScroll as EventListener],
		["scrollend", handleScrollEnd as EventListener],
	];
	const keyTarget: EventTarget = typeof window !== "undefined" ? window : node;

	syncDataset();
	for (const [type, listener] of boundListeners) node.addEventListener(type, listener, { passive: true });
	keyTarget.addEventListener("keydown", handleKeyDown as EventListener, { passive: true });
	resizeObserver.observe(node);
	observeContent();
	mutationObserver.observe(node, { childList: true });
	setScrollTopInstant(node.scrollHeight);

	return {
		pinToEnd: (smooth, onlyIfNear) => {
			if (disposed) return;
			if (!onlyIfNear) dispatch({ _tag: "PinToEnd" });
			if (!state.following) return;
			scheduleFrame(() => {
				if (state.following) pinNow(onlyIfNear ? false : smooth);
			});
		},
		notifyMove: (move) => {
			if (!disposed) dispatch({ _tag: "ScrollCommand", move });
		},
		reset: () => {
			if (disposed) return;
			cancelScheduledFrames();
			state = { following: true, lastScrollTop: node.scrollTop, downwardIntent: false };
			syncDataset();
			scheduleFrame(() => {
				if (state.following) setScrollTopInstant(node.scrollHeight);
			});
		},
		dispose: (clearDataset = true) => {
			disposed = true;
			cancelScheduledFrames();
			mutationObserver.disconnect();
			resizeObserver.disconnect();
			for (const [type, listener] of boundListeners) node.removeEventListener(type, listener);
			keyTarget.removeEventListener("keydown", handleKeyDown as EventListener);
			if (clearDataset) delete node.dataset["following"];
		},
	};
};

export const FollowScroll = Mount.makeStream(
	"FollowScroll",
	{ args: { chatKey: Schema.String } },
	(node: HTMLDivElement, initial, changes) =>
		Stream.callback<never>(
			Effect.fnUntraced(function* () {
				let currentKey = initial.chatKey;
				const handle = yield* Effect.acquireRelease(
					Effect.sync(() => {
						const attached = attachDomFollow(node);
						handles.set(node, attached);
						return attached;
					}),
					(attached) =>
						Effect.sync(() => {
							const ownsNode = handles.get(node) === attached;
							attached.dispose(ownsNode);
							if (ownsNode) handles.delete(node);
						}),
				);
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						if (next.chatKey !== currentKey) {
							currentKey = next.chatKey;
							handle.reset();
						}
					}),
				).pipe(Effect.forkScoped);
			}),
		),
);

export const pinChatScrollToEnd = (node: Element | null, smooth: boolean, onlyIfNear: boolean): boolean => {
	if (node === null) return false;
	const handle = handles.get(node);
	if (handle === undefined) return false;
	handle.pinToEnd(smooth, onlyIfNear);
	return true;
};

export const notifyChatScrollMove = (node: Element | null, move: ScrollMove): void => {
	if (node === null) return;
	handles.get(node)?.notifyMove(move);
};
