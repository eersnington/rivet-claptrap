/**
 * One mascot's life: springs and random timers that turn a face state and
 * the pointer into a pose each frame. Idle motion is layered, never one
 * loop: blinks at random gaps, breaths of varying length, glances that hold,
 * and an occasional hop or wiggle. Continuous values are snapped to whole
 * pixels with hysteresis, so a value resting near a boundary never flickers.
 */
import type { Mascot } from "../../../shared/mascot.ts";
import type { FaceState } from "./face.ts";
import { SHAPES } from "./shapes.ts";
import type { BrowLook, EyeLook, Mark, MouthLook, Pose } from "./sprite.ts";

// TOOLS

/** A damped spring toward `target`. */
class Spring {
	value: number;
	velocity = 0;
	target: number;
	readonly stiffness: number;
	readonly damping: number;
	constructor(value: number, stiffness: number, damping: number) {
		this.value = value;
		this.target = value;
		this.stiffness = stiffness;
		this.damping = damping;
	}
	step(dt: number) {
		const force = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
		this.velocity += force * dt;
		this.value += this.velocity * dt;
		// Settle exactly, so a mascot at rest draws the same frame.
		if (Math.abs(this.target - this.value) < 0.002 && Math.abs(this.velocity) < 0.01) {
			this.value = this.target;
			this.velocity = 0;
		}
		return this.value;
	}
}

/** Rounds to a whole pixel, and moves only once the value is clearly past the next one. */
class Snap {
	private current: number;
	constructor(current: number) {
		this.current = current;
	}
	of(value: number, margin = 0.62) {
		if (Math.abs(value - this.current) > margin) this.current = Math.round(value);
		return this.current;
	}
}

const between = (low: number, high: number) => low + Math.random() * (high - low);

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** What the engine knows about the world this frame. */
export interface Surroundings {
	/** The pointer in page pixels, or `null` when it is away. */
	readonly pointer: { readonly x: number; readonly y: number } | null;
	/** The mascot's box on the page. */
	readonly box: { readonly x: number; readonly y: number; readonly size: number };
	readonly isHovered: boolean;
	readonly isReduced: boolean;
}

/** The clicks within this window count toward getting dizzy. */
const CLICK_WINDOW_MS = 1400;
const CLICKS_TO_DIZZY = 4;

interface ZMark {
	x: number;
	y: number;
	born: number;
}

// LIFE

export class MascotLife {
	private mascot: Mascot;
	private face: FaceState;
	private faceSince: number;
	/** The face whose eyes show; it changes halfway through the blink that moves to a new face. */
	private shownFace: FaceState;
	private faceBlinkAt = Number.NEGATIVE_INFINITY;

	// Springs
	private squash = new Spring(0, 260, 12);
	private lean = new Spring(0, 90, 9);
	private gazeX = new Spring(0, 140, 20);
	private gazeY = new Spring(0, 140, 20);
	private perk = new Spring(0, 160, 18);

	// Snaps
	private widthSnap: Snap;
	private heightSnap: Snap;
	private shearSnap = new Snap(0);
	private gazeXSnap = new Snap(0);
	private gazeYSnap = new Snap(0);

	// Timers
	private blinkAt: number;
	private blinkStart = Number.NEGATIVE_INFINITY;
	private glanceAt: number;
	private glance = { x: 0, y: 0 };
	private fidgetAt: number;
	private hopStart = Number.NEGATIVE_INFINITY;
	private hopHeight = 3;
	private wiggleStart = Number.NEGATIVE_INFINITY;
	private breathStart: number;
	private breathPeriod: number;
	private breathDepth: number;
	private pulseAt = 0;
	private sweatStart = Number.NEGATIVE_INFINITY;
	private sweatAt = 0;
	private zs: Array<ZMark> = [];
	private zAt = 0;
	private sparklePhase = Math.random() * 10;

	// Moods from clicks
	private clicks: Array<number> = [];
	private lastReaction = "";
	/** A spot to look at for a moment, such as a neighbour that just reacted. */
	private glanceAtPoint: { x: number; y: number; from: number; until: number } | null = null;
	private pressAt = Number.NEGATIVE_INFINITY;
	private dizzyUntil = Number.NEGATIVE_INFINITY;
	private annoyedUntil = Number.NEGATIVE_INFINITY;

	// Marks fade in and out
	private markLevels = { sparkle: 0, ticks: 0, z: 0, bang: 0, sweat: 0 };

	constructor(mascot: Mascot, face: FaceState, now: number) {
		this.mascot = mascot;
		this.face = face;
		this.shownFace = face;
		this.faceSince = now - 10_000;
		const shape = SHAPES[mascot.shape];
		this.widthSnap = new Snap(Math.round(shape.width));
		this.heightSnap = new Snap(Math.round(shape.height));
		this.lean.value = this.lean.target = shape.tilt;
		this.blinkAt = now + between(600, 4000);
		this.glanceAt = now + between(800, 3000);
		this.fidgetAt = now + between(5000, 14_000);
		this.breathStart = now - Math.random() * 3000;
		this.breathPeriod = between(3400, 5200);
		this.breathDepth = between(0.8, 1.2);
	}

	/** New inputs from the page. A new shape resets the snaps, so the body does not tween between shapes. */
	set(mascot: Mascot, face: FaceState, now: number) {
		if (mascot.shape !== this.mascot.shape) {
			const shape = SHAPES[mascot.shape];
			this.widthSnap = new Snap(Math.round(shape.width));
			this.heightSnap = new Snap(Math.round(shape.height));
			this.lean.target = shape.tilt;
			// A new body lands with a little bounce.
			this.squash.velocity -= 6;
		}
		this.mascot = mascot;
		if (face !== this.face) {
			this.face = face;
			this.faceSince = now;
			this.faceBlinkAt = now;
			if (face === "done" || face === "found") this.hop(now, face === "found" ? 2 : 3);
		}
	}

	/** A press: squash, then stretch back with a bounce. Many quick presses make it dizzy. */
	press(now: number) {
		this.pressAt = now;
		// A random reaction, never the same one twice in a row.
		const reactions = ["squish", "boing", "wobble"].filter((name) => name !== this.lastReaction);
		const reaction = reactions[Math.floor(Math.random() * reactions.length)] ?? "squish";
		this.lastReaction = reaction;
		if (reaction === "boing") this.hop(now, 4);
		else if (reaction === "wobble") this.wiggleStart = now;
		this.squash.value = Math.max(this.squash.value, 0.35);
		this.squash.velocity += 7;
		this.clicks = [...this.clicks.filter((at) => now - at < CLICK_WINDOW_MS), now];
		if (now < this.dizzyUntil) {
			this.dizzyUntil = Math.min(this.dizzyUntil + 500, now + 4000);
		} else if (this.clicks.length >= CLICKS_TO_DIZZY) {
			this.dizzyUntil = now + 2400;
			this.annoyedUntil = this.dizzyUntil + 1900;
			this.clicks = [];
		}
	}

	/** Glances toward a spot on the page, in page pixels from this mascot's centre, from `from` for a moment. */
	glanceToward(dx: number, dy: number, from: number) {
		this.glanceAtPoint = { x: Math.sign(dx), y: Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0, from, until: from + 900 };
	}

	/** The pointer moved across the body: it leans with the push and wobbles back. */
	push(movementX: number) {
		this.lean.velocity += clamp(movementX, -40, 40) * 0.35;
	}

	private hop(now: number, height: number) {
		this.hopStart = now;
		this.hopHeight = height;
	}

	private hopLift(now: number) {
		const t = (now - this.hopStart) / 1000;
		if (t < 0 || t > 0.5) return 0;
		if (t < 0.08) {
			this.squash.target = 0.5;
			return 0;
		}
		if (t < 0.44) {
			this.squash.target = -0.35;
			return this.hopHeight * Math.sin((Math.PI * (t - 0.08)) / 0.36);
		}
		// Landing: a squash that the spring bounces out of.
		if (this.squash.target !== 0) {
			this.squash.target = 0;
			this.squash.velocity += 6;
		}
		return 0;
	}

	private blinkOpenness(now: number, isReduced: boolean) {
		if (now >= this.blinkAt) {
			this.blinkStart = now;
			// One blink in six is a double blink.
			const isDouble = !isReduced && Math.random() < 0.17;
			this.blinkAt = isDouble ? now + 230 : now + (isReduced ? between(4000, 8000) : between(2000, 6000));
		}
		const duration = isReduced ? 0.32 : 0.17;
		const t = (now - this.blinkStart) / 1000 / duration;
		if (t < 0 || t > 1) return 1;
		// Closes fast and opens a little slower.
		return t < 0.4 ? 1 - t / 0.4 : (t - 0.4) / 0.6;
	}

	private breath(now: number) {
		const elapsed = now - this.breathStart;
		if (elapsed >= this.breathPeriod) {
			// Each breath has its own length and depth, so it never reads as a loop.
			const slow = this.face === "waiting" || this.face === "stopped";
			this.breathStart = now;
			this.breathPeriod = slow ? between(4800, 6800) : between(3200, 5200);
			this.breathDepth = slow ? between(1.2, 1.5) : between(0.75, 1.2);
			return 0;
		}
		return ((1 - Math.cos((2 * Math.PI * elapsed) / this.breathPeriod)) / 2) * this.breathDepth;
	}

	private idleGlance(now: number) {
		if (now < this.glanceAt) return this.glance;
		const roll = Math.random();
		this.glance =
			roll < 0.38
				? { x: 0, y: 0 }
				: roll < 0.58
					? { x: -1, y: 0 }
					: roll < 0.78
						? { x: 1, y: 0 }
						: roll < 0.88
							? { x: Math.random() < 0.5 ? -1 : 1, y: -1 }
							: { x: 0, y: 1 };
		this.glanceAt = now + between(1200, 4800);
		return this.glance;
	}

	/** Where a working face looks on its own. */
	private workGlance(face: FaceState, now: number): { x: number; y: number } {
		const since = (now - this.faceSince) / 1000;
		switch (face) {
			case "thinking": {
				// Looks up, and drifts from side to side now and then.
				const side = Math.sin(since * 0.9 + this.sparklePhase) > 0 ? 1 : -1;
				return { x: side, y: -1 };
			}
			case "searching": {
				// Scans with holds at each end.
				const phase = (since % 1.7) / 1.7;
				return { x: phase < 0.42 ? -2 : phase < 0.5 ? 0 : phase < 0.92 ? 2 : 0, y: 0 };
			}
			case "reading": {
				// Reads a line left to right, then comes back for the next.
				const phase = (since % 1.5) / 1.5;
				return { x: phase < 0.85 ? -1.5 + phase * 3.5 : 0, y: 1 };
			}
			case "calculating":
				return { x: 0, y: 1 };
			case "writing":
				return { x: 1, y: 1 };
			case "idle":
			case "waiting":
			case "done":
			case "error":
			case "stopped":
			case "found":
				return this.idleGlance(now);
		}
	}

	private eyesOf(face: FaceState, now: number, isHovered: boolean): { eyes: EyeLook; rowsCap: number } {
		if (now < this.dizzyUntil) return { eyes: "dizzy", rowsCap: 3 };
		if (now - this.pressAt < 130) return { eyes: "closed", rowsCap: 3 };
		const calm = face === "idle" || face === "done" || face === "stopped" || face === "waiting";
		if (isHovered && calm && this.perk.value > 0.6) return { eyes: "happy", rowsCap: 3 };
		switch (face) {
			case "done":
				return { eyes: now - this.faceSince < 4000 ? "happy" : "open", rowsCap: 3 };
			case "waiting":
				return { eyes: "content", rowsCap: 3 };
			case "stopped":
				return { eyes: "closed", rowsCap: 3 };
			case "calculating":
			case "writing":
				return { eyes: "open", rowsCap: 2 };
			case "found":
				return { eyes: "wide", rowsCap: 3 };
			case "idle":
			case "thinking":
			case "searching":
			case "reading":
			case "error":
				return { eyes: "open", rowsCap: now < this.annoyedUntil ? 2 : 3 };
		}
	}

	private marksOf(face: FaceState, now: number, dt: number, top: number, right: number, isReduced: boolean): Array<Mark> {
		const marks: Array<Mark> = [];
		const fade = (key: keyof typeof this.markLevels, on: boolean) => {
			const level = this.markLevels[key] + (on ? dt * 5 : -dt * 4);
			this.markLevels[key] = clamp(level, 0, 1);
			return this.markLevels[key];
		};
		const isDizzy = now < this.dizzyUntil;

		// Thinking: two sparkles that twinkle out of step.
		const sparkle = fade("sparkle", face === "thinking" && !isDizzy);
		if (sparkle > 0) {
			const t = now / 1000 + this.sparklePhase;
			const first = isReduced ? 1 : (Math.sin(t * 3.1) + 1) / 2;
			const second = isReduced ? 0.6 : (Math.sin(t * 2.3 + 2) + 1) / 2;
			marks.push({ glyph: first > 0.55 ? "sparkle" : "twinkle", x: 19 - (first > 0.55 ? 1 : 0), y: 2 - (first > 0.55 ? 1 : 0), color: "sparkle", alpha: sparkle * (0.55 + 0.45 * first) });
			marks.push({ glyph: second > 0.6 ? "sparkle" : "twinkle", x: 21 - (second > 0.6 ? 1 : 0), y: 7 - (second > 0.6 ? 1 : 0), color: "sparkle", alpha: sparkle * (0.5 + 0.5 * second) });
		}

		// Calculating: three ticks above the head that light in turn.
		const ticks = fade("ticks", face === "calculating" && !isDizzy);
		if (ticks > 0) {
			const lit = isReduced ? -1 : Math.floor(now / 220) % 4;
			for (let index = 0; index < 3; index++) {
				marks.push({ glyph: "tick", x: 9 + index * 3, y: Math.max(0, top - 4), color: "tick", alpha: ticks * (lit === index ? 1 : 0.35) });
			}
		}

		// Waiting: a "z" drifts up and fades every couple of seconds.
		const z = fade("z", face === "waiting");
		if (z > 0) {
			if (!isReduced && now >= this.zAt) {
				this.zs = [...this.zs.filter((mark) => now - mark.born < 2600), { x: right - 2, y: top - 1, born: now }].slice(-2);
				this.zAt = now + between(1700, 2600);
			}
			if (isReduced) marks.push({ glyph: "z", x: right - 1, y: Math.max(0, top - 6), color: "z", alpha: z * 0.8 });
			for (const mark of this.zs) {
				const age = (now - mark.born) / 2600;
				if (age > 1) continue;
				const rise = Math.floor(age * 7);
				marks.push({
					glyph: "z",
					x: mark.x + Math.round(Math.sin(age * 5) * 1.2),
					y: mark.y - 3 - rise,
					color: "z",
					alpha: z * (age < 0.15 ? age / 0.15 : age > 0.6 ? (1 - age) / 0.4 : 1),
				});
			}
		}

		// Found something: a "!" that pops in with a little overshoot.
		const bang = fade("bang", face === "found" && !isDizzy);
		if (bang > 0) {
			const since = (now - this.faceSince) / 1000;
			const pop = isReduced ? 0 : since < 0.12 ? -2 : since < 0.22 ? 1 : 0;
			const bob = isReduced ? 0 : Math.sin(now / 420) > 0.6 ? -1 : 0;
			marks.push({ glyph: "bang", x: right, y: Math.max(0, top - 6) + pop + bob, color: "bang", alpha: bang });
		}

		// Error: a sweat drop slides down the side of the head now and then.
		const sweat = fade("sweat", face === "error");
		if (sweat > 0) {
			if (now >= this.sweatAt) {
				this.sweatStart = now;
				this.sweatAt = now + between(2400, 4200);
			}
			const age = (now - this.sweatStart) / 1200;
			if (isReduced) {
				marks.push({ glyph: "sweat", x: right - 1, y: top + 1, color: "sweat", alpha: sweat });
			} else if (age >= 0 && age <= 1) {
				marks.push({ glyph: "sweat", x: right - 1, y: top + 1 + Math.floor(age * 3), color: "sweat", alpha: sweat * (age > 0.7 ? (1 - age) / 0.3 : 1) });
			}
		}

		// Dizzy: two little stars circle the head.
		if (isDizzy && !isReduced) {
			const angle = now / 180;
			for (const offset of [0, Math.PI]) {
				marks.push({ glyph: "twinkle", x: 12 + Math.cos(angle + offset) * 6, y: top - 2 + Math.sin(angle + offset) * 1.5, color: "dizzy", alpha: 1 });
			}
		}
		return marks;
	}

	/** The pose for this frame. `dt` is in seconds and capped by the engine. */
	pose(now: number, dt: number, world: Surroundings): Pose {
		const shape = SHAPES[this.mascot.shape];
		const isReduced = world.isReduced;
		const face = this.face;

		// The face changes behind a quick blink, so the eyes never snap.
		const sinceFaceBlink = now - this.faceBlinkAt;
		if (sinceFaceBlink >= 70) this.shownFace = face;
		const transitionOpen = sinceFaceBlink < 140 ? Math.abs(sinceFaceBlink - 70) / 70 : 1;

		this.perk.target = world.isHovered && !isReduced ? 1 : 0;
		this.perk.step(dt);

		// Squash and stretch, breathing and a hop all move the body.
		let lift = 0;
		if (!isReduced) {
			lift = this.hopLift(now);
			if (now >= this.fidgetAt) {
				const roll = Math.random();
				if (roll < 0.4) this.hop(now, Math.random() < 0.3 ? 4 : 2);
				else if (roll < 0.75) this.wiggleStart = now;
				else this.glanceAt = now;
				this.fidgetAt = now + between(7000, 19_000);
			}
			// Writing presses on in small beats, like a pen.
			if (face === "writing" && now >= this.pulseAt) {
				this.squash.velocity += 2.2;
				this.pulseAt = now + between(380, 720);
			}
		}
		this.squash.step(dt);
		const breath = isReduced ? 0 : this.breath(now);

		// Lean: the shape's own tilt, a wiggle, a dizzy sway, and any push.
		const wiggleT = (now - this.wiggleStart) / 1000;
		const wiggle = !isReduced && wiggleT >= 0 && wiggleT < 0.8 ? Math.sin(wiggleT * Math.PI * 6) * 1.6 * (1 - wiggleT / 0.8) : 0;
		const sway = now < this.dizzyUntil && !isReduced ? Math.sin(now / 160) * 1.8 : 0;
		const shiver = face === "error" && !isReduced && (now / 1000) % 5 < 0.36 ? Math.sin(now / 28) * 0.9 : 0;
		this.lean.target = shape.tilt + wiggle + sway + shiver;
		this.lean.step(dt);
		this.lean.value = clamp(this.lean.value, -3, 3);

		const squash = this.squash.value;
		const scaleY = 1 - 0.3 * squash - 0.065 * breath + 0.07 * this.perk.value;
		const scaleX = 1 + 0.24 * squash + 0.025 * breath + 0.04 * this.perk.value;
		const width = this.widthSnap.of(clamp(shape.width * scaleX, 6, 22));
		const height = this.heightSnap.of(clamp(shape.height * scaleY, 6, 21), 0.55);
		const shear = this.shearSnap.of(this.lean.value, 0.6);

		// Gaze: the cursor when it is near, otherwise the face's own glance.
		const maxX = world.box.size >= 64 ? 2 : 1;
		let target = isReduced ? { x: 0, y: 0 } : this.workGlance(face, now);
		if (!isReduced && world.pointer !== null && now >= this.dizzyUntil) {
			const centerX = world.box.x + world.box.size / 2;
			const centerY = world.box.y + world.box.size * 0.55;
			const dx = world.pointer.x - centerX;
			const dy = world.pointer.y - centerY;
			const reach = Math.max(180, world.box.size * 3.2);
			if (Math.hypot(dx, dy) < reach) {
				const scale = Math.max(world.box.size * 0.9, 48);
				target = { x: clamp(dx / scale, -1, 1) * maxX, y: clamp(dy / scale, -1, 1) };
			}
		}
		const point = this.glanceAtPoint;
		if (point !== null && now >= point.from && now < point.until && !isReduced) target = { x: point.x * maxX, y: point.y };
		this.gazeX.target = clamp(target.x, -maxX, maxX);
		this.gazeY.target = clamp(target.y, -1, 1);
		if (now < this.annoyedUntil && now >= this.dizzyUntil) this.gazeX.target = maxX;
		this.gazeX.step(dt);
		this.gazeY.step(dt);

		// Eyes: the face's look, the blink and the move between faces.
		const { eyes, rowsCap } = this.eyesOf(this.shownFace, now, world.isHovered);
		const blink = eyes === "open" ? this.blinkOpenness(now, isReduced) : 1;
		const openRows = Math.round(Math.min(blink, transitionOpen) * rowsCap);
		const eyesShown: EyeLook = transitionOpen < 0.34 ? "closed" : eyes;

		const brows: BrowLook =
			now < this.dizzyUntil ? "none" : now < this.annoyedUntil ? "cross" : this.shownFace === "error" ? "worried" : "none";
		const mouth: MouthLook =
			now < this.dizzyUntil
				? "o"
				: now < this.annoyedUntil
					? "flat"
					: this.shownFace === "done"
						? "smile"
						: this.shownFace === "error"
							? "frown"
							: this.shownFace === "found"
								? "o"
								: shape.mouth;

		const scaleTop = height / shape.height;
		const liftPx = Math.round(lift);
		const top = Math.round(24 - liftPx - shape.top * scaleTop);
		const right = Math.round(12 + width / 2);
		return {
			shape: this.mascot.shape,
			color: this.mascot.color,
			accessory: this.mascot.accessory,
			width,
			height,
			shear,
			lift: liftPx,
			eyes: eyesShown,
			openRows,
			gazeX: this.gazeXSnap.of(this.gazeX.value),
			gazeY: this.gazeYSnap.of(this.gazeY.value),
			brows,
			mouth,
			blush: shape.blush || this.perk.value > 0.8,
			marks: this.marksOf(face, now, dt, top, right, isReduced),
		};
	}
}
