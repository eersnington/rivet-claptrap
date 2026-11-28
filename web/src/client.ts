/**
 * The Rivet client. The server gives the browser its endpoint and a
 * short-lived token, so no secret is in the page. The browser talks to one
 * actor per chat: the `Chat` actor, the live channel of the conversation.
 */
import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Client } from "@rivetkit/effect";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { Chat } from "../../shared/conversation-api.ts";

const ClientConfig = Schema.Struct({ endpoint: Schema.String, namespace: Schema.String });

const TokenBody = Schema.Struct({ token: Schema.NullOr(Schema.String) });
const decodeTokenBody = Schema.decodeUnknownEffect(TokenBody);

/** The server builds `/config.json` from its environment. The page reads it once. */
export const clientConfig = Effect.cached(
	Effect.tryPromise(() => fetch("/config.json").then((response) => response.json())).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(ClientConfig)),
		Effect.orDie,
	),
).pipe(Effect.runSync);

/** Reads a token from `/token`. It is `None` when the engine needs none, for example a local one. */
const fetchToken = (forceRefresh: boolean) =>
	Effect.tryPromise(async () => {
		const response = await fetch(forceRefresh ? "/token?refresh" : "/token");
		if (!response.ok) throw new Error(`/token answered ${response.status}`);
		return response.json();
	}).pipe(
		Effect.flatMap(decodeTokenBody),
		Effect.map(({ token }) => Option.fromNullishOr(token)),
	);

/** `getToken` must resolve to a token, so the first read of `/token` decides if the client gets one at all. */
const getToken: NonNullable<Client.Options["getToken"]> = ({ forceRefresh }) =>
	fetchToken(forceRefresh).pipe(
		Effect.flatMap(Option.match({ onNone: () => Effect.fail(new Error("/token has no token")), onSome: Effect.succeed })),
		Effect.runPromise,
	);

/** One Rivet client for the app. A config that cannot load crashes the app. */
const rivetClientLayer = Layer.unwrap(
	Effect.gen(function* () {
		const { endpoint, namespace } = yield* clientConfig;
		const maybeToken = yield* fetchToken(false);
		return Client.layer(Option.isNone(maybeToken) ? { endpoint, namespace } : { endpoint, namespace, getToken });
	}).pipe(Effect.orDie),
);

/** The browser's platform: the engine client and `localStorage`. */
export const platformLayer = Layer.mergeAll(rivetClientLayer, BrowserKeyValueStore.layerLocalStorage);

type ChatClient = Effect.Success<typeof Chat.client>;
export type ChatHandle = ReturnType<ChatClient["getOrCreate"]>;

/** The live channel of each chat, by its key. */
export class Chats extends Context.Service<Chats, { readonly handle: (chatKey: string) => ChatHandle }>()(
	"research/Chats",
) {
	static readonly layer = Layer.effect(
		Chats,
		Chat.client.pipe(Effect.map((client) => Chats.of({ handle: (chatKey) => client.getOrCreate(chatKey) }))),
	);
}
