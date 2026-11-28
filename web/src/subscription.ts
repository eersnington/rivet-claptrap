import { Router, Subscription } from "@effect/ui";
import { type Html, HtmlSubscription } from "@effect/ui/html";
import type { Client } from "@rivetkit/effect";
import { Clock, Effect, Option, Schedule, Stream } from "effect";
import { Chat, Directory } from "../../shared/conversation-api.ts";
import { RECONNECT_DELAY, TICK_INTERVAL } from "./constant.ts";
import { mcpServerEvents } from "./mcp.ts";
import { Message } from "./message.ts";
import { CHOICE_KEYS, type KeyAction, matchKey } from "./keys.ts";
import { activeRunOf, isChatBusy, type Model } from "./model.ts";
import { AppRoute } from "./route.ts";

/**
 * One live connection to the open chat. Its events name their run, and the
 * stream ends when the connection is lost; then it opens a new connection
 * after a delay. The connection stays open while the chat is open, because a
 * routine or your answer can start work at any time.
 */
const chatEvents = (chatKey: string): Stream.Stream<Message, never, Client.Client> =>
	Stream.unwrap(
		Effect.gen(function* () {
			const connection = yield* (yield* Chat.client).getOrCreate(chatKey).connect;
			return Stream.concat(
				Stream.succeed(Message.ConnectedChat({ chatKey })),
				Stream.mergeAll(
					[
						connection.events.Appended.pipe(Stream.map(({ item }): Message => Message.AppendedItem({ chatKey, item }))),
						connection.events.Token.pipe(Stream.map((token): Message => Message.ReceivedToken({ chatKey, ...token }))),
						connection.events.Reasoning.pipe(Stream.map((reasoning): Message => Message.ReceivedReasoning({ chatKey, ...reasoning }))),
						connection.events.ToolStreamed.pipe(Stream.map((tool): Message => Message.ReceivedTool({ chatKey, ...tool }))),
						connection.events.AgentChanged.pipe(Stream.map(({ agent }): Message => Message.ReceivedAgent({ chatKey, agent }))),
					],
					{ concurrency: "unbounded" },
				),
			);
		}),
	).pipe(
		Stream.catch((error) => Stream.succeed(Message.FailedChatConnection({ chatKey, error: error.message }))),
		Stream.repeat(Schedule.spaced(RECONNECT_DELAY)),
	);

const ticks = Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced(TICK_INTERVAL)).pipe(
	Stream.map((now) => Message.Ticked({ now })),
);

/**
 * The status of every agent in the sidebar, over one connection to the
 * directory: a read of the listed keys, then each change.
 */
const directoryEvents = (keys: ReadonlyArray<string>): Stream.Stream<Message, never, Client.Client> =>
	Stream.unwrap(
		Effect.gen(function* () {
			const connection = yield* (yield* Directory.client).getOrCreate("all").connect;
			const known = new Set(keys);
			const summaries = yield* connection.Statuses({ keys: [...keys] });
			return Stream.concat(
				Stream.succeed(Message.ReceivedStatuses({ summaries })),
				Stream.merge(
					connection.events.SummaryChanged.pipe(
						Stream.filter(({ summary }) => known.has(summary.key)),
						Stream.map(({ summary }): Message => Message.ReceivedStatus({ summary })),
					),
					connection.events.SummaryRemoved.pipe(
						Stream.filter(({ key }) => known.has(key)),
						Stream.map(({ key }): Message => Message.ReceivedRemoved({ key })),
					),
				),
			);
		}),
	).pipe(
		Stream.catch(() => Stream.empty),
		Stream.repeat(Schedule.spaced(RECONNECT_DELAY)),
	);

/** Whether a key's action does something on the page now. A key that does nothing keeps its browser default. */
const isKeyActive = (model: Model) => (action: KeyAction, key: string): boolean => {
	if (model.overlay === "lightbox") return action === "normal";
	if (model.overlay === "settings") return action === "help" || action === "settings" || action === "normal";
	if (model.overlay !== "none") return action === "help" || action === "palette" || action === "normal";
	// The row menu and the delete confirmation own the keyboard while they are open.
	if (Option.isSome(model.maybeRowMenu) || Option.isSome(model.maybeDeleteKey)) return false;
	const chat = Option.getOrUndefined(Option.filter(model.maybeChat, (open) => open.load._tag === "Ready"));
	const inChat = model.route._tag === "Chat";
	switch (action) {
		case "settings":
		case "palette":
		case "sidebar":
		case "newAgent":
		case "help":
		case "normal":
			return true;
		case "agentNext":
		case "agentPrev":
			return model.recent.length > 0;
		case "down":
		case "up":
		case "halfDown":
		case "halfUp":
		case "top":
		case "bottom":
		case "panel":
			return inChat;
		case "cycleModel":
		case "cycleEffort":
			return chat !== undefined && Option.isSome(chat.maybeAgent);
		case "rename":
		case "delete":
			return chat !== undefined && model.recent.some((recent) => recent.key === chat.key);
		case "insert":
			return model.route._tag === "Home" || chat !== undefined;
		case "stop":
			return chat !== undefined && Option.isSome(activeRunOf(chat)) && Option.isNone(chat.maybeStopping);
		case "choice": {
			const ask = chat === undefined ? null : Option.getOrNull(chat.maybeAgent)?.ask;
			if (ask === null || ask === undefined) return false;
			const index = CHOICE_KEYS.indexOf(key as (typeof CHOICE_KEYS)[number]);
			return index >= 0 && index < ask.choices.length;
		}
		case "steer":
		case "queue":
		case "settingsTab":
			return false;
	}
};

/** Up and down, or k and j, move between the settings dialog's tabs. A field keeps its own keys. */
const settingsTabMove = (event: HtmlSubscription.GlobalPayload<Html.KeyPayload>): number => {
	if (event.editable || event.composing || event.ctrl || event.meta || event.alt) return 0;
	if (event.key === "ArrowDown" || event.key === "j") return 1;
	if (event.key === "ArrowUp" || event.key === "k") return -1;
	return 0;
};

/** The one document listener for every key of the keymap. `update` acts on what it sends. */
const keyMessage = (model: Model) => (event: HtmlSubscription.GlobalPayload<Html.KeyPayload>): Message | undefined => {
	if (model.overlay === "settings") {
		const by = settingsTabMove(event);
		if (by !== 0) return Message.MovedSettingsTab({ by });
	}
	const pending = Option.getOrUndefined(Option.map(model.maybeKeyPrefix, (prefix) => prefix.key));
	const match = matchKey(event, pending, isKeyActive(model));
	switch (match._tag) {
		case "Action":
			return Message.PressedKey({ action: match.action, key: match.key });
		case "Prefix":
			return Message.StartedKeySequence({ key: match.key });
		case "None":
			return undefined;
	}
};

export const subscriptions = ({ model }: { readonly model: Model }) => {
	const openChat = Option.getOrUndefined(Option.filter(model.maybeChat, (chat) => chat.load._tag === "Ready"));
	const keys = model.recent.map((recent) => recent.key);
	// Timers move only while a run works, a send waits, or a routine counts down.
	const isTicking =
		openChat !== undefined &&
		(isChatBusy(openChat) || Option.exists(openChat.maybeAgent, (agent) => agent.status._tag === "Scheduled"));
	return [
		Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
		HtmlSubscription.onDocument("keydown", keyMessage(model), { preventDefault: true }),
		openChat !== undefined && Subscription.make("chat", openChat.key, () => chatEvents(openChat.key)),
		keys.length > 0 && Subscription.make("directory", keys.join(","), () => directoryEvents(keys)),
		isTicking && Subscription.make("clock", ticks),
		model.overlay === "settings" && Subscription.make("mcp", mcpServerEvents),
	];
};
