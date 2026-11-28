import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Component, Head, Router } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { commandsLayer } from "./command.ts";
import { DEFAULT_SETTINGS } from "./constant.ts";
import { RECENT_STORAGE_KEY, SETTINGS_STORAGE_KEY, THEME_STORAGE_KEY } from "./constant.ts";
import { Message } from "./message.ts";
import { EMPTY_MCP_STATE, Model, NotificationPermission, RecentChats, Settings, Theme } from "./model.ts";
import { AppRoute } from "./route.ts";
import { subscriptions } from "./subscription.ts";
import { openRoute, update } from "./update.ts";
import { view } from "./view/view.ts";

// PROPS

/** What the server said, what this browser saved, and the route the page opened on. */
const AppProps = Schema.Struct({
	route: AppRoute,
	now: Schema.Number,
	recent: RecentChats,
	theme: Theme,
	settings: Settings,
	notifications: NotificationPermission,
	nextKey: Schema.String,
	isWide: Schema.Boolean,
});
type AppProps = typeof AppProps.Type;

/** Bookmarks that are missing or do not decode give an empty list. */
const readRecent = Effect.gen(function* () {
	const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, RecentChats);
	return Option.getOrElse(yield* store.get(RECENT_STORAGE_KEY), () => []);
}).pipe(Effect.catch(() => Effect.succeed([])), Effect.provide(BrowserKeyValueStore.layerLocalStorage));

/** Settings that are missing or do not decode give the defaults. */
const readSettings = Effect.gen(function* () {
	const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Settings);
	return Option.getOrElse(yield* store.get(SETTINGS_STORAGE_KEY), () => DEFAULT_SETTINGS);
}).pipe(Effect.catch(() => Effect.succeed(DEFAULT_SETTINGS)), Effect.provide(BrowserKeyValueStore.layerLocalStorage));

/** The app is dark unless the reader chose light. */
const readTheme = Effect.gen(function* () {
	const saved = yield* (yield* KeyValueStore.KeyValueStore).get(THEME_STORAGE_KEY);
	return saved === "light" ? ("light" as const) : ("dark" as const);
}).pipe(Effect.catch(() => Effect.succeed("dark" as const)), Effect.provide(BrowserKeyValueStore.layerLocalStorage));

export const appProps = Effect.gen(function* () {
	return {
		route: yield* Router.currentRoute(AppRoute),
		now: yield* Clock.currentTimeMillis,
		recent: yield* readRecent,
		theme: yield* readTheme,
		settings: yield* readSettings,
		notifications: typeof Notification === "undefined" ? ("unsupported" as const) : Notification.permission,
		nextKey: crypto.randomUUID(),
		isWide: window.matchMedia("(min-width: 1180px)").matches,
	} satisfies AppProps;
});

// INIT

const init = (props: AppProps) => {
	const model: Model = {
		route: AppRoute.Home(),
		now: props.now,
		draft: "",
		theme: props.theme,
		settings: props.settings,
		settingsTab: "general",
		mcp: EMPTY_MCP_STATE,
		isSidebarOpen: true,
		isDrawerOpen: false,
		recent: props.recent,
		maybeChat: Option.none(),
		maybeCopiedKey: Option.none(),
		statuses: [],
		notifications: props.notifications,
		nextKey: props.nextKey,
		isPanelOpen: props.isWide,
		maybePicker: Option.none(),
		nameDraft: "",
		attachments: [],
		savedDrafts: [],
		maybeAttachmentCard: Option.none(),
		maybeLightbox: Option.none(),
		maybeAttachError: Option.none(),
		maybeRowMenu: Option.none(),
		maybeRename: Option.none(),
		maybeDeleteKey: Option.none(),
		deleting: [],
		maybePeekKey: Option.none(),
		overlay: "none",
		paletteQuery: "",
		paletteIndex: 0,
		maybeKeyPrefix: Option.none(),
		keyPrefixCount: 0,
		isComposerFocused: false,
	};
	return openRoute(model, props.route);
};

/**
 * The tab title: the open claptrap's name and its chat's title, or the
 * app's. A count in front says how many claptraps wait on you or have news,
 * so a background tab shows updates.
 */
const titleOf = (model: Model) => {
	const needs = model.statuses.filter((summary) => {
		const recent = model.recent.find((chat) => chat.key === summary.key);
		const isUnread = recent?.seenAt !== undefined && summary.at > recent.seenAt;
		return summary.status._tag === "Waiting" || isUnread;
	}).length;
	const prefix = needs > 0 ? `(${needs}) ` : "";
	const page = Option.getOrElse(
		Option.flatMap(model.maybeChat, (chat) =>
			Option.map(chat.maybeAgent, (agent) => (agent.title === "" ? agent.mascot.name : `${agent.mascot.name} · ${agent.title}`)),
		),
		() => "Claptraps",
	);
	return prefix + page;
};

// APP

/** The whole app, as one component. It provides its own Commands, so they live as long as it does. */
export const App = Html.component({
	name: "App",
	props: AppProps,
	model: Model,
	message: Message,
	// A reload starts fresh from storage and the server, never from a Model saved in history.
	restore: false,
})
	.make({
		init: ($) => {
			const { model, commands = [] } = init($.props);
			return $.set(model).run(...commands);
		},
		update: ($, message) => {
			const { model, commands = [] } = update($.model, message);
			return $.set(model).run(...commands);
		},
		subscriptions,
		head: ({ model }) => [Head.title(titleOf(model))],
		view,
	})
	.pipe(Component.provide(commandsLayer));
