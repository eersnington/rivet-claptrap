import { type Command, Command as CommandModule, type Component, Router } from "@effect/ui";
import { type Layer, Option } from "effect";
import { type AgentState, type AgentSummary, DEFAULT_MODEL, MAX_TITLE_LENGTH, MODELS, type SendMode } from "../../shared/conversation-api.ts";
import { MAX_MASCOT_NAME, type Mascot } from "../../shared/mascot.ts";
import { type LiveTool, MAX_PROMPT_LENGTH, type TranscriptItem } from "../../shared/transcript.ts";
import {
	AnswerAsk,
	blurComposer,
	type commandsLayer,
	CopyText,
	DeleteRoutine,
	focusComposer,
	focusPalette,
	IMAGE_TYPES,
	MAX_IMAGE_BYTES,
	pickImages,
	RevokePreview,
	UploadImage,
	focusRename,
	DeleteChat,
	RenameChat,
	GenerateNextKey,
	LoadChat,
	MarkSeen,
	NotifyAgent,
	RemoveQueued,
	RequestNotifications,
	RollMascot,
	SaveRecent,
	SaveTheme,
	ScrollChat,
	ScrollToEnd,
	SendMessage,
	SetMascot,
	SaveSettings,
	SetEffort,
	SetModel,
	SetRoutineEnabled,
	StampNewChat,
	StopRun,
	WaitBeforeCopiedReset,
	WaitKeySequence,
} from "./command.ts";
import { CHOICE_KEYS, type KeyAction } from "./keys.ts";
import { AddMcpServer, ListMcpServers, RemoveMcpServer } from "./mcp.ts";
import { MAX_RECENT } from "./constant.ts";
import { Message } from "./message.ts";
import {
	ChatLoad,
	type ChatState,
	type DraftAttachment,
	attachmentsOf,
	scopeOfRoute,
	ConnectionState,
	activeRunOf,
	emptyChatState,
	isChatBusy,
	type LiveCall,
	type Model,
	mascotOfChat,
	type PaletteItem,
	paletteItems,
	keyOfRowId,
	pickableModels,
	type RecentChat,
	EMPTY_MCP_DRAFT,
	isMcpServerName,
	type McpDraft,
	type McpState,
	SETTINGS_TABS,
	type SettingsTab,
	titleOfRecent,
} from "./model.ts";
import type { McpServerView } from "../../shared/conversation-api.ts";
import { AppRoute, chatRoute, homeRoute } from "./route.ts";

/** A Command `update` runs: one of `command.ts`, or a navigation. */
type AppCommand = Command.Command<Message | Component.Noop, Layer.Success<typeof commandsLayer> | Router.Push>;
type Commands = ReadonlyArray<AppCommand>;

/** The next Model, and the Commands to run. `App` turns it into a step. */
export interface UpdateReturn {
	readonly model: Model;
	readonly commands?: Commands;
}

const MAX_TITLE_CHARS = 80;

const navigate = (route: AppRoute) => Router.push(AppRoute, route).pipe(CommandModule.asNoop);

const evolve = (model: Model, fields: Partial<Model>): Model => ({ ...model, ...fields });

// ROUTE

/** Opens the chat the route names. Opening a chat that the page does not hold reads it first. */
export const openRoute = (model: Model, route: AppRoute): UpdateReturn => {
	const withRoute = evolve(swapDraft(model, route), {
		route,
		isDrawerOpen: false,
		maybePicker: Option.none(),
		maybeAttachmentCard: Option.none(),
		maybeAttachError: Option.none(),
	});
	switch (route._tag) {
		case "Home":
			return { model: evolve(withRoute, { maybeChat: Option.none() }), commands: [focusComposer()] };
		case "NotFound":
			return { model: evolve(withRoute, { maybeChat: Option.none() }) };
		case "Chat": {
			const key = route.params.key;
			if (Option.exists(model.maybeChat, (chat) => chat.key === key)) return { model: withRoute };
			return {
				model: evolve(withRoute, { maybeChat: Option.some(emptyChatState(key, ChatLoad.Loading())) }),
				commands: [LoadChat.make({ chatKey: key })],
			};
		}
	}
};

/** Keeps the composer text of the page being left and brings back the text of the page being opened. */
const swapDraft = (model: Model, route: AppRoute): Model => {
	const from = scopeOfRoute(model.route);
	const to = scopeOfRoute(route);
	if (from === to) return model;
	const kept = model.savedDrafts.filter((saved) => saved.scope !== from && saved.scope !== to);
	const restored = model.savedDrafts.find((saved) => saved.scope === to)?.text ?? "";
	return evolve(model, {
		draft: restored,
		savedDrafts: model.draft.trim() === "" ? kept : [...kept, { scope: from, text: model.draft }],
	});
};

// RECENT

/**
 * Adds a chat to the top of the recent list when it is new. A chat already
 * listed keeps its place, so the order is by creation and opening a chat
 * never moves anything.
 */
const withRecent = (model: Model, chat: RecentChat): ReadonlyArray<RecentChat> =>
	model.recent.some((recent) => recent.key === chat.key) ? model.recent : [chat, ...model.recent].slice(0, MAX_RECENT);

/**
 * Marks the agents' changes up to `summaries` as seen: always for the open
 * chat, and for a bookmark that has never been marked, so an old bookmark
 * starts without an unread dot.
 */
const withSeen = (model: Model, summaries: ReadonlyArray<AgentSummary>): UpdateReturn => {
	const openKey = Option.getOrUndefined(Option.map(model.maybeChat, (chat) => chat.key));
	let changed = false;
	const recent = model.recent.map((chat) => {
		const summary = summaries.find((known) => known.key === chat.key);
		if (summary === undefined) return chat;
		const shouldMark = chat.key === openKey || chat.seenAt === undefined;
		if (!shouldMark || (chat.seenAt ?? 0) >= summary.at) return chat;
		changed = true;
		return { ...chat, seenAt: summary.at };
	});
	return changed ? { model: evolve(model, { recent }), commands: [SaveRecent.make({ recent })] } : { model };
};

const titleOf = (prompt: string) => (prompt.length > MAX_TITLE_CHARS ? `${prompt.slice(0, MAX_TITLE_CHARS - 1)}…` : prompt);

// CHAT

/** Applies `change` to the open chat when it is the chat with `chatKey`, and ignores a late message otherwise. */
const withChat = (
	model: Model,
	chatKey: string,
	change: (chat: ChatState) => { readonly chat: ChatState; readonly model?: Model; readonly commands?: Commands },
): UpdateReturn =>
	Option.match(
		Option.filter(model.maybeChat, (chat) => chat.key === chatKey),
		{
			onNone: () => ({ model }),
			onSome: (chat) => {
				const changed = change(chat);
				return {
					model: evolve(changed.model ?? model, { maybeChat: Option.some(changed.chat) }),
					...(changed.commands === undefined ? {} : { commands: changed.commands }),
				};
			},
		},
	);

/**
 * Live events and `GetChat` can overlap. Keep one item for each `seq`. An
 * answer that arrives as a live event fades in. A saved reply ends the model
 * call in memory, and a run's first entry ends the send that waited for it.
 */
const withItems = (chat: ChatState, added: ReadonlyArray<TranscriptItem>, isLive: boolean): ChatState => {
	const bySeq = new Map(chat.items.map((item) => [item.seq, item]));
	for (const item of added) bySeq.set(item.seq, item);
	const items = [...bySeq.values()].sort((a, b) => a.seq - b.seq);

	const endsLive = (live: LiveCall) =>
		added.some(
			({ run, entry }) =>
				run === live.run &&
				((entry._tag === "Assistant" && entry.step === live.step) ||
					(entry._tag === "Thinking" && entry.step > live.step) ||
					entry._tag === "Ended"),
		);
	const answers = added.flatMap(({ run, entry }) =>
		isLive && entry._tag === "Assistant" && entry.calls.length === 0 && !chat.liveAnswers.includes(run) ? [run] : [],
	);
	const ended = added.flatMap(({ run, entry }) => (entry._tag === "Ended" ? [run] : []));
	return {
		...chat,
		items,
		maybeLive: Option.filter(chat.maybeLive, (live) => !endsLive(live)),
		maybePending: added.some(({ entry }) => entry._tag === "User") ? Option.none() : chat.maybePending,
		liveAnswers: [...chat.liveAnswers, ...answers],
		maybeStopping: Option.filter(chat.maybeStopping, (run) => !ended.includes(run)),
	};
};

const longer = (a: string, b: string) => (a.length >= b.length ? a : b);

/** The snapshot of `GetChat` can be older than the deltas already here. Keep the longer text of each part. */
const newerLive = (local: Option.Option<LiveCall>, snapshot: Option.Option<LiveCall>): Option.Option<LiveCall> =>
	Option.match(snapshot, {
		onNone: () => local,
		onSome: (read) =>
			Option.match(
				Option.filter(local, (known) => known.run === read.run && known.step === read.step),
				{
					onNone: () => snapshot,
					onSome: (known) =>
						Option.some({
							...read,
							text: longer(known.text, read.text),
							reasoning: longer(known.reasoning, read.reasoning),
							tools: read.tools.length >= known.tools.length ? read.tools : known.tools,
						}),
				},
			),
	});

const liveOf = (chat: ChatState, run: number, step: number): LiveCall =>
	Option.getOrElse(
		Option.filter(chat.maybeLive, (live) => live.run === run && live.step === step),
		(): LiveCall => ({ run, step, text: "", reasoning: "", tools: [] }),
	);

/**
 * Adds a streamed delta to the reply text or to its thinking. A delta can
 * repeat or be missed around a reload or a reconnect. Use the part past what
 * is here; after a gap, read the chat again.
 */
const withDelta = (
	chat: ChatState,
	part: "text" | "reasoning",
	{ run, step, offset, delta }: { readonly run: number; readonly step: number; readonly offset: number; readonly delta: string },
): { readonly chat: ChatState; readonly commands?: Commands } => {
	const current = liveOf(chat, run, step);
	const known = current[part];
	if (offset > known.length) return { chat, commands: [LoadChat.make({ chatKey: chat.key })] };
	const fresh = delta.slice(known.length - offset);
	if (fresh === "") return { chat };
	return { chat: { ...chat, maybeLive: Option.some({ ...current, [part]: known + fresh }) } };
};

/** A provider tool started or returned. The text before it was a note on the way, not the answer. */
const withTool = (chat: ChatState, run: number, step: number, tool: LiveTool): ChatState => {
	const current = liveOf(chat, run, step);
	const tools = [...current.tools.filter((known) => known.id !== tool.id), tool];
	return { ...chat, maybeLive: Option.some({ ...current, text: tool.output === null ? "" : current.text, tools }) };
};

// COMPOSER

/**
 * Sends `prompt`: on the home page it starts an agent, and in a chat it asks
 * for the next run. While a run is active, the message waits for it: `steer`
 * joins the run at its next step, and `queue` starts its own run after it.
 * While the run waits on a question, the message is the answer.
 */
const submit = (model: Model, prompt: string, mode: SendMode = "steer"): UpdateReturn => {
	// Images still uploading hold the send back; the send key says so.
	const own = attachmentsOf(model);
	if (own.some((attachment) => attachment.state === "uploading")) return { model };
	const attachments = own.flatMap((attachment) => Option.toArray(attachment.maybeUpload));
	const typed = prompt.trim().slice(0, MAX_PROMPT_LENGTH);
	// A message must have text, so images sent alone get a short one.
	const trimmed = typed === "" && attachments.length > 0 ? IMAGES_ONLY_PROMPT : typed;
	if (trimmed === "") return { model };
	// The sent images stay on the server; their local previews are freed.
	const cleared = evolve(model, {
		attachments: model.attachments.filter((attachment) => !own.includes(attachment)),
		maybeAttachmentCard: Option.none(),
		maybeAttachError: Option.none(),
	});
	const revokes = own.map((attachment) => RevokePreview.make({ url: attachment.previewUrl }));
	if (model.route._tag === "Home") {
		return { model: cleared, commands: [StampNewChat.make({ chatKey: model.nextKey, prompt: trimmed, attachments }), ...revokes] };
	}

	return Option.match(
		Option.filter(model.maybeChat, (chat) => chat.load._tag === "Ready"),
		{
			onNone: () => ({ model }),
			onSome: (chat) => {
				const isAnswer = Option.exists(chat.maybeAgent, (agent) => agent.ask !== null);
				const changed: ChatState = isAnswer
					? { ...chat, maybeSendError: Option.none() }
					: isChatBusy(chat)
						? { ...chat, holds: [...chat.holds, { prompt: trimmed, mode, at: model.now, attachments }], maybeSendError: Option.none() }
						: { ...chat, maybePending: Option.some({ prompt: trimmed, at: model.now, attachments }), maybeSendError: Option.none() };
				return {
					model: evolve(cleared, { draft: "", maybeChat: Option.some(changed) }),
					commands: [
						SendMessage.make({ chatKey: chat.key, prompt: trimmed, mode, attachments }),
						ScrollToEnd.make({ smooth: true, onlyIfNear: false }),
						...revokes,
					],
				};
			},
		},
	);
};

/** The text of a message that carries only images. */
const IMAGES_ONLY_PROMPT = "(image)";

// ATTACHMENTS

/** Takes the files the server can read and starts their uploads; anything else is refused with a reason. */
const addFiles = (model: Model, files: ReadonlyArray<File>): UpdateReturn => {
	const images = files.filter((file) => (IMAGE_TYPES as ReadonlyArray<string>).includes(file.type));
	const fitting = images.filter((file) => file.size <= MAX_IMAGE_BYTES);
	const refused =
		images.length < files.length
			? "Only PNG, JPEG, GIF and WebP images can be attached."
			: fitting.length < images.length
				? "Images must be 7.5 MB or smaller."
				: undefined;
	return {
		model: evolve(model, { maybeAttachError: Option.fromNullishOr(refused) }),
		commands: fitting.map((file) => UploadImage.make({ file, scope: scopeOfRoute(model.route), chatKey: chatKeyOfRoute(model) })),
	};
};

/** The chat a new image belongs to: the open chat, or on the home page the chat its send will start. */
const chatKeyOfRoute = (model: Model) => (model.route._tag === "Chat" ? model.route.params.key : model.nextKey);

/** Changes one composer image by its local id. A late message for an image already removed changes nothing. */
const withAttachment = (model: Model, localId: string, change: (attachment: DraftAttachment) => DraftAttachment): Model =>
	evolve(model, { attachments: model.attachments.map((attachment) => (attachment.localId === localId ? change(attachment) : attachment)) });

/** Drops the first optimistic hold with `prompt`, once the server has answered for it. */
const withoutHold = (chat: ChatState, prompt: string): ChatState => {
	const index = chat.holds.findIndex((hold) => hold.prompt === prompt);
	return index === -1 ? chat : { ...chat, holds: chat.holds.filter((_, at) => at !== index) };
};

// AGENT

/**
 * Sets the open chat's agent. A notice the page shows now counts as seen, so
 * the agent clears it and the sidebar drops its badge.
 */
const withAgent = (model: Model, chatKey: string, agent: AgentState): UpdateReturn =>
	withChat(model, chatKey, (chat) => ({
		chat: {
			...chat,
			// While the picker is open, answers to earlier picks can arrive after a newer pick. The page's pick wins.
			maybeAgent: Option.some(Option.isSome(model.maybePicker) ? { ...agent, mascot: mascotOfChat(chat) } : agent),
			maybeAgentError: Option.none(),
		},
		commands: agent.attention === "" ? [] : [MarkSeen.make({ chatKey })],
	}));

/** Changes the open chat's agent at once, before the server's answer comes back as an event. */
const changeAgent = (model: Model, chatKey: string, change: (agent: AgentState) => AgentState, command: AppCommand): UpdateReturn =>
	withChat(model, chatKey, (chat) => ({
		chat: { ...chat, maybeAgent: Option.map(chat.maybeAgent, change) },
		commands: [command],
	}));

/** Puts a summary in the sidebar list. A new notice from an agent that is not open becomes a browser notification. */
const withStatus = (model: Model, summary: AgentSummary): UpdateReturn => {
	const before = model.statuses.find((known) => known.key === summary.key);
	const statuses = [summary, ...model.statuses.filter((known) => known.key !== summary.key)];
	const isOpen = Option.exists(model.maybeChat, (chat) => chat.key === summary.key);
	const isNewNotice = summary.attention !== "" && before?.attention !== summary.attention;
	return {
		model: evolve(model, { statuses }),
		commands:
			isNewNotice && !isOpen && model.notifications === "granted"
				? [NotifyAgent.make({ chatKey: summary.key, title: summary.mascot.name, body: summary.attention })]
				: [],
	};
};

/**
 * Changes the open chat's mascot at once, here and in the sidebar, and saves
 * it. The server's answer comes back as the agent.
 */
const withMascot = (model: Model, change: (mascot: Mascot) => Mascot): UpdateReturn =>
	Option.match(model.maybeChat, {
		onNone: () => ({ model }),
		onSome: (chat) => {
			const mascot = change(mascotOfChat(chat));
			const statuses = model.statuses.map((summary) => (summary.key === chat.key ? { ...summary, mascot } : summary));
			return {
				model: evolve(model, {
					statuses,
					nameDraft: mascot.name,
					maybeChat: Option.some({ ...chat, maybeAgent: Option.map(chat.maybeAgent, (agent) => ({ ...agent, mascot })) }),
				}),
				commands: [SetMascot.make({ chatKey: chat.key, mascot })],
			};
		},
	});

/** Saves the typed name when it is new and not empty. */
const commitName = (model: Model): UpdateReturn => {
	const name = model.nameDraft.trim().slice(0, MAX_MASCOT_NAME);
	const current = Option.map(model.maybeChat, mascotOfChat);
	if (name === "" || Option.exists(current, (mascot) => mascot.name === name)) {
		return { model: evolve(model, { nameDraft: Option.match(current, { onNone: () => "", onSome: (mascot) => mascot.name }) }) };
	}
	return withMascot(model, (mascot) => ({ ...mascot, name }));
};

const goHome = (model: Model): UpdateReturn => ({
	model: evolve(model, { draft: "", isDrawerOpen: false }),
	commands: [navigate(homeRoute), focusComposer()],
});

/** Runs `next` after `first`, keeping both sets of Commands. */
const andThen = (first: UpdateReturn, next: (model: Model) => UpdateReturn): UpdateReturn => {
	const second = next(first.model);
	return { model: second.model, commands: [...(first.commands ?? []), ...(second.commands ?? [])] };
};

/** The bookmark of a loaded chat, titled by its first message. */
const recentOf = (model: Model, chatKey: string, items: ReadonlyArray<TranscriptItem>) => {
	const first = items.find(({ entry }) => entry._tag === "User");
	return first === undefined || first.entry._tag !== "User"
		? model.recent
		: withRecent(model, { key: chatKey, title: titleOf(first.entry.text), at: first.at });
};

// SETTINGS

const withSettings = (model: Model, change: Partial<Model["settings"]>): UpdateReturn => {
	const settings = { ...model.settings, ...change };
	return { model: evolve(model, { settings }), commands: [SaveSettings.make({ settings })] };
};

// SETTINGS DIALOG

const withMcp = (model: Model, change: Partial<McpState>): Model => evolve(model, { mcp: { ...model.mcp, ...change } });

/** Shows a tab. The MCP tab reads the servers each time it opens, so their status is fresh. */
const showSettingsTab = (model: Model, tab: SettingsTab): UpdateReturn => {
	const next = evolve(model, { settingsTab: tab, mcp: { ...model.mcp, maybeConfirmRemove: Option.none() } });
	return tab === "mcp" ? { model: next, commands: [ListMcpServers.make({})] } : { model: next };
};

const openSettings = (model: Model): UpdateReturn => showSettingsTab(evolve(model, { overlay: "settings" }), model.settingsTab);

/** Adds a server. The server connects before it saves, so the form waits on it. The suggestion leaves the form as typed. */
const addMcpServer = (model: Model, draft: McpDraft): UpdateReturn => {
	const name = draft.name.trim();
	const url = draft.url.trim();
	if (Option.isSome(model.mcp.maybeAdding) || !isMcpServerName(name) || url === "") return { model };
	const token = draft.token.trim();
	return {
		model: withMcp(model, { maybeAdding: Option.some(name), maybeAddError: Option.none() }),
		commands: [AddMcpServer.make(token === "" ? { name, url } : { name, url, token })],
	};
};

/** A server replaces the one of the same name, or joins the list sorted by name. */
const withServer = (servers: ReadonlyArray<McpServerView>, server: McpServerView) =>
	[...servers.filter((known) => known.name !== server.name), server].sort((a, b) => a.name.localeCompare(b.name));

// ROWS

/** Starts renaming a row in place, from its current title. */
const startRename = (model: Model, key: string): UpdateReturn => {
	const chat = model.recent.find((recent) => recent.key === key);
	if (chat === undefined) return { model };
	return {
		model: evolve(model, { maybeRowMenu: Option.none(), maybePeekKey: Option.none(), maybeRename: Option.some({ key, draft: titleOfRecent(model, chat) }) }),
		commands: [focusRename()],
	};
};

/** Puts `title` on a claptrap everywhere the page shows it: its row, its summary and the open chat. */
const withTitle = (model: Model, key: string, title: string): Model =>
	evolve(model, {
		recent: model.recent.map((chat) => (chat.key === key ? { ...chat, title } : chat)),
		statuses: model.statuses.map((summary) => (summary.key === key ? { ...summary, title } : summary)),
		maybeChat: Option.map(model.maybeChat, (chat) =>
			chat.key === key ? { ...chat, maybeAgent: Option.map(chat.maybeAgent, (agent) => ({ ...agent, title })) } : chat,
		),
	});

/** Saves the typed title when it is new and not empty. An empty or unchanged one just ends the rename. */
const commitRename = (model: Model): UpdateReturn =>
	Option.match(model.maybeRename, {
		onNone: () => ({ model }),
		onSome: ({ key, draft }) => {
			const done = evolve(model, { maybeRename: Option.none() });
			const chat = model.recent.find((recent) => recent.key === key);
			const title = draft.trim().slice(0, MAX_TITLE_LENGTH);
			if (chat === undefined) return { model: done };
			const previous = titleOfRecent(model, chat);
			if (title === "" || title === previous) return { model: done };
			const renamed = withTitle(done, key, title);
			return { model: renamed, commands: [RenameChat.make({ chatKey: key, title, previous }), SaveRecent.make({ recent: renamed.recent })] };
		},
	});

/** Takes a claptrap off this page: its row, its summary, and the chat if it is open. */
const withoutChat = (model: Model, key: string): UpdateReturn => {
	const recent = model.recent.filter((chat) => chat.key !== key);
	const isOpen = Option.exists(model.maybeChat, (chat) => chat.key === key);
	const next = evolve(model, {
		recent,
		statuses: model.statuses.filter((summary) => summary.key !== key),
		deleting: model.deleting.filter((known) => known !== key),
		maybePeekKey: Option.filter(model.maybePeekKey, (known) => known !== key),
		maybeRename: Option.filter(model.maybeRename, (rename) => rename.key !== key),
	});
	return { model: next, commands: [SaveRecent.make({ recent }), ...(isOpen ? [navigate(homeRoute)] : [])] };
};

/** The open chat's key, when the sidebar lists it. */
const openRowKey = (model: Model) =>
	Option.getOrUndefined(Option.filter(Option.map(model.maybeChat, (chat) => chat.key), (key) => model.recent.some((chat) => chat.key === key)));

// KEYS

const openOverlay = (model: Model, overlay: Model["overlay"]): UpdateReturn =>
	overlay === "palette"
		? { model: evolve(model, { overlay, paletteQuery: "", paletteIndex: 0 }), commands: [focusPalette()] }
		: { model: evolve(model, { overlay }) };

/** Opens the agent next to the open one in the sidebar's order. With none open, J starts at the top. */
const openNeighbour = (model: Model, by: 1 | -1): UpdateReturn => {
	const openKey = Option.getOrUndefined(Option.map(model.maybeChat, (chat) => chat.key));
	const index = model.recent.findIndex((chat) => chat.key === openKey);
	const next = index === -1 ? (by === 1 ? 0 : model.recent.length - 1) : Math.min(Math.max(index + by, 0), model.recent.length - 1);
	const target = model.recent[next];
	return target === undefined || target.key === openKey ? { model } : { model, commands: [navigate(chatRoute(target.key))] };
};

/** Answers the open question with the choice under `key`. */
const pickChoice = (model: Model, key: string): UpdateReturn => {
	const chat = Option.getOrUndefined(model.maybeChat);
	const ask = chat === undefined ? null : (Option.getOrNull(chat.maybeAgent)?.ask ?? null);
	if (chat === undefined || ask === null) return { model };
	const choice = ask.choices[CHOICE_KEYS.indexOf(key as (typeof CHOICE_KEYS)[number])];
	return choice === undefined ? { model } : update(model, Message.ClickedAskChoice({ chatKey: chat.key, callId: ask.callId, text: choice }));
};

/** Moves the open claptrap to the next effort its model takes, and from the highest back to the lowest. */
const cycleEffort = (model: Model): UpdateReturn =>
	Option.match(
		Option.flatMap(model.maybeChat, (chat) => Option.map(chat.maybeAgent, (agent) => ({ chatKey: chat.key, agent }))),
		{
			onNone: () => ({ model }),
			onSome: ({ chatKey, agent }) => {
				const efforts = MODELS.find((known) => known.id === agent.model)?.efforts ?? [];
				if (efforts.length === 0) return { model };
				const next = efforts[(efforts.indexOf(agent.effort) + 1) % efforts.length]!;
				return update(model, Message.SelectedEffort({ chatKey, effort: next }));
			},
		},
	);

/** Moves the open claptrap to the next model a picker offers. */
const cycleModel = (model: Model): UpdateReturn =>
	Option.match(
		Option.flatMap(model.maybeChat, (chat) => Option.map(chat.maybeAgent, (agent) => ({ chatKey: chat.key, current: agent.model }))),
		{
			onNone: () => ({ model }),
			onSome: ({ chatKey, current }) => {
				const models = pickableModels();
				const index = models.findIndex((known) => known.id === current);
				const next = models[(index + 1) % models.length]!;
				return update(model, Message.SelectedModel({ chatKey, model: next.id }));
			},
		},
	);

/** Escape closes what floats, then leaves the composer. */
const pressEscape = (model: Model): UpdateReturn => {
	if (model.overlay !== "none") return { model: evolve(model, { overlay: "none", maybeLightbox: Option.none() }) };
	if (Option.isSome(model.maybeAttachmentCard)) return { model: evolve(model, { maybeAttachmentCard: Option.none() }) };
	return { model: evolve(model, { isDrawerOpen: false }), commands: [blurComposer()] };
};

const pressKey = (model: Model, action: KeyAction, key: string): UpdateReturn => {
	switch (action) {
		case "settings":
			return model.overlay === "settings" ? { model: evolve(model, { overlay: "none" }) } : openSettings(model);
		case "settingsTab":
			return { model };
		case "help":
			return openOverlay(model, model.overlay === "help" ? "none" : "help");
		case "palette":
			return openOverlay(model, model.overlay === "palette" ? "none" : "palette");
		case "normal":
			return pressEscape(model);
		case "sidebar":
			return { model: evolve(model, { isSidebarOpen: !model.isSidebarOpen }) };
		case "newAgent":
			return goHome(model);
		case "agentNext":
			return openNeighbour(model, 1);
		case "agentPrev":
			return openNeighbour(model, -1);
		case "down":
		case "up":
		case "halfDown":
		case "halfUp":
		case "top":
		case "bottom":
			return { model, commands: [ScrollChat.make({ move: action })] };
		case "stop":
			return Option.match(
				Option.flatMap(model.maybeChat, (chat) => Option.map(activeRunOf(chat), (run) => ({ chatKey: chat.key, run }))),
				{ onNone: () => ({ model }), onSome: (stop) => update(model, Message.ClickedStop(stop)) },
			);
		case "cycleModel":
			return cycleModel(model);
		case "cycleEffort":
			return cycleEffort(model);
		case "rename": {
			const key = openRowKey(model);
			return key === undefined ? { model } : startRename(model, key);
		}
		case "delete": {
			const key = openRowKey(model);
			return key === undefined ? { model } : { model: evolve(model, { maybeDeleteKey: Option.some(key), maybePeekKey: Option.none() }) };
		}
		case "panel":
			return { model: evolve(model, { isPanelOpen: !model.isPanelOpen }) };
		case "insert":
			return { model, commands: [focusComposer()] };
		case "choice":
			return pickChoice(model, key);
		case "steer":
		case "queue":
			return { model };
	}
};

/** Opens a row of the agent switcher. */
const choosePaletteItem = (model: Model, item: PaletteItem | undefined): UpdateReturn => {
	const closed = evolve(model, { overlay: "none" });
	if (item === undefined) return { model };
	return item._tag === "New" ? goHome(closed) : { model: closed, commands: [navigate(chatRoute(item.key))] };
};

// UPDATE

export const update = (model: Model, message: Message): UpdateReturn =>
	Message.match(message, {
		// Opening a chat marks its agent's changes as seen.
		ChangedRoute: ({ route }) => andThen(openRoute(model, route), (next) => withSeen(next, next.statuses)),
		Ticked: ({ now }) => ({ model: evolve(model, { now }) }),

		ClickedNewChat: () => goHome(model),
		PressedKey: ({ action, key }) => pressKey(evolve(model, { maybeKeyPrefix: Option.none() }), action, key),
		StartedKeySequence: ({ key }) => {
			const count = model.keyPrefixCount + 1;
			return {
				model: evolve(model, { maybeKeyPrefix: Option.some({ key, count }), keyPrefixCount: count }),
				commands: [WaitKeySequence.make({ count })],
			};
		},
		ExpiredKeySequence: ({ count }) => ({
			model: evolve(model, { maybeKeyPrefix: Option.filter(model.maybeKeyPrefix, (prefix) => prefix.count !== count) }),
		}),
		ClickedShortcuts: () => openOverlay(model, "help"),
		ClickedCloseOverlay: () => ({ model: evolve(model, { overlay: "none", maybeLightbox: Option.none() }) }),
		ChangedPaletteQuery: ({ value }) => ({ model: evolve(model, { paletteQuery: value, paletteIndex: 0 }) }),
		MovedPaletteSelection: ({ by }) => {
			const count = paletteItems(model).length;
			return { model: evolve(model, { paletteIndex: count === 0 ? 0 : (model.paletteIndex + by + count) % count }) };
		},
		ChosePaletteItem: () => choosePaletteItem(model, paletteItems(model)[model.paletteIndex]),
		ClickedPaletteItem: ({ index }) => choosePaletteItem(model, paletteItems(model)[index]),
		FocusedComposer: () => ({ model: evolve(model, { isComposerFocused: true }) }),
		BlurredComposer: () => ({ model: evolve(model, { isComposerFocused: false }) }),
		ClickedToggleSidebar: () => ({ model: evolve(model, { isSidebarOpen: !model.isSidebarOpen }) }),
		ClickedOpenDrawer: () => ({ model: evolve(model, { isDrawerOpen: true }) }),
		ClickedCloseDrawer: () => ({ model: evolve(model, { isDrawerOpen: false }) }),
		ClickedOpenSettings: () => openSettings(model),
		PickedSettingsTab: ({ tab }) => showSettingsTab(model, tab),
		MovedSettingsTab: ({ by }) => {
			const index = SETTINGS_TABS.indexOf(model.settingsTab);
			const next = SETTINGS_TABS[Math.min(Math.max(index + by, 0), SETTINGS_TABS.length - 1)]!;
			return next === model.settingsTab ? { model } : showSettingsTab(model, next);
		},
		ReceivedMcpServers: ({ servers }) => ({
			model: withMcp(model, {
				maybeServers: Option.some(servers),
				maybeLoadError: Option.none(),
				removing: model.mcp.removing.filter((name) => servers.some((server) => server.name === name)),
			}),
		}),
		FailedLoadMcpServers: ({ error }) => ({ model: withMcp(model, { maybeLoadError: Option.some(error) }) }),
		ChangedMcpDraft: ({ field, value }) => ({
			model: withMcp(model, { draft: { ...model.mcp.draft, [field]: value }, maybeAddError: Option.none() }),
		}),
		SubmittedMcpServer: () => addMcpServer(model, model.mcp.draft),
		ClickedSuggestedMcpServer: ({ draft }) => addMcpServer(model, draft),
		SucceededAddMcpServer: ({ server }) => ({
			model: withMcp(model, {
				maybeServers: Option.some(withServer(Option.getOrElse(model.mcp.maybeServers, () => []), server)),
				// Only a form add clears the form; the suggestion never filled it.
				draft: Option.contains(model.mcp.maybeAdding, model.mcp.draft.name.trim()) ? EMPTY_MCP_DRAFT : model.mcp.draft,
				maybeAdding: Option.none(),
				maybeAddError: Option.none(),
			}),
		}),
		RejectedMcpServer: ({ message }) => ({ model: withMcp(model, { maybeAdding: Option.none(), maybeAddError: Option.some(message) }) }),
		ClickedRemoveMcpServer: ({ name }) => ({ model: withMcp(model, { maybeConfirmRemove: Option.some(name) }) }),
		CancelledRemoveMcpServer: () => ({ model: withMcp(model, { maybeConfirmRemove: Option.none() }) }),
		ConfirmedRemoveMcpServer: ({ name }) => ({
			model: withMcp(model, { maybeConfirmRemove: Option.none(), removing: [...model.mcp.removing, name] }),
			commands: [RemoveMcpServer.make({ name })],
		}),
		FailedRemoveMcpServer: ({ name, error }) => ({
			model: withMcp(model, { removing: model.mcp.removing.filter((known) => known !== name), maybeLoadError: Option.some(error) }),
		}),
		ToggledMcpTools: ({ name }) => ({
			model: withMcp(model, {
				expanded: model.mcp.expanded.includes(name) ? model.mcp.expanded.filter((known) => known !== name) : [...model.mcp.expanded, name],
			}),
		}),
		PickedTextSize: ({ size }) => withSettings(model, { textSize: size }),
		PickedEnterMode: ({ mode }) => withSettings(model, { enterMode: mode }),
		PickedDefaultModel: ({ model: chosen }) => withSettings(model, { defaultModel: chosen }),
		ClickedToggleTheme: () => {
			const theme = model.theme === "dark" ? "light" : "dark";
			return { model: evolve(model, { theme }), commands: [SaveTheme.make({ theme })] };
		},
		ClickedTogglePanel: () => ({ model: evolve(model, { isPanelOpen: !model.isPanelOpen }) }),
		RequestedOpenRowMenu: ({ triggerId }) => {
			const key = keyOfRowId(triggerId);
			return key === undefined ? { model } : { model: evolve(model, { maybeRowMenu: Option.some(key), maybePeekKey: Option.none() }) };
		},
		RequestedCloseRowMenu: () => ({ model: evolve(model, { maybeRowMenu: Option.none() }) }),
		PickedRowAction: ({ value }) =>
			Option.match(model.maybeRowMenu, {
				onNone: () => ({ model }),
				onSome: (key) => {
					const closed = evolve(model, { maybeRowMenu: Option.none() });
					return value === "rename"
						? startRename(closed, key)
						: value === "delete"
							? { model: evolve(closed, { maybeDeleteKey: Option.some(key) }) }
							: { model: closed };
				},
			}),
		ChangedRenameDraft: ({ value }) => ({
			model: evolve(model, { maybeRename: Option.map(model.maybeRename, (rename) => ({ ...rename, draft: value.slice(0, MAX_TITLE_LENGTH) })) }),
		}),
		CommittedRename: () => commitRename(model),
		CancelledRename: () => ({ model: evolve(model, { maybeRename: Option.none() }) }),
		FailedRename: ({ chatKey, previous }) => {
			const restored = withTitle(model, chatKey, previous);
			return { model: restored, commands: [SaveRecent.make({ recent: restored.recent })] };
		},
		RequestedCloseDeleteConfirm: () => ({ model: evolve(model, { maybeDeleteKey: Option.none() }) }),
		ConfirmedDelete: () =>
			Option.match(model.maybeDeleteKey, {
				onNone: () => ({ model }),
				onSome: (key) => ({
					model: evolve(model, { maybeDeleteKey: Option.none(), deleting: [...model.deleting.filter((known) => known !== key), key] }),
					commands: [DeleteChat.make({ chatKey: key })],
				}),
			}),
		SucceededDelete: ({ chatKey }) => withoutChat(model, chatKey),
		FailedDelete: ({ chatKey }) => ({ model: evolve(model, { deleting: model.deleting.filter((known) => known !== chatKey) }) }),
		ReceivedRemoved: ({ key }) => withoutChat(model, key),
		RequestedOpenPeek: ({ triggerId }) => {
			const key = keyOfRowId(triggerId);
			const isBusy = Option.isSome(model.maybeRowMenu) || Option.exists(model.maybeRename, (rename) => rename.key === key);
			return key === undefined || isBusy ? { model } : { model: evolve(model, { maybePeekKey: Option.some(key) }) };
		},
		RequestedClosePeek: () => ({ model: evolve(model, { maybePeekKey: Option.none() }) }),

		RequestedOpenPicker: ({ place }) => ({
			model: evolve(model, {
				maybePicker: Option.some(place),
				nameDraft: Option.match(Option.map(model.maybeChat, mascotOfChat), { onNone: () => "", onSome: (mascot) => mascot.name }),
			}),
		}),
		RequestedClosePicker: () => {
			const committed = commitName(model);
			return { ...committed, model: evolve(committed.model, { maybePicker: Option.none() }) };
		},
		PickedMascotShape: ({ shape }) => withMascot(model, (mascot) => ({ ...mascot, shape })),
		PickedMascotColor: ({ color }) => withMascot(model, (mascot) => ({ ...mascot, color })),
		PickedMascotAccessory: ({ accessory }) => withMascot(model, (mascot) => ({ ...mascot, accessory })),
		UpdatedMascotName: ({ value }) => ({ model: evolve(model, { nameDraft: value.slice(0, MAX_MASCOT_NAME) }) }),
		CommittedMascotName: () => commitName(model),
		ClickedSurpriseMascot: () => ({ model, commands: [RollMascot.make({})] }),
		RolledMascot: ({ mascot }) => withMascot(model, () => mascot),
		ClickedNextMascot: () => ({ model, commands: [GenerateNextKey.make({})] }),
		GeneratedNextKey: ({ key }) => ({ model: evolve(model, { nextKey: key }) }),

		ChangedDraft: ({ value }) => ({ model: evolve(model, { draft: value }) }),
		// Enter does what the settings say; ⌘ Enter does the other.
		SubmittedDraft: () => submit(model, model.draft, model.settings.enterMode),
		SubmittedDraftToQueue: () => submit(model, model.draft, model.settings.enterMode === "steer" ? "queue" : "steer"),
		ClickedRemoveQueued: ({ chatKey, sendId }) =>
			changeAgent(
				model,
				chatKey,
				(agent) => ({ ...agent, inbox: agent.inbox.filter((item) => item.sendId !== sendId) }),
				RemoveQueued.make({ chatKey, sendId }),
			),
		ClickedRetry: ({ prompt }) => submit(model, prompt),
		ClickedStop: ({ chatKey, run }) =>
			withChat(model, chatKey, (chat) => ({
				chat: { ...chat, maybeStopping: Option.some(run) },
				commands: [StopRun.make({ chatKey, run })],
			})),
		FailedStop: ({ chatKey, error }) =>
			withChat(model, chatKey, (chat) => ({ chat: { ...chat, maybeStopping: Option.none(), maybeAgentError: Option.some(error) } })),
		ClickedAttach: () => ({ model, commands: [pickImages()] }),
		AddedFiles: ({ files }) => addFiles(model, files),
		RejectedFiles: () => ({ model: evolve(model, { maybeAttachError: Option.some("Only PNG, JPEG, GIF and WebP images can be attached.") }) }),
		StartedUpload: ({ localId, scope, name, mime, size, previewUrl }) => ({
			model: evolve(model, {
				attachments: [
					...model.attachments,
					{ localId, scope, name, mime, size, previewUrl, progress: 0, state: "uploading", maybeUpload: Option.none(), error: "" },
				],
			}),
		}),
		ProgressedUpload: ({ localId, progress }) => ({ model: withAttachment(model, localId, (attachment) => ({ ...attachment, progress })) }),
		SucceededUpload: ({ localId, attachment: upload }) => ({
			model: withAttachment(model, localId, (attachment) => ({ ...attachment, progress: 1, state: "ready", maybeUpload: Option.some(upload) })),
		}),
		FailedUpload: ({ localId, error }) => ({ model: withAttachment(model, localId, (attachment) => ({ ...attachment, state: "failed", error })) }),
		ClickedRemoveAttachment: ({ localId }) => {
			const removed = model.attachments.find((attachment) => attachment.localId === localId);
			return {
				model: evolve(model, {
					attachments: model.attachments.filter((attachment) => attachment.localId !== localId),
					maybeAttachmentCard: Option.none(),
				}),
				commands: removed === undefined ? [] : [RevokePreview.make({ url: removed.previewUrl })],
			};
		},
		RequestedOpenAttachmentCard: ({ localId }) => ({ model: evolve(model, { maybeAttachmentCard: Option.some(localId) }) }),
		RequestedCloseAttachmentCard: () => ({ model: evolve(model, { maybeAttachmentCard: Option.none() }) }),
		ClickedOpenLightbox: ({ src, name, mime }) => ({
			model: evolve(model, { overlay: "lightbox", maybeLightbox: Option.some({ src, name, mime }), maybeAttachmentCard: Option.none() }),
		}),

		// The conversation creates the run. The route change that follows keeps this chat.
		CompletedStampNewChat: ({ chatKey, prompt, at, attachments }) => {
			const recent = withRecent(model, { key: chatKey, title: titleOf(prompt), at, seenAt: at });
			return {
				model: evolve(model, {
					draft: "",
					now: at,
					recent,
					maybeChat: Option.some({ ...emptyChatState(chatKey, ChatLoad.Ready()), maybePending: Option.some({ prompt, at, attachments }) }),
				}),
				commands: [
					navigate(chatRoute(chatKey)),
					SaveRecent.make({ recent }),
					SendMessage.make({
						chatKey,
						prompt,
						mode: "queue",
						attachments,
						...(model.settings.defaultModel === DEFAULT_MODEL ? {} : { model: model.settings.defaultModel }),
					}),
					GenerateNextKey.make({}),
				],
			};
		},
		SucceededSend: ({ chatKey, prompt, outcome }) =>
			withChat(model, chatKey, (chat) => {
				switch (outcome._tag) {
					case "Started":
						// The pending bubble stays until the run's first entry arrives.
						return { chat: withoutHold(chat, prompt) };
					case "Held":
						return {
							chat: {
								...withoutHold(chat, prompt),
								maybePending: Option.none(),
								maybeAgent: Option.map(chat.maybeAgent, (agent) =>
									agent.inbox.some((known) => known.sendId === outcome.item.sendId)
										? agent
										: { ...agent, inbox: [...agent.inbox, outcome.item] },
								),
							},
						};
					case "Answered":
						return { chat: withoutHold(chat, prompt) };
				}
			}),
		FailedSend: ({ chatKey, prompt, error }) =>
			withChat(model, chatKey, (chat) => ({
				chat: { ...withoutHold(chat, prompt), maybePending: Option.none(), maybeSendError: Option.some(error) },
				// Give the message back, so it is not lost.
				model: evolve(model, { draft: model.draft.trim() === "" ? prompt : model.draft }),
			})),

		ClickedCopy: ({ runKey, text }) => ({ model, commands: [CopyText.make({ runKey, text })] }),
		CopiedAnswer: ({ runKey }) => ({
			model: evolve(model, { maybeCopiedKey: Option.some(runKey) }),
			commands: [WaitBeforeCopiedReset.make({ runKey })],
		}),
		ExpiredCopied: ({ runKey }) => ({
			model: evolve(model, { maybeCopiedKey: Option.filter(model.maybeCopiedKey, (key) => key !== runKey) }),
		}),

		ClickedAskChoice: ({ chatKey, callId, text }) =>
			changeAgent(model, chatKey, (agent) => ({ ...agent, ask: null }), AnswerAsk.make({ chatKey, callId, text })),
		ClickedAnswerInComposer: () => ({ model, commands: [focusComposer()] }),
		SelectedEffort: ({ chatKey, effort }) =>
			changeAgent(model, chatKey, (agent) => ({ ...agent, effort }), SetEffort.make({ chatKey, effort })),
		SelectedModel: ({ chatKey, model: chosen }) =>
			changeAgent(model, chatKey, (agent) => ({ ...agent, model: chosen }), SetModel.make({ chatKey, model: chosen })),
		ToggledRoutine: ({ chatKey, id, enabled }) =>
			changeAgent(
				model,
				chatKey,
				(agent) => ({ ...agent, routines: agent.routines.map((routine) => (routine.id === id ? { ...routine, enabled } : routine)) }),
				SetRoutineEnabled.make({ chatKey, id, enabled }),
			),
		ClickedDeleteRoutine: ({ chatKey, id }) =>
			changeAgent(
				model,
				chatKey,
				(agent) => ({ ...agent, routines: agent.routines.filter((routine) => routine.id !== id) }),
				DeleteRoutine.make({ chatKey, id }),
			),
		FailedAgentChange: ({ chatKey, error }) =>
			withChat(model, chatKey, (chat) => ({ chat: { ...chat, maybeAgentError: Option.some(error) } })),
		ReceivedAgent: ({ chatKey, agent }) => withAgent(model, chatKey, agent),
		ReceivedStatuses: ({ summaries }) => withSeen(evolve(model, { statuses: summaries }), summaries),
		ReceivedStatus: ({ summary }) => andThen(withStatus(model, summary), (next) => withSeen(next, [summary])),
		ClickedEnableNotifications: () => ({ model, commands: [RequestNotifications.make({})] }),
		CompletedNotificationPermission: ({ permission }) => ({ model: evolve(model, { notifications: permission }) }),

		SucceededLoadChat: ({ chatKey, items, maybeLive, agent }) =>
			andThen(
				withChat(model, chatKey, (chat) => {
					const isFirstLoad = chat.load._tag !== "Ready";
					const loaded = withItems(chat, items, false);
					const recent = recentOf(model, chatKey, items);
					return {
						chat: { ...loaded, load: ChatLoad.Ready(), maybeLive: newerLive(loaded.maybeLive, maybeLive) },
						model: evolve(model, { recent }),
						commands: [SaveRecent.make({ recent }), ...(isFirstLoad ? [ScrollToEnd.make({ smooth: false, onlyIfNear: false })] : [])],
					};
				}),
				(next) => withAgent(next, chatKey, agent),
			),
		FailedLoadChat: ({ chatKey, error, isMissing }) =>
			withChat(model, chatKey, (chat) => {
				// A new chat reads as empty until its first send lands; a chat with content is not missing.
				const hasContent = Option.isSome(chat.maybePending) || chat.items.length > 0;
				if (chat.load._tag === "Ready" && (hasContent || !isMissing)) return { chat };
				return { chat: { ...chat, load: isMissing ? ChatLoad.Missing() : ChatLoad.Failed({ error }) } };
			}),

		// Events sent while the connection was down are lost, so read the chat again.
		ConnectedChat: ({ chatKey }) =>
			withChat(model, chatKey, (chat) => ({
				chat: { ...chat, connection: ConnectionState.Connected() },
				commands: [LoadChat.make({ chatKey })],
			})),
		FailedChatConnection: ({ chatKey, error }) =>
			withChat(model, chatKey, (chat) => ({ chat: { ...chat, connection: ConnectionState.Disconnected({ error }) } })),
		AppendedItem: ({ chatKey, item }) =>
			withChat(model, chatKey, (chat) => ({
				chat: withItems(chat, [item], true),
				commands: [ScrollToEnd.make({ smooth: true, onlyIfNear: true })],
			})),
		ReceivedToken: ({ chatKey, ...delta }) => withChat(model, chatKey, (chat) => withDelta(chat, "text", delta)),
		ReceivedReasoning: ({ chatKey, ...delta }) => withChat(model, chatKey, (chat) => withDelta(chat, "reasoning", delta)),
		ReceivedTool: ({ chatKey, run, step, tool }) => withChat(model, chatKey, (chat) => ({ chat: withTool(chat, run, step, tool) })),
	});
