/**
 * The composer: a rounded field with the attach button on the left and a
 * round send button on the right. Attached images sit on a row above it. Enter sends and Shift+Enter adds a line; the
 * field grows with its text (CSS `field-sizing`). While a run is active,
 * the button stops it. A question from the claptrap docks right above it,
 * with its choices under number keys.
 */
import { Mount } from "@effect/ui";
import { Popover } from "@effect/ui-kit";
import { Option } from "effect";
import type { Ask } from "../../../shared/conversation-api.ts";
import type { Mascot } from "../../../shared/mascot.ts";
import { MAX_PROMPT_LENGTH } from "../../../shared/transcript.ts";
import { ComposerInput } from "../command.ts";
import { Message } from "../message.ts";
import { attachmentsOf, type DraftAttachment, type Model } from "../model.ts";
import { Icon, IconView, StopIcon } from "./icon.ts";
import { CHOICE_KEYS, titleWithKey } from "../keys.ts";
import { MascotView } from "../mascot/view.ts";
import { PasteImages } from "./paste.ts";
import { type H, Kbd, KbdFor, type Node } from "./shared.ts";

const formatSize = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

const typeLabel = (mime: string) => mime.replace("image/", "").toUpperCase();

/**
 * A white line that runs around the thumbnail as the upload goes. The rect
 * has a path length of 100, so the drawn share is the progress in percent.
 */
const UploadRing = (h: H, attachment: DraftAttachment): Node =>
	h
		.el("svg")
		.attrs({ "aria-hidden": "true", class: "upload-ring", viewBox: "0 0 58 58", "data-state": attachment.state })
		.children(
			h.el("rect").attrs({
				x: "1",
				y: "1",
				width: "56",
				height: "56",
				rx: "11",
				pathLength: "100",
				"stroke-dasharray": "100",
				"stroke-dashoffset": String(100 - Math.round(attachment.progress * 100)),
			}),
		);

/** One composer image: a thumbnail with its upload ring, and a card that opens on click. */
const AttachmentThumb = (h: H, attachment: DraftAttachment, isOpen: boolean): Node =>
	Popover(h, {
		key: `attachment-${attachment.localId}`,
		props: { open: isOpen, side: "top", align: "start", sideOffset: 10, collisionPadding: 12 },
		onEmit: {
			RequestedOpen: () => Message.RequestedOpenAttachmentCard({ localId: attachment.localId }),
			RequestedClose: () => Message.RequestedCloseAttachmentCard(),
			Settled: () => undefined,
		},
		view: (popover) =>
			h.li.key(attachment.localId).attr("data-state", attachment.state).class("attachment").children(
				popover
					.trigger({
						element: h.button
							.attrs({
								type: "button",
								"aria-label": `${attachment.name}, ${attachment.state === "uploading" ? "uploading" : attachment.state === "failed" ? "failed to upload" : "attached"}`,
								title: attachment.state === "failed" ? attachment.error : attachment.name,
							})
							.class("attachment-thumb"),
					})
					.children(h.img.attrs({ src: attachment.previewUrl, alt: "" }).class("attachment-img"), UploadRing(h, attachment)),
				h.button
					.attrs({ type: "button", "aria-label": `Remove ${attachment.name}`, title: "Remove" })
					.on("click", Message.ClickedRemoveAttachment({ localId: attachment.localId }))
					.class("attachment-remove")
					.children(IconView(h, Icon.cross, "icon-xs")),
				popover.portal(h.dialog)?.children(
					popover.positioner(h.div).class("menu-positioner").children(
						popover.popup(h.div).class("attachment-card").children(
							popover.title(h.h2).class("sr-only").children(attachment.name),
							h.button
								.attrs({ type: "button", "aria-label": "Open full screen", title: "Open full screen" })
								.on("click", Message.ClickedOpenLightbox({ src: attachment.previewUrl, name: attachment.name, mime: attachment.mime }))
								.class("attachment-card-preview")
								.children(h.img.attrs({ src: attachment.previewUrl, alt: attachment.name })),
							h.div.class("attachment-card-foot").children(
								h.div.class("attachment-card-text").children(
									h.p.class("attachment-card-name").children(attachment.name),
									h.p.class("attachment-card-meta").children(
										attachment.state === "failed" ? attachment.error : `${typeLabel(attachment.mime)} · ${formatSize(attachment.size)}`,
									),
								),
								h.a
									.attrs({ href: attachment.previewUrl, download: attachment.name, "aria-label": "Download", title: "Download" })
									.class("tool-button")
									.children(IconView(h, Icon.download, "icon-sm")),
								h.button
									.attrs({ type: "button", "aria-label": "Remove", title: "Remove" })
									.on("click", Message.ClickedRemoveAttachment({ localId: attachment.localId }))
									.class("tool-button")
									.children(IconView(h, Icon.trash, "icon-sm")),
							),
						),
					),
				),
			),
	});

/** The images in the composer, on their own row above the field. */
const AttachmentTray = (h: H, model: Model): ReadonlyArray<Node> => {
	const error = Option.getOrUndefined(model.maybeAttachError);
	const attachments = attachmentsOf(model);
	if (attachments.length === 0 && error === undefined) return [];
	return [
		h.div.key("tray").class("attachment-tray").children(
			attachments.length > 0 &&
				h.ul.attr("aria-label", "Attached images").class("attachment-list").children(
					...attachments.map((attachment) => AttachmentThumb(h, attachment, Option.contains(model.maybeAttachmentCard, attachment.localId))),
				),
			error !== undefined && h.p.attr("role", "alert").class("attachment-error").children(error),
		),
	];
};

/** A question the run waits on, docked above the composer. Its choices answer by number. */
export interface DockedAsk {
	readonly chatKey: string;
	readonly ask: Ask;
	readonly mascot: Mascot;
}

export const AskDock = (h: H, { chatKey, ask, mascot }: DockedAsk): Node => {
	const choices = ask.choices.slice(0, CHOICE_KEYS.length);
	return h.div.key(`dock-${ask.callId}`).attrs({ role: "group", "aria-label": `${mascot.name} asks` }).class("ask-dock").children(
		h.div.class("ask-dock-head").children(
			MascotView(h, { mascot, face: "found", size: "xs" }),
			h.span.class("ask-dock-who").children(`${mascot.name} asks`),
			h.span.class("ask-dock-hint").children(choices.length > 0 ? `Press 1–${choices.length}, or type an answer` : "Type your answer"),
		),
		h.p.class("ask-dock-question").children(ask.question),
		choices.length > 0 &&
			h.ol.class("ask-dock-choices").children(
				...choices.map((choice, index) =>
					h.li.key(choice).children(
						h.button
							.attr("type", "button")
							.on("click", Message.ClickedAskChoice({ chatKey, callId: ask.callId, text: choice }))
							.class("ask-choice")
							.children(h.kbd.class("ask-choice-key").children(CHOICE_KEYS[index] ?? ""), h.span.class("ask-choice-text").children(choice)),
					),
				),
			),
	);
};

export const Composer = (
	h: H,
	model: Model,
	options: {
		readonly placeholder: string;
		readonly variant: "hero" | "dock";
		/** The active run, which the button stops. */
		readonly maybeStop: Option.Option<{ readonly chatKey: string; readonly run: number }>;
		/** A run is active: a new message steers it, or waits in the queue. */
		readonly isWorking: boolean;
	},
): Node => {
	const attachments = attachmentsOf(model);
	const isUploading = attachments.some((attachment) => attachment.state === "uploading");
	const hasImages = attachments.some((attachment) => attachment.state === "ready");
	const isEmpty = model.draft.trim() === "" && !hasImages;
	// While a run is active, the button stops it until there is a message to send.
	const button = Option.match(Option.filter(options.maybeStop, () => isEmpty), {
		onNone: () =>
			h.button
				.attrs({ type: "submit", "aria-label": isUploading ? "Waiting for the upload" : "Send", title: isUploading ? "Waiting for the upload" : "Send" })
				.disabled(isEmpty || isUploading)
				.class("send-button")
				.children(IconView(h, Icon.arrowUp, "icon")),
		onSome: ({ chatKey, run }) =>
			h.button
				.attrs({ type: "button", "aria-label": "Stop", title: titleWithKey("Stop", "stop") })
				.on("click", Message.ClickedStop({ chatKey, run }))
				.class("send-button is-stop")
				.children(StopIcon(h)),
	});

	return h.form
		.on("submit", Message.SubmittedDraft())
		.attrs({ "data-variant": options.variant, "data-working": String(options.isWorking) })
		.class("composer")
		.children(
			...AttachmentTray(h, model),
			h.button
				.attrs({ type: "button", "aria-label": "Attach images", title: "Attach images" })
				.on("click", Message.ClickedAttach())
				.class("composer-plus")
				.children(IconView(h, Icon.plus, "icon")),
			h.label.attr("for", "composer-input").class("sr-only").children("Message"),
			h.textarea
				.ref(ComposerInput)
				.onMount(PasteImages({}).pipe(Mount.map((files) => Message.AddedFiles({ files: [...files] }))))
				.attrs({
					id: "composer-input",
					name: "prompt",
					placeholder: options.placeholder,
					rows: "1",
					maxlength: String(MAX_PROMPT_LENGTH),
					enterkeyhint: "send",
				})
				.value(model.draft)
				.on("focus", Message.FocusedComposer())
				.on("blur", Message.BlurredComposer())
				.on("input", ({ value }) => Message.ChangedDraft({ value }))
				// Enter sends, or steers an active run. Cmd+Enter or Ctrl+Enter queues behind it. Shift+Enter adds a line.
				.on(
					"keydown",
					({ key, shift, composing, meta, ctrl }) =>
						key !== "Enter" || shift || composing
							? undefined
							: meta || ctrl
								? Message.SubmittedDraftToQueue()
								: Message.SubmittedDraft(),
					{ preventDefault: true },
				)
				.class("composer-input"),
			button,
		);
};

/**
 * The vim-like mode under the composer: insert while it has focus, where keys
 * type, and normal otherwise, where keys drive the app. In insert mode it
 * shows how Enter and ⌘ Enter send, in this same row, so the composer itself
 * never changes size. The labels stay the same while a run works, where
 * "send now" steers it, so the row never moves. Home has no queue.
 */
export const ModeHint = (h: H, model: Model, place: "home" | "chat" = "home"): Node =>
	h.p.attr("aria-hidden", "true").attr("data-mode", model.isComposerFocused ? "insert" : "normal").class("mode-hint").children(
		h.span.class("mode-name").children(model.isComposerFocused ? "Insert" : "Normal"),
		...(model.isComposerFocused
			? [
					h.span.class("mode-tip").children(KbdFor(h, "steer"), place === "home" ? " send" : model.settings.enterMode === "steer" ? " send now" : " queue"),
					place !== "home" && h.span.class("mode-tip").children(KbdFor(h, "queue"), model.settings.enterMode === "steer" ? " queue" : " send now"),
					h.span.class("mode-tip").children(Kbd(h, "Escape"), " leave"),
				]
			: [
					h.span.class("mode-tip").children(KbdFor(h, "insert"), " type"),
					h.span.class("mode-tip").children(KbdFor(h, "palette"), " switch"),
					h.span.class("mode-tip").children(KbdFor(h, "help"), " shortcuts"),
				]),
	);
