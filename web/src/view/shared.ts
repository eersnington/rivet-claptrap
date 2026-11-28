import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Attachment } from "../../../shared/transcript.ts";
import { type KeyAction, keyCaps, keysFor } from "../keys.ts";
import { Message } from "../message.ts";
import { uploadUrl } from "../model.ts";

/** Seconds for anything a person waits on: "7s", "1m 04s". */
export const formatWait = (ms: number) => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
};

/** A day and time as a chat shows it above a turn: "Friday 7:48 AM", or "Today 7:48 AM". */
export const formatStamp = (at: number, now: number) => {
	const date = new Date(at);
	const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	if (at >= today.getTime()) return `Today ${time}`;
	if (at >= today.getTime() - 6 * 86_400_000) return `${date.toLocaleDateString(undefined, { weekday: "long" })} ${time}`;
	return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
};

/**
 * A site's favicon on a letter tile. The icon is the tile's background, so
 * the letter shows until it loads and stays when the site has none or the
 * load fails; a broken image never shows.
 */
export const Favicon = <M>(h: Html.H<M>, host: string, className = "favicon") => {
	const bare = host.replace(/^www\./, "");
	const letter = bare.endsWith("wikipedia.org") ? "W" : (bare[0] ?? "?").toUpperCase();
	return h.span
		.attr("aria-hidden", "true")
		.class(className)
		.children(
			h.span.class("favicon-letter").children(letter),
			h.span.class("favicon-img").style({ backgroundImage: `url("https://${host}/favicon.ico")` }),
		);
};

/** The app's builder, and anything a view can place. */
export type H = Html.H<Message>;
export type Node = View.Input<Message>;

/** Key caps for a key spec, such as "M-k" as ⌘ K. */
export const Kbd = (h: H, spec: string, className = ""): Node =>
	h.span.attr("aria-hidden", "true").class(`kbd-group ${className}`.trim()).children(...keyCaps(spec).map((cap) => h.kbd.class("kbd").children(cap)));

/** Key caps for an action's first key. */
export const KbdFor = (h: H, action: KeyAction, className = ""): Node => Kbd(h, keysFor(action)[0] ?? "", className);

/** Sent images, as thumbnails that open full screen. */
export const ImageStrip = (h: H, attachments: ReadonlyArray<Attachment>): Node =>
	attachments.length === 0
		? null
		: h.ul.attr("aria-label", "Images").class("image-strip").children(
				...attachments.map((attachment) =>
					h.li.key(attachment.id).children(
						h.button
							.attrs({ type: "button", "aria-label": `Open ${attachment.name}`, title: attachment.name })
							.on("click", Message.ClickedOpenLightbox({ src: uploadUrl(attachment), name: attachment.name, mime: attachment.mime }))
							.class("image-strip-item")
							.children(h.img.attrs({ src: uploadUrl(attachment), alt: attachment.name, loading: "lazy" })),
					),
				),
			);
