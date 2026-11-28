import type { Html } from "@effect/ui/html";

/** SVG path data on a 16 by 16 grid. */
export type IconPaths = ReadonlyArray<string>;

export const Icon = {
	search: ["M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z", "M13.5 13.5l-3.3-3.3"],
	read: ["M2.5 3.5h3.5A2 2 0 0 1 8 5.5v8a1.5 1.5 0 0 0-1.5-1.5h-4z", "M13.5 3.5H10a2 2 0 0 0-2 2v8a1.5 1.5 0 0 1 1.5-1.5h4z"],
	fetch: ["M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z", "M2.2 8h11.6", "M8 2c1.6 1.7 2.4 3.7 2.4 6S9.6 12.3 8 14C6.4 12.3 5.6 10.3 5.6 8S6.4 3.7 8 2z"],
	calculate: ["M4.5 2.8v4M2.5 4.8h4", "M9.5 4.8h4", "M3 10.2l3 3M6 10.2l-3 3", "M9.5 10.5h4M9.5 12.9h4"],
	tool: ["M9.8 2.6a3.4 3.4 0 0 0-3.1 4.6l-4.2 4.2 2.1 2.1 4.2-4.2a3.4 3.4 0 0 0 4.6-3.1l-2 2-2.1-.5-.5-2.1z"],
	check: ["M3.5 8.5l3 3 6-7"],
	cross: ["M4.5 4.5l7 7M11.5 4.5l-7 7"],
	arrowUp: ["M8 13V3.5", "M4 7.5l4-4 4 4"],
	clock: ["M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z", "M8 4.8V8l2.2 1.4"],
	pencil: ["M10.6 3.2l2.2 2.2-7.3 7.3-2.9.7.7-2.9z"],
	/** Sliders, for settings, so it never reads as the sun of the theme switch. */
	sliders: ["M2.5 4.5h5.2M11.3 4.5h2.2", "M2.5 11.5h2.2M8.3 11.5h5.2", "M9.5 6.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z", "M6.5 13.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"],
	more: ["M3.5 8h.01M8 8h.01M12.5 8h.01"],
	pause: ["M5.5 3.5v9M10.5 3.5v9"],
	play: ["M5 3.2v9.6L12.6 8z"],
	download: ["M8 2.5v8", "M4.5 7.5 8 11l3.5-3.5", "M3 13.5h10"],
	trash: ["M3 4.5h10", "M6.5 4.5V3h3v1.5", "M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2"],
	arrowRight: ["M3 8h9.5", "M9 4.5 12.5 8 9 11.5"],
	chevron: ["M6 3.5 10.5 8 6 12.5"],
	chevronDown: ["M4 6l4 4 4-4"],
	sidebar: ["M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z", "M6.2 2.5v11"],
	/** A profile card: the claptrap panel, so it never reads as a second sidebar toggle. */
	panel: ["M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z", "M6 8.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8z", "M3.9 11c.4-.9 1.2-1.4 2.1-1.4s1.7.5 2.1 1.4", "M9.6 6.5h2.2M9.6 9h1.6"],
	menu: ["M2.5 4.5h11M2.5 8h11M2.5 11.5h11"],
	copy: ["M6 5.5h6.5a.5.5 0 0 1 .5.5v6.5a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V6a.5.5 0 0 1 .5-.5z", "M3 10.5V3.5a.5.5 0 0 1 .5-.5h7"],
	retry: ["M13 8a5 5 0 1 1-1.5-3.5", "M13 2.5v3h-3"],
	sun: [
		"M8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
		"M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1",
	],
	moon: ["M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8z"],
	plus: ["M8 3.5v9M3.5 8h9"],
	share: ["M8 10V2.5", "M5 5.2 8 2.3l3 2.9", "M3.5 8.5v4a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-4"],
	bell: ["M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3z", "M6.5 14a1.6 1.6 0 0 0 3 0"],
	shuffle: ["M2.5 4.5h2.3c3.4 0 3.9 7 7.4 7h1.3", "M2.5 11.5h2.3c1.2 0 2-.9 2.6-2", "M9.2 6.5c.6-1.1 1.4-2 2.6-2h1.4", "M11.8 2.8l1.7 1.7-1.7 1.7", "M11.8 9.8l1.7 1.7-1.7 1.7"],
	arrowUpRight: ["M5 11 11 5", "M6 5h5v5"],
	/** A plug, for MCP servers. */
	plug: ["M6 2.5v3M10 2.5v3", "M4.5 5.5h7V8a3.5 3.5 0 0 1-7 0z", "M8 11.5v2"],
	dice: ["M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z", "M5.6 5.6h.01M10.4 5.6h.01M8 8h.01M5.6 10.4h.01M10.4 10.4h.01"],
} satisfies Record<string, IconPaths>;

/** A line icon. `className` sets its size; it inherits the text color. */
export const IconView = <M>(h: Html.H<M>, paths: IconPaths, className = "icon") =>
	h
		.el("svg")
		.attrs({
			"aria-hidden": "true",
			viewBox: "0 0 16 16",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			class: className,
		})
		.children(...paths.map((path) => h.el("path").attr("d", path)));

/** A filled square, for the stop button. */
export const StopIcon = <M>(h: Html.H<M>) =>
	h
		.el("svg")
		.attrs({ "aria-hidden": "true", viewBox: "0 0 16 16", class: "icon" })
		.children(h.el("rect").attrs({ x: "4.5", y: "4.5", width: "7", height: "7", rx: "1.6", fill: "currentColor" }));
