/**
 * Runs every mascot on the page from one `requestAnimationFrame` loop,
 * outside the Effect UI model. The model only says which mascot and face to
 * show; this module owns the motion. A mascot off screen skips its frames,
 * the loop stops when no mascot is mounted, and a frame that draws the same
 * pixels as the last one skips the canvas.
 */
import type { Mascot } from "../../../shared/mascot.ts";
import { MascotLife } from "./behavior.ts";
import type { FaceState } from "./face.ts";
import { MARKS } from "./palette.ts";
import { type Frame, GRID, renderPose, restingPose } from "./sprite.ts";

interface Instance {
	readonly canvas: HTMLCanvasElement;
	readonly context: CanvasRenderingContext2D;
	readonly image: ImageData;
	readonly frame: Frame;
	readonly shown: Frame;
	readonly life: MascotLife;
	readonly detach: () => void;
	isVisible: boolean;
	isHovered: boolean;
	box: { x: number; y: number; size: number };
	boxAt: number;
}

const instances = new Set<Instance>();
let frameId = 0;
let lastTime = 0;
let pointer: { x: number; y: number } | null = null;
let pointerAt = 0;

/** Eyes return to their own business once the pointer rests this long. */
const POINTER_REST_MS = 3000;

/** Mascots this close to one that reacts glance at it, the farther ones a little later. */
const NEIGHBOUR_REACH = 260;
let boxesStale = true;

/** Boxes refresh at least this often, so a mascot that moved with the layout tracks the pointer right. */
const BOX_REFRESH_MS = 400;

const reducedMotion = typeof matchMedia === "undefined" ? undefined : matchMedia("(prefers-reduced-motion: reduce)");

const themeOf = () => (document.documentElement.dataset["theme"] === "light" ? "light" : "dark");

const onPointerMove = (event: PointerEvent) => {
	pointer = { x: event.clientX, y: event.clientY };
	pointerAt = performance.now();
};
const onPointerAway = () => {
	pointer = null;
};
const onLayoutChange = () => {
	boxesStale = true;
};

const visibility =
	typeof IntersectionObserver === "undefined"
		? undefined
		: new IntersectionObserver((entries) => {
				for (const entry of entries) {
					for (const instance of instances) {
						if (instance.canvas === entry.target) instance.isVisible = entry.isIntersecting;
					}
				}
			});

const listen = () => {
	window.addEventListener("pointermove", onPointerMove, { passive: true });
	document.documentElement.addEventListener("pointerleave", onPointerAway);
	window.addEventListener("blur", onPointerAway);
	window.addEventListener("scroll", onLayoutChange, { passive: true, capture: true });
	window.addEventListener("resize", onLayoutChange, { passive: true });
};

const unlisten = () => {
	window.removeEventListener("pointermove", onPointerMove);
	document.documentElement.removeEventListener("pointerleave", onPointerAway);
	window.removeEventListener("blur", onPointerAway);
	window.removeEventListener("scroll", onLayoutChange, { capture: true });
	window.removeEventListener("resize", onLayoutChange);
};

const draw = (instance: Instance) => {
	let isSame = true;
	for (let index = 0; index < instance.frame.length; index++) {
		if (instance.frame[index] !== instance.shown[index]) {
			isSame = false;
			break;
		}
	}
	if (isSame) return;
	instance.shown.set(instance.frame);
	instance.image.data.set(new Uint8ClampedArray(instance.frame.buffer));
	instance.context.putImageData(instance.image, 0, 0);
};

const tick = (time: number) => {
	// A long gap, such as a hidden tab coming back, counts as one short frame.
	const dt = Math.min(0.05, Math.max(0, (time - lastTime) / 1000));
	lastTime = time;
	const now = performance.now();
	const marks = MARKS[themeOf()];
	const isReduced = reducedMotion?.matches === true;
	for (const instance of instances) {
		if (!instance.isVisible) continue;
		if (boxesStale || now - instance.boxAt > BOX_REFRESH_MS) {
			const rect = instance.canvas.getBoundingClientRect();
			instance.box = { x: rect.left, y: rect.top, size: rect.width };
			instance.boxAt = now;
		}
		const pose = instance.life.pose(now, dt, {
			pointer: now - pointerAt < POINTER_REST_MS ? pointer : null,
			box: instance.box,
			isHovered: instance.isHovered,
			isReduced,
		});
		renderPose(instance.frame, pose, marks);
		draw(instance);
	}
	boxesStale = false;
	frameId = instances.size > 0 ? requestAnimationFrame(tick) : 0;
};

/** A mounted mascot: change what it shows, or stop it. */
export interface MascotHandle {
	readonly set: (mascot: Mascot, face: FaceState) => void;
	readonly stop: () => void;
}

/** Paints a still mascot at once, so a new canvas is never blank for a frame. */
export const paintStill = (canvas: HTMLCanvasElement, mascot: Mascot) => {
	const context = canvas.getContext("2d");
	if (context === null) return;
	const frame: Frame = new Uint32Array(GRID * GRID);
	renderPose(frame, restingPose(mascot.shape, mascot.color, mascot.accessory), MARKS[themeOf()]);
	const image = context.createImageData(GRID, GRID);
	image.data.set(new Uint8ClampedArray(frame.buffer));
	context.putImageData(image, 0, 0);
};

/** Brings a canvas to life. The canvas must be `GRID` pixels square; CSS scales it by whole numbers. */
export const startMascot = (canvas: HTMLCanvasElement, mascot: Mascot, face: FaceState): MascotHandle => {
	const context = canvas.getContext("2d");
	if (context === null) return { set: () => {}, stop: () => {} };
	const now = performance.now();
	const onEnter = () => {
		instance.isHovered = true;
	};
	const onLeave = () => {
		instance.isHovered = false;
	};
	const onDown = () => {
		if (reducedMotion?.matches === true) return;
		const now = performance.now();
		instance.life.press(now);
		const centerX = instance.box.x + instance.box.size / 2;
		const centerY = instance.box.y + instance.box.size / 2;
		for (const other of instances) {
			if (other === instance || !other.isVisible) continue;
			const dx = centerX - (other.box.x + other.box.size / 2);
			const dy = centerY - (other.box.y + other.box.size / 2);
			const distance = Math.hypot(dx, dy);
			if (distance < NEIGHBOUR_REACH) other.life.glanceToward(dx, dy, now + 120 + distance * 1.6);
		}
	};
	const onMove = (event: PointerEvent) => {
		if (reducedMotion?.matches !== true && Math.abs(event.movementX) > 2) instance.life.push(event.movementX);
	};
	canvas.addEventListener("pointerenter", onEnter);
	canvas.addEventListener("pointerleave", onLeave);
	canvas.addEventListener("pointerdown", onDown);
	canvas.addEventListener("pointermove", onMove);

	const instance: Instance = {
		canvas,
		context,
		image: context.createImageData(GRID, GRID),
		frame: new Uint32Array(GRID * GRID),
		shown: new Uint32Array(GRID * GRID),
		life: new MascotLife(mascot, face, now),
		isVisible: visibility === undefined,
		isHovered: false,
		box: { x: 0, y: 0, size: 0 },
		boxAt: Number.NEGATIVE_INFINITY,
		detach: () => {
			canvas.removeEventListener("pointerenter", onEnter);
			canvas.removeEventListener("pointerleave", onLeave);
			canvas.removeEventListener("pointerdown", onDown);
			canvas.removeEventListener("pointermove", onMove);
		},
	};
	// A new canvas starts with whatever was painted before, so the first diff is against nothing.
	instance.shown.fill(1);

	if (instances.size === 0) listen();
	instances.add(instance);
	visibility?.observe(canvas);
	boxesStale = true;
	if (frameId === 0) {
		lastTime = performance.now();
		frameId = requestAnimationFrame(tick);
	}

	return {
		set: (next, nextFace) => instance.life.set(next, nextFace, performance.now()),
		stop: () => {
			instance.detach();
			visibility?.unobserve(canvas);
			instances.delete(instance);
			if (instances.size === 0) {
				unlisten();
				if (frameId !== 0) cancelAnimationFrame(frameId);
				frameId = 0;
			}
		},
	};
};
