import { Clock, Duration, Effect, Fiber, Semaphore } from "effect";

export type DeltaKind = "text" | "reasoning";

export interface CoalescedDelta {
	readonly kind: DeltaKind;
	readonly offset: number;
	readonly delta: string;
}

export interface DeltaCoalescer {
	readonly push: (kind: DeltaKind, offset: number, delta: string) => Effect.Effect<void>;
	readonly flush: Effect.Effect<void>;
	readonly close: Effect.Effect<void>;
}

export const DEFAULT_DELTA_WINDOW_MS = 32;

export const makeDeltaCoalescer = (
	emit: (chunk: CoalescedDelta) => Effect.Effect<void>,
	windowMs: number = DEFAULT_DELTA_WINDOW_MS,
): Effect.Effect<DeltaCoalescer> =>
	Effect.gen(function* () {
		const gate = yield* Semaphore.make(1);
		let pending: CoalescedDelta | null = null;
		let lastEmitAt = 0;
		let lastKind: DeltaKind | null = null;
		let timer: Fiber.Fiber<void, never> | null = null;
		let timerGeneration = 0;
		let closed = false;

		const cancelTimer = Effect.gen(function* () {
			timerGeneration += 1;
			const active = timer;
			timer = null;
			if (active !== null) yield* Fiber.interrupt(active);
		});

		const emitChunk = (chunk: CoalescedDelta) =>
			Effect.uninterruptible(
				Effect.gen(function* () {
					lastEmitAt = yield* Clock.currentTimeMillis;
					lastKind = chunk.kind;
					yield* emit(chunk);
				}),
			);

		const deliverPendingUnlocked = Effect.uninterruptible(
			Effect.gen(function* () {
				if (pending === null) return;
				const chunk = pending;
				pending = null;
				yield* emitChunk(chunk);
			}),
		);

		const flushUnlocked = Effect.uninterruptible(
			Effect.gen(function* () {
				yield* cancelTimer;
				yield* deliverPendingUnlocked;
			}),
		);

		const flush = gate.withPermits(1)(flushUnlocked);

		const armTimer = (delayMs: number) => {
			timerGeneration += 1;
			const generation = timerGeneration;
			return Effect.sleep(Duration.millis(Math.max(1, delayMs))).pipe(
				Effect.andThen(
					gate.withPermits(1)(
						Effect.gen(function* () {
							if (closed || timerGeneration !== generation) return;
							timer = null;
							yield* deliverPendingUnlocked;
						}),
					),
				),
				Effect.forkDetach,
			);
		};

		const push = (kind: DeltaKind, offset: number, delta: string): Effect.Effect<void> => {
			if (delta === "") return Effect.void;
			return gate.withPermits(1)(
				Effect.gen(function* () {
					if (closed) return;
					const now = yield* Clock.currentTimeMillis;
					if (pending !== null) {
						const contiguous = pending.kind === kind && pending.offset + pending.delta.length === offset;
						if (contiguous) {
							pending = { kind, offset: pending.offset, delta: pending.delta + delta };
							return;
						}
						yield* flushUnlocked;
					}
					if (lastKind !== kind || now - lastEmitAt >= windowMs) {
						yield* emitChunk({ kind, offset, delta });
						return;
					}
					yield* Effect.uninterruptible(
						Effect.gen(function* () {
							pending = { kind, offset, delta };
							timer = yield* armTimer(windowMs - (now - lastEmitAt));
						}),
					);
				}),
			);
		};

		const close = Effect.uninterruptible(
			gate.withPermits(1)(
				Effect.gen(function* () {
					closed = true;
					yield* flushUnlocked;
				}),
			),
		);

		return { push, flush, close };
	});
