import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Deferred, Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { type CoalescedDelta, makeDeltaCoalescer } from "../agent/delta-coalescer.ts";

const runWithTestClock = <A>(effect: Effect.Effect<A, never, TestClock.TestClock>): Promise<A> =>
	Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

describe("makeDeltaCoalescer", () => {
	it("emits the first delta immediately and batches subsequent deltas within the window", () =>
		runWithTestClock(
			Effect.gen(function* () {
				const emitted: Array<CoalescedDelta> = [];
				const coalescer = yield* makeDeltaCoalescer((chunk) => Effect.sync(() => void emitted.push(chunk)), 32);

				yield* coalescer.push("text", 0, "Hel");
				assert.deepEqual(emitted, [{ kind: "text", offset: 0, delta: "Hel" }]);

				yield* TestClock.adjust(Duration.millis(5));
				yield* coalescer.push("text", 3, "lo ");
				yield* TestClock.adjust(Duration.millis(5));
				yield* coalescer.push("text", 6, "world");
				assert.equal(emitted.length, 1);

				yield* TestClock.adjust(Duration.millis(30));
				assert.deepEqual(emitted, [
					{ kind: "text", offset: 0, delta: "Hel" },
					{ kind: "text", offset: 3, delta: "lo world" },
				]);

				yield* coalescer.close;
			}),
		));

	it("flushes buffered deltas before kind switches, gaps, or explicit flush", () =>
		runWithTestClock(
			Effect.gen(function* () {
				const emitted: Array<CoalescedDelta> = [];
				const coalescer = yield* makeDeltaCoalescer((chunk) => Effect.sync(() => void emitted.push(chunk)), 32);

				yield* coalescer.push("reasoning", 0, "Step ");
				yield* TestClock.adjust(Duration.millis(4));
				yield* coalescer.push("reasoning", 5, "one");
				yield* coalescer.push("text", 0, "Answer");
				yield* coalescer.push("text", 6, " tail");
				yield* coalescer.flush;

				assert.deepEqual(emitted, [
					{ kind: "reasoning", offset: 0, delta: "Step " },
					{ kind: "reasoning", offset: 5, delta: "one" },
					{ kind: "text", offset: 0, delta: "Answer" },
					{ kind: "text", offset: 6, delta: " tail" },
				]);

				yield* coalescer.close;
			}),
		));

	it("flushes buffered deltas on close and ignores later pushes or stale timers", () =>
		runWithTestClock(
			Effect.gen(function* () {
				const emitted: Array<CoalescedDelta> = [];
				const coalescer = yield* makeDeltaCoalescer((chunk) => Effect.sync(() => void emitted.push(chunk)), 32);

				yield* coalescer.push("text", 0, "A");
				yield* TestClock.adjust(Duration.millis(4));
				yield* coalescer.push("text", 1, "B");
				yield* coalescer.push("text", 2, "C");
				yield* coalescer.close;
				yield* coalescer.push("text", 3, "D");
				yield* TestClock.adjust(Duration.millis(50));

				assert.deepEqual(emitted, [
					{ kind: "text", offset: 0, delta: "A" },
					{ kind: "text", offset: 1, delta: "BC" },
				]);
			}),
		));

	it("delivers an in-flight chunk exactly once and before close completes when flush is interrupted", () =>
		runWithTestClock(
			Effect.gen(function* () {
				const events: Array<string> = [];
				const startedB = yield* Deferred.make<void>();
				const releaseB = yield* Deferred.make<void>();

				const coalescer = yield* makeDeltaCoalescer(
					(chunk) =>
						Effect.gen(function* () {
							if (chunk.delta === "B") {
								yield* Deferred.succeed(startedB, undefined);
								yield* Deferred.await(releaseB);
							}
							events.push(chunk.delta);
						}),
					32,
				);

				yield* coalescer.push("text", 0, "A");
				yield* TestClock.adjust(Duration.millis(5));
				yield* coalescer.push("text", 1, "B");

				const flushFiber = yield* Effect.forkChild(coalescer.flush);
				yield* Deferred.await(startedB);

				const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(flushFiber));
				const closeFiber = yield* Effect.forkChild(
					coalescer.close.pipe(Effect.tap(() => Effect.sync(() => void events.push("CLOSED")))),
				);

				yield* Deferred.succeed(releaseB, undefined);
				yield* Fiber.join(interruptFiber);
				yield* Fiber.join(closeFiber);

				assert.deepEqual(events, ["A", "B", "CLOSED"]);
			}),
		));

	it("never strands pending text when a standalone flush is interrupted before close", () =>
		runWithTestClock(
			Effect.gen(function* () {
				const emitted: Array<CoalescedDelta> = [];
				const coalescer = yield* makeDeltaCoalescer((chunk) => Effect.sync(() => void emitted.push(chunk)), 32);

				yield* coalescer.push("text", 0, "A");
				yield* TestClock.adjust(Duration.millis(5));
				yield* coalescer.push("text", 1, "B");

				const flushFiber = yield* Effect.forkChild(coalescer.flush);
				yield* Fiber.interrupt(flushFiber);

				yield* coalescer.push("text", 2, "C");
				yield* TestClock.adjust(Duration.millis(40));

				assert.equal(emitted.map((chunk) => chunk.delta).join(""), "ABC");
				yield* coalescer.close;
			}),
		));
});
