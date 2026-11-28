import { UiSchema } from "@effect/ui";
import { Option, Schema } from "effect";
import { AgentState, AgentSummary, McpServerName, McpServerView, MODELS, ModelId, SendMode } from "../../shared/conversation-api.ts";
import { defaultMascot, type Mascot } from "../../shared/mascot.ts";
import { Attachment, Streaming, TranscriptItem } from "../../shared/transcript.ts";
import { AppRoute } from "./route.ts";

// RECENT

/** A chat this browser started. The chat itself lives in its actor; this is only a bookmark. */
export const RecentChat = Schema.Struct({
	key: Schema.String,
	/** The first words of the first message, until the agent's own title arrives. */
	title: Schema.String,
	/** When the chat was created. The sidebar keeps this order, so opening a chat moves nothing. */
	at: Schema.Number,
	/** The agent's last change this page has shown. A later change is unread. Bookmarks saved before this have none. */
	seenAt: Schema.optionalKey(Schema.Number),
});
export type RecentChat = typeof RecentChat.Type;

export const RecentChats = Schema.Array(RecentChat);

export const Theme = Schema.Literals(["dark", "light"]);
export type Theme = typeof Theme.Type;

/**
 * An image the composer holds before it is sent. It shows from its local
 * `previewUrl` at once, while its upload runs; `maybeUpload` is the server's
 * record once the upload is done.
 */
export const DraftAttachment = Schema.Struct({
	localId: Schema.String,
	/** The composer it belongs to: a chat's key, or `HOME_SCOPE`. */
	scope: Schema.String,
	name: Schema.String,
	mime: Schema.String,
	size: Schema.Number,
	previewUrl: Schema.String,
	/** How much of the upload is done, from 0 to 1. */
	progress: Schema.Number,
	state: Schema.Literals(["uploading", "ready", "failed"]),
	maybeUpload: Schema.Option(Attachment),
	error: Schema.String,
});
export type DraftAttachment = typeof DraftAttachment.Type;

/** The scope of the home page's composer, which starts a new claptrap. */
export const HOME_SCOPE = "home";

/** Whose composer the page shows: the open chat's, or home's. */
export const scopeOfRoute = (route: AppRoute) => (route._tag === "Chat" ? route.params.key : HOME_SCOPE);

/** A draft the reader left in another chat's composer, kept until they come back. */
export const SavedDraft = Schema.Struct({ scope: Schema.String, text: Schema.String });

/** The composer images of the page the reader is on. */
export const attachmentsOf = (model: { readonly route: AppRoute; readonly attachments: ReadonlyArray<DraftAttachment> }) => {
	const scope = scopeOfRoute(model.route);
	return model.attachments.filter((attachment) => attachment.scope === scope);
};

/** An image shown over the whole page. */
export const Lightbox = Schema.Struct({ src: Schema.String, name: Schema.String, mime: Schema.String });
export type Lightbox = typeof Lightbox.Type;

/** Where the page shows an uploaded image from. */
export const uploadUrl = (attachment: Attachment) => `/uploads/${attachment.id}`;

export const TextSize = Schema.Literals(["small", "default", "large"]);
export type TextSize = typeof TextSize.Type;

/**
 * This browser's settings. `enterMode` is what Enter does while a run works:
 * `steer` joins it now and ⌘ Enter queues, or the other way round.
 * `defaultModel` is the model a new claptrap starts on.
 */
export const Settings = Schema.Struct({
	textSize: TextSize,
	enterMode: SendMode,
	defaultModel: ModelId,
});
export type Settings = typeof Settings.Type;

// CHAT

export const ConnectionState = UiSchema.TaggedEnum({
	Connecting: {},
	Connected: {},
	Disconnected: { error: Schema.String },
});
export type ConnectionState = typeof ConnectionState.Type;

export const ChatLoad = UiSchema.TaggedEnum({
	Loading: {},
	Ready: {},
	/** No conversation has this key. */
	Missing: {},
	Failed: { error: Schema.String },
});
export type ChatLoad = typeof ChatLoad.Type;

/** A message sent while a run is active, before the server says it waits in the inbox. */
export const PendingHold = Schema.Struct({ prompt: Schema.String, mode: SendMode, at: Schema.Number, attachments: Schema.Array(Attachment) });
export type PendingHold = typeof PendingHold.Type;

/** A message this page sent that has no run yet. */
export const PendingSend = Schema.Struct({ prompt: Schema.String, at: Schema.Number, attachments: Schema.Array(Attachment) });
export type PendingSend = typeof PendingSend.Type;

/** The model call that streams now, and the run it belongs to. */
export const LiveCall = Schema.Struct({ run: Schema.Number, ...Streaming.fields });
export type LiveCall = typeof LiveCall.Type;

export const ChatState = Schema.Struct({
	key: Schema.String,
	load: ChatLoad,
	/** The transcript, sorted by `seq`, one item for each `seq`. */
	items: Schema.Array(TranscriptItem),
	maybeLive: Schema.Option(LiveCall),
	maybePending: Schema.Option(PendingSend),
	/** Messages sent while a run is active, until the server confirms them. */
	holds: Schema.Array(PendingHold),
	maybeSendError: Schema.Option(Schema.String),
	/** The connection to the chat's live channel. */
	connection: ConnectionState,
	/** The chat's agent. Every chat is one. */
	maybeAgent: Schema.Option(AgentState),
	/** An agent command or setting change failed. */
	maybeAgentError: Schema.Option(Schema.String),
	/** Runs whose answer arrived while this page watched, so it fades in. A loaded answer shows at once. */
	liveAnswers: Schema.Array(Schema.Number),
	/** The run that the page asked to stop. */
	maybeStopping: Schema.Option(Schema.Number),
});
export type ChatState = typeof ChatState.Type;

/** Returns a chat that the page has not read yet. */
export const emptyChatState = (key: string, load: ChatLoad): ChatState => ({
	key,
	load,
	items: [],
	maybeLive: Option.none(),
	maybePending: Option.none(),
	holds: [],
	maybeSendError: Option.none(),
	connection: ConnectionState.Connecting(),
	maybeAgent: Option.none(),
	maybeAgentError: Option.none(),
	liveAnswers: [],
	maybeStopping: Option.none(),
});

/** One run as the page shows it: its number and its entries. */
export interface RunView {
	readonly run: number;
	readonly items: ReadonlyArray<TranscriptItem>;
}

/** The transcript split into runs, in order. */
export const runsOf = (chat: ChatState): ReadonlyArray<RunView> => {
	const runs: Array<{ run: number; items: Array<TranscriptItem> }> = [];
	for (const item of chat.items) {
		const last = runs.at(-1);
		if (last?.run === item.run) last.items.push(item);
		else runs.push({ run: item.run, items: [item] });
	}
	return runs;
};

/** The active run, from the agent. */
export const activeRunOf = (chat: ChatState): Option.Option<number> =>
	Option.flatMap(chat.maybeAgent, (agent) => Option.fromNullishOr(agent.run));

/** A message goes to the inbox while a send waits or a run is active. */
export const isChatBusy = (chat: ChatState) => Option.isSome(chat.maybePending) || Option.isSome(activeRunOf(chat));

export const NotificationPermission = Schema.Literals(["default", "granted", "denied", "unsupported"]);
export type NotificationPermission = typeof NotificationPermission.Type;

/** The open chat's agent's mascot: the one it saved, or the default of its key. */
export const mascotOfChat = (chat: ChatState): Mascot =>
	Option.match(chat.maybeAgent, { onNone: () => defaultMascot(chat.key), onSome: (agent) => agent.mascot });

/** A sidebar agent's mascot: from its summary, or the default of its key. */
export const mascotOfSummary = (key: string, summary: AgentSummary | undefined): Mascot =>
	summary?.mascot ?? defaultMascot(key);

/** Which claptrap picker is open: the one on the chat header, or the one on the panel. */
export const PickerPlace = Schema.Literals(["header", "panel"]);
export type PickerPlace = typeof PickerPlace.Type;

/** What floats over the page: nothing, the `?` shortcuts, the ⌘K agent switcher, an image, or the settings dialog. */
export const Overlay = Schema.Literals(["none", "help", "palette", "lightbox", "settings"]);
export type Overlay = typeof Overlay.Type;

// SETTINGS DIALOG

/** The tabs of the settings dialog, in the order of its nav. */
export const SettingsTab = Schema.Literals(["general", "mcp"]);
export type SettingsTab = typeof SettingsTab.Type;
export const SETTINGS_TABS: ReadonlyArray<SettingsTab> = ["general", "mcp"];

/** The add form of the MCP tab, as typed. The token is sent once and never shown again. */
export const McpDraft = Schema.Struct({ name: Schema.String, url: Schema.String, token: Schema.String });
export type McpDraft = typeof McpDraft.Type;
export const EMPTY_MCP_DRAFT: McpDraft = { name: "", url: "", token: "" };

/** The server's own name rule, so the form can say what is wrong before it sends. */
export const isMcpServerName = Schema.is(McpServerName);

/** The MCP tab: the servers the `McpServers` actor keeps, and the add form. */
export const McpState = Schema.Struct({
	/** `None` until the first read answers. */
	maybeServers: Schema.Option(Schema.Array(McpServerView)),
	maybeLoadError: Schema.Option(Schema.String),
	draft: McpDraft,
	/** The server being connected and saved, by name. */
	maybeAdding: Schema.Option(Schema.String),
	maybeAddError: Schema.Option(Schema.String),
	/** The server whose remove button asks to confirm. */
	maybeConfirmRemove: Schema.Option(Schema.String),
	removing: Schema.Array(Schema.String),
	/** Servers whose tool names show. */
	expanded: Schema.Array(Schema.String),
});
export type McpState = typeof McpState.Type;
export const EMPTY_MCP_STATE: McpState = {
	maybeServers: Option.none(),
	maybeLoadError: Option.none(),
	draft: EMPTY_MCP_DRAFT,
	maybeAdding: Option.none(),
	maybeAddError: Option.none(),
	maybeConfirmRemove: Option.none(),
	removing: [],
	expanded: [],
};

export const RenameDraft = Schema.Struct({ key: Schema.String, draft: Schema.String });
export type RenameDraft = typeof RenameDraft.Type;

/** The `id`s that sidebar rows give their menu and peek triggers, and the chat key each names. */
export const rowMenuId = (key: string) => `row-menu-${key}`;
export const rowContextId = (key: string) => `row-ctx-${key}`;
export const rowPeekId = (key: string) => `row-peek-${key}`;
export const keyOfRowId = (id: string | null): string | undefined => {
	const match = id === null ? null : /^row-(?:menu|ctx|peek)-(.+)$/.exec(id);
	return match?.[1];
};

/** The first key of a sequence such as "g g", and which press it was, so a late expiry of an older one does nothing. */
export const KeyPrefix = Schema.Struct({ key: Schema.String, count: Schema.Number });
export type KeyPrefix = typeof KeyPrefix.Type;

// MODEL

export const Model = Schema.Struct({
	route: AppRoute,
	/** The browser clock in Unix ms. It ticks while a run is active. */
	now: Schema.Number,
	draft: Schema.String,
	theme: Theme,
	settings: Settings,
	settingsTab: SettingsTab,
	mcp: McpState,
	/** The sidebar on a wide screen. */
	isSidebarOpen: Schema.Boolean,
	/** The sidebar drawer on a narrow screen. */
	isDrawerOpen: Schema.Boolean,
	/** Newest first, at most `MAX_RECENT`. */
	recent: RecentChats,
	maybeChat: Schema.Option(ChatState),
	/** The run whose answer was just copied, by run key. */
	maybeCopiedKey: Schema.Option(Schema.String),
	/** The live status of the agents in the sidebar, by chat key. */
	statuses: Schema.Array(AgentSummary),
	notifications: NotificationPermission,
	/** The key of the next agent. The home page shows its mascot before it exists. */
	nextKey: Schema.String,
	/** The agent panel beside the chat. */
	isPanelOpen: Schema.Boolean,
	maybePicker: Schema.Option(PickerPlace),
	/** The name field of the open picker, while the user types. */
	nameDraft: Schema.String,
	/** Composer images of every chat, each tagged with its scope, so an upload that ends after you leave a chat stays with it. */
	attachments: Schema.Array(DraftAttachment),
	/** Composer text left in other chats. The open chat's text is `draft`. */
	savedDrafts: Schema.Array(SavedDraft),
	/** The composer image whose card is open. */
	maybeAttachmentCard: Schema.Option(Schema.String),
	/** The image the lightbox shows. */
	maybeLightbox: Schema.Option(Lightbox),
	/** A file the page refused, said under the composer until the next change. */
	maybeAttachError: Schema.Option(Schema.String),
	/** The sidebar row whose menu is open, by chat key. */
	maybeRowMenu: Schema.Option(Schema.String),
	/** The sidebar row whose title is being renamed, and the typed title. */
	maybeRename: Schema.Option(RenameDraft),
	/** The claptrap that the delete confirmation asks about. */
	maybeDeleteKey: Schema.Option(Schema.String),
	/** Claptraps whose delete the server has not confirmed yet. */
	deleting: Schema.Array(Schema.String),
	/** The sidebar row whose peek card shows. */
	maybePeekKey: Schema.Option(Schema.String),
	overlay: Overlay,
	/** The filter of the agent switcher. */
	paletteQuery: Schema.String,
	/** The highlighted row of the agent switcher. */
	paletteIndex: Schema.Number,
	maybeKeyPrefix: Schema.Option(KeyPrefix),
	keyPrefixCount: Schema.Number,
	/** The composer has focus: insert mode. Otherwise keys drive the app: normal mode. */
	isComposerFocused: Schema.Boolean,
});
export type Model = typeof Model.Type;

/** The title a sidebar row shows: the agent's own, or the first words of the first message. */
export const titleOfRecent = (model: Model, chat: RecentChat) => {
	const summary = model.statuses.find((known) => known.key === chat.key);
	return summary !== undefined && summary.title !== "" ? summary.title : chat.title;
};

/** One row of the agent switcher: a new agent, or an agent in the sidebar. */
export type PaletteItem = { readonly _tag: "New" } | { readonly _tag: "Agent"; readonly key: string; readonly title: string };

/** The switcher's rows for its filter: "New agent" first, then the agents whose title has every typed word. */
export const paletteItems = (model: Model): ReadonlyArray<PaletteItem> => {
	const words = model.paletteQuery.toLowerCase().split(/\s+/).filter((word) => word !== "");
	const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
	const agents = model.recent
		.map((chat): PaletteItem => ({ _tag: "Agent", key: chat.key, title: titleOfRecent(model, chat) }))
		.filter((item) => item._tag === "Agent" && matches(item.title));
	return [...(matches("new claptrap") ? [{ _tag: "New" } as const] : []), ...agents];
};

/** Sonnet stays in the schema so claptraps saved on it still load, but no picker offers it. */
const HIDDEN_MODELS: ReadonlyArray<ModelId> = ["claude-sonnet-5-5"];

/** The models a picker offers. `current` stays listed even when hidden, so a claptrap on it still shows its model. */
export const pickableModels = (current?: ModelId) => MODELS.filter((known) => !HIDDEN_MODELS.includes(known.id) || known.id === current);
