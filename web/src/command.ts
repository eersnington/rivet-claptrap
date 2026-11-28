import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Command, Component } from "@effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "@effect/ui/html";
import { Clock, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Effort, ModelId, SendMode } from "../../shared/conversation-api.ts";
import { MASCOT_ACCESSORIES, MASCOT_COLORS, MASCOT_NAMES, MASCOT_SHAPES, Mascot } from "../../shared/mascot.ts";
import { Attachment } from "../../shared/transcript.ts";
import { Chats } from "./client.ts";
import { mcpCommandsLayer } from "./mcp.ts";
import { COPIED_FOR, RECENT_STORAGE_KEY, SETTINGS_STORAGE_KEY, THEME_STORAGE_KEY } from "./constant.ts";
import { Message } from "./message.ts";
import { RecentChats, Settings, Theme } from "./model.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The composer's field, so a command can focus it. */
export const ComposerInput = Html.ref("ComposerInput", "textarea");

// PAGE

/** The agent switcher's filter field. */
export const PaletteInput = Html.ref("PaletteInput", "input");

/** Focuses the composer. A missing composer is not an error. */
export const focusComposer = () => HtmlCommand.focus(ComposerInput, () => Component.noop);

/** Leaves the composer, back to normal mode. */
export const blurComposer = () => HtmlCommand.blur(ComposerInput, () => Component.noop);

export const focusPalette = () => HtmlCommand.focus(PaletteInput, () => Component.noop);

/** The title field of a sidebar row while it is renamed. */
export const RenameInput = Html.ref("RenameInput", "input");

export const focusRename = () => HtmlCommand.focus(RenameInput, () => Component.noop);

/** How long the first key of a sequence such as "g g" waits for the second. */
const KEY_SEQUENCE_WINDOW = "800 millis";

export const WaitKeySequence = Command.make("WaitKeySequence", { args: { count: Schema.Number } }, ({ count }) =>
	Effect.sleep(KEY_SEQUENCE_WINDOW).pipe(Effect.as(Message.ExpiredKeySequence({ count }))),
);

export const ScrollMove = Schema.Literals(["down", "up", "halfDown", "halfUp", "top", "bottom"]);
export type ScrollMove = typeof ScrollMove.Type;

/** How far one j or k press scrolls. */
const SCROLL_LINE = 72;

/** Scrolls the chat by a line, half a page, or to an end. */
export const ScrollChat = Command.make("ScrollChat", { args: { move: ScrollMove } }, ({ move }) =>
	Effect.sync(() => {
		const root = document.querySelector(".chat-scroll");
		if (root === null) return;
		const half = Math.round(root.clientHeight / 2);
		switch (move) {
			case "down":
				return root.scrollBy({ top: SCROLL_LINE, behavior: "instant" });
			case "up":
				return root.scrollBy({ top: -SCROLL_LINE, behavior: "instant" });
			case "halfDown":
				return root.scrollBy({ top: half, behavior: "smooth" });
			case "halfUp":
				return root.scrollBy({ top: -half, behavior: "smooth" });
			case "top":
				return root.scrollTo({ top: 0, behavior: "smooth" });
			case "bottom":
				return root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
		}
	}).pipe(Effect.as(Component.noop)),
);

/**
 * Scrolls the page to its end after the next paint. With `onlyIfNear`, it
 * scrolls only when the reader is already near the end, so it never pulls
 * someone away from what they read.
 */
export const ScrollToEnd = Command.make(
	"ScrollToEnd",
	{ args: { smooth: Schema.Boolean, onlyIfNear: Schema.Boolean } },
	({ smooth, onlyIfNear }) =>
		Effect.callback<void>((resume) => {
			requestAnimationFrame(() => {
				const root = document.querySelector(".chat-scroll") ?? document.scrollingElement ?? document.documentElement;
				const distance = root.scrollHeight - root.scrollTop - root.clientHeight;
				if (!onlyIfNear || distance < 320) {
					root.scrollTo({ top: root.scrollHeight, behavior: smooth ? "smooth" : "instant" });
				}
				resume(Effect.void);
			});
		}).pipe(Effect.as(Component.noop)),
);

// SHELL

/** Saves the bookmarks. A failed save loses no chat. */
export const SaveRecent = Command.make("SaveRecent", { args: { recent: RecentChats } }, ({ recent }) =>
	Effect.gen(function* () {
		const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, RecentChats);
		yield* store.set(RECENT_STORAGE_KEY, recent);
	}).pipe(Effect.ignore, Effect.provide(BrowserKeyValueStore.layerLocalStorage), Effect.as(Component.noop)),
);

/** Applies the theme to the document and saves it. `index.html` applies the saved one before the app starts. */
export const SaveTheme = Command.make("SaveTheme", { args: { theme: Theme } }, ({ theme }) =>
	Effect.gen(function* () {
		document.documentElement.dataset["theme"] = theme;
		const store = yield* KeyValueStore.KeyValueStore;
		yield* store.set(THEME_STORAGE_KEY, theme);
	}).pipe(Effect.ignore, Effect.provide(BrowserKeyValueStore.layerLocalStorage), Effect.as(Component.noop)),
);

/** Saves this browser's settings. A failed save only loses them on reload. */
export const SaveSettings = Command.make("SaveSettings", { args: { settings: Settings } }, ({ settings }) =>
	Effect.gen(function* () {
		const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Settings);
		yield* store.set(SETTINGS_STORAGE_KEY, settings);
	}).pipe(Effect.ignore, Effect.provide(BrowserKeyValueStore.layerLocalStorage), Effect.as(Component.noop)),
);

/** A key for the next agent, so the home page can show its mascot before it exists. */
export const GenerateNextKey = Command.make("GenerateNextKey", { args: {} }, () =>
	Effect.sync(() => Message.GeneratedNextKey({ key: crypto.randomUUID() })),
);

/** Stamps a new chat with the time, so `update` stays pure. */
export const StampNewChat = Command.make(
	"StampNewChat",
	{ args: { chatKey: Schema.String, prompt: Schema.String, attachments: Schema.Array(Attachment) } },
	({ chatKey, prompt, attachments }) =>
		Clock.currentTimeMillis.pipe(Effect.map((at) => Message.CompletedStampNewChat({ chatKey, prompt, at, attachments }))),
);

// ATTACHMENTS

/** The image types the server takes, which the model can read. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** The largest image the page uploads. The model takes 10 MB after base64, which is about 7.5 MB of file. */
export const MAX_IMAGE_BYTES = 7_500_000;

/** Opens the file picker for images. */
export const pickImages = () =>
	HtmlFiles.pick((picked) => Message.AddedFiles({ files: [...picked.files] }), { accept: [...IMAGE_TYPES], multiple: true });

/**
 * Uploads one image and reports as it goes: a local preview at once, the
 * share of bytes sent, then the server's record or the error. `chatKey` is
 * the chat that keeps the image: the open chat, or the next one on the home
 * page. Upload progress needs `XMLHttpRequest`, since `fetch` reports none.
 */
export const UploadImage = Command.make(
	"UploadImage",
	{ args: { file: Schema.instanceOf(File), scope: Schema.String, chatKey: Schema.String }, stream: true },
	({ file, scope, chatKey }) =>
		Stream.callback<Message>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const localId = crypto.randomUUID();
					Queue.offerUnsafe(
						queue,
						Message.StartedUpload({ localId, scope, name: file.name, mime: file.type, size: file.size, previewUrl: URL.createObjectURL(file) }),
					);
					const request = new XMLHttpRequest();
					request.open("POST", "/uploads");
					request.setRequestHeader("Content-Type", file.type);
					request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
					request.setRequestHeader("X-Chat-Key", chatKey);
					request.upload.onprogress = (event) => {
						if (event.lengthComputable) Queue.offerUnsafe(queue, Message.ProgressedUpload({ localId, progress: event.loaded / event.total }));
					};
					const finish = (message: Message) => {
						Queue.offerUnsafe(queue, message);
						Queue.endUnsafe(queue);
					};
					request.onload = () => {
						const body = parseJson(request.responseText);
						const decoded = Schema.decodeUnknownOption(Attachment)(body);
						if (request.status === 200 && Option.isSome(decoded)) finish(Message.SucceededUpload({ localId, attachment: decoded.value }));
						else finish(Message.FailedUpload({ localId, error: errorOf(body) ?? `The upload failed (${request.status}).` }));
					};
					request.onerror = () => finish(Message.FailedUpload({ localId, error: "The upload failed. Check the connection." }));
					request.send(file);
					return request;
				}),
				(request) => Effect.sync(() => request.readyState !== XMLHttpRequest.DONE && request.abort()),
			),
		),
);

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

const errorOf = (body: unknown) =>
	typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : undefined;

/** Frees a composer image's local preview once nothing shows it. */
export const RevokePreview = Command.make("RevokePreview", { args: { url: Schema.String } }, ({ url }) =>
	Effect.sync(() => URL.revokeObjectURL(url)).pipe(Effect.as(Component.noop)),
);

// MASCOT

const pickOne = <A>(items: ReadonlyArray<A>) => items[Math.floor(Math.random() * items.length)]!;

/** A whole new mascot at random. Most wear nothing. */
export const RollMascot = Command.make("RollMascot", { args: {} }, () =>
	Effect.sync(() =>
		Message.RolledMascot({
			mascot: {
				shape: pickOne(MASCOT_SHAPES),
				color: pickOne(MASCOT_COLORS),
				accessory: Math.random() < 0.4 ? pickOne(MASCOT_ACCESSORIES.slice(1)) : "none",
				name: pickOne(MASCOT_NAMES),
			},
		}),
	),
);

/** A chat call that returns nothing: it reports only a failure, and the agent comes back as an event. */
const agentChange = (chatKey: string, call: Effect.Effect<unknown, unknown>) =>
	call.pipe(
		Effect.as(Component.noop),
		Effect.catch((error) => Effect.succeed(Message.FailedAgentChange({ chatKey, error: messageOf(error) }))),
	);

/** Saves run one at a time, in order, so the last pick is the one the server keeps. */
export class SetMascot extends Command.Service<SetMascot>()("SetMascot", {
	args: { chatKey: Schema.String, mascot: Mascot },
	success: Schema.Union([Message, Component.Noop]),
	mode: "queue",
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, mascot }) => agentChange(chatKey, chats.handle(chatKey).SetMascot({ mascot }))),
	);
}

/** Gives a claptrap the title the user typed. A later automatic title does not replace it. */
export class RenameChat extends Command.Service<RenameChat>()("RenameChat", {
	args: { chatKey: Schema.String, title: Schema.String, previous: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, title, previous }) =>
			chats
				.handle(chatKey)
				.Rename({ title })
				.pipe(
					Effect.as(Component.noop),
					Effect.catch(() => Effect.succeed(Message.FailedRename({ chatKey, previous }))),
				),
		),
	);
}

/** Deletes a claptrap: its run stops, its routines end, and it leaves every sidebar. */
export class DeleteChat extends Command.Service<DeleteChat>()("DeleteChat", {
	args: { chatKey: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey }) =>
			chats
				.handle(chatKey)
				.Delete()
				.pipe(
					Effect.as(Message.SucceededDelete({ chatKey })),
					Effect.catch((error) => Effect.succeed(Message.FailedDelete({ chatKey, error: messageOf(error) }))),
				),
		),
	);
}

// COMPOSER

/** The browser's time zone, so "every morning" means the user's morning. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Sends a message. The first one creates the agent. `sendId` makes the send
 * idempotent on the server.
 */
/**
 * Sends a message. A new claptrap's first message carries `model` when the
 * reader's default differs from the server's, so the model is set before the
 * first run starts.
 */
export class SendMessage extends Command.Service<SendMessage>()("SendMessage", {
	args: { chatKey: Schema.String, prompt: Schema.String, mode: SendMode, model: Schema.optionalKey(ModelId), attachments: Schema.Array(Attachment) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, prompt, mode, model, attachments }) =>
			(model === undefined ? Effect.void : chats.handle(chatKey).SetModel({ model }).pipe(Effect.ignore))
				.pipe(
					Effect.andThen(
						chats.handle(chatKey).Send({
							sendId: crypto.randomUUID(),
							prompt,
							mode,
							timeZone: timeZone(),
							...(attachments.length === 0 ? {} : { attachments }),
						}),
					),
				)
				.pipe(
					Effect.map((outcome) => Message.SucceededSend({ chatKey, prompt, outcome })),
					Effect.catch((error) => Effect.succeed(Message.FailedSend({ chatKey, prompt, error: messageOf(error) }))),
				),
		),
	);
}

/** Answers the question the agent asked. */
export class AnswerAsk extends Command.Service<AnswerAsk>()("AnswerAsk", {
	args: { chatKey: Schema.String, callId: Schema.String, text: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, callId, text }) => agentChange(chatKey, chats.handle(chatKey).Answer({ callId, text }))),
	);
}

/** Takes a waiting message out of the inbox. */
export class RemoveQueued extends Command.Service<RemoveQueued>()("RemoveQueued", {
	args: { chatKey: Schema.String, sendId: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, sendId }) => agentChange(chatKey, chats.handle(chatKey).Unqueue({ sendId }))),
	);
}

export class StopRun extends Command.Service<StopRun>()("StopRun", {
	args: { chatKey: Schema.String, run: Schema.Number },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, run }) =>
			chats
				.handle(chatKey)
				.Stop({ run })
				.pipe(
					Effect.as(Component.noop),
					Effect.catch((error) => Effect.succeed(Message.FailedStop({ chatKey, error: messageOf(error) }))),
				),
		),
	);
}

// ANSWER

export const CopyText = Command.make("CopyText", { args: { runKey: Schema.String, text: Schema.String } }, ({ runKey, text }) =>
	Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
		Effect.as(Message.CopiedAnswer({ runKey })),
		Effect.catch(() => Effect.succeed(Component.noop)),
	),
);

/** Ends the "Copied" state of the copy button. */
export const WaitBeforeCopiedReset = Command.make("WaitBeforeCopiedReset", { args: { runKey: Schema.String } }, ({ runKey }) =>
	Effect.sleep(COPIED_FOR).pipe(Effect.as(Message.ExpiredCopied({ runKey }))),
);

// CHAT

/** Reads the whole chat: its transcript, its agent and the model call that streams now. A chat with no runs is missing. */
export class LoadChat extends Command.Service<LoadChat>()("LoadChat", {
	args: { chatKey: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey }) =>
			chats
				.handle(chatKey)
				.GetChat()
				.pipe(
					Effect.map(({ items, streaming, agent }) =>
						items.length === 0 && agent.inbox.length === 0
							? Message.FailedLoadChat({ chatKey, error: "No chat has this link.", isMissing: true })
							: Message.SucceededLoadChat({ chatKey, items, agent, maybeLive: Option.fromNullishOr(streaming) }),
					),
					Effect.catch((error) =>
						Effect.succeed(Message.FailedLoadChat({ chatKey, error: messageOf(error), isMissing: false })),
					),
				),
		),
	);
}

// AGENT

/** Clears the agent's notice once the page has shown it. */
export class MarkSeen extends Command.Service<MarkSeen>()("MarkSeen", {
	args: { chatKey: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(Chats.useSync((chats) => ({ chatKey }) => agentChange(chatKey, chats.handle(chatKey).Seen())));
}

export class SetModel extends Command.Service<SetModel>()("SetModel", {
	args: { chatKey: Schema.String, model: ModelId },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, model }) => agentChange(chatKey, chats.handle(chatKey).SetModel({ model }))),
	);
}

export class SetEffort extends Command.Service<SetEffort>()("SetEffort", {
	args: { chatKey: Schema.String, effort: Effort },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, effort }) => agentChange(chatKey, chats.handle(chatKey).SetEffort({ effort }))),
	);
}

export class SetRoutineEnabled extends Command.Service<SetRoutineEnabled>()("SetRoutineEnabled", {
	args: { chatKey: Schema.String, id: Schema.String, enabled: Schema.Boolean },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, id, enabled }) =>
			agentChange(chatKey, chats.handle(chatKey).SetRoutineEnabled({ id, enabled })),
		),
	);
}

export class DeleteRoutine extends Command.Service<DeleteRoutine>()("DeleteRoutine", {
	args: { chatKey: Schema.String, id: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Chats.useSync((chats) => ({ chatKey, id }) => agentChange(chatKey, chats.handle(chatKey).DeleteRoutine({ id }))),
	);
}

/** Asks the browser for permission to show notifications. */
export const RequestNotifications = Command.make("RequestNotifications", { args: {} }, () =>
	Effect.tryPromise(() => Notification.requestPermission()).pipe(
		Effect.map((permission) => Message.CompletedNotificationPermission({ permission })),
		Effect.catch(() => Effect.succeed(Message.CompletedNotificationPermission({ permission: "unsupported" }))),
	),
);

/** Shows a browser notification about an agent. Clicking it opens the agent's chat. */
export const NotifyAgent = Command.make(
	"NotifyAgent",
	{ args: { chatKey: Schema.String, title: Schema.String, body: Schema.String } },
	({ chatKey, title, body }) =>
		Effect.sync(() => {
			const notification = new Notification(title, { body, tag: chatKey });
			notification.onclick = () => {
				window.focus();
				window.location.assign(`/c/${chatKey}`);
			};
		}).pipe(Effect.ignore, Effect.as(Component.noop)),
);

/** Every Command that reaches a chat, over the app's one `Chats`. */
export const commandsLayer = Layer.mergeAll(
	SetMascot.layer,
	SendMessage.layer,
	AnswerAsk.layer,
	RemoveQueued.layer,
	StopRun.layer,
	LoadChat.layer,
	MarkSeen.layer,
	SetModel.layer,
	SetEffort.layer,
	RenameChat.layer,
	DeleteChat.layer,
	SetRoutineEnabled.layer,
	DeleteRoutine.layer,
).pipe(Layer.provide(Chats.layer), Layer.merge(mcpCommandsLayer));
