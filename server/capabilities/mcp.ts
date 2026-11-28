/**
 * MCP: tools from remote MCP servers, through effect/ai's `McpClient`. You
 * add servers in Settings; the `McpServers` actor saves them and this
 * process keeps one connection to each. Each server's tools join the agent's
 * toolkit as `<server>__<tool>`, and the run makes each call in its own
 * activity like any other tool, so a restart reruns only an unfinished call.
 */
import { Cause, Context, Duration, Effect, Exit, Layer, Ref, Scope } from "effect";
import { McpClient, McpProtocol, Toolkit } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { McpServers, type McpServerView } from "../../shared/conversation-api.ts";
import type { Capability } from "./capability.ts";

/**
 * Bounds one attempt to connect and list tools. Public servers are sometimes
 * slow to list tools, so an add tries twice and still answers before the
 * browser's 30 second limit.
 */
const CONNECT_TIMEOUT = Duration.seconds(12);

/** Bounds closing a connection, so a server that never answers the close cannot hold up a replace or remove. */
const CLOSE_TIMEOUT = Duration.seconds(5);

/** Bounds one MCP tool call. */
const CALL_TIMEOUT = Duration.seconds(60);

/** A saved server. Only this process and the `McpServers` actor see the token. */
export interface McpServerConfig {
	readonly name: string;
	readonly url: string;
	readonly token: string | undefined;
}

/** Tool failures, transport errors included, go back to the model as results. */
type McpToolkit = Toolkit.WithHandler<Record<string, McpClient.RemoteTool<"text", "return">>>;

/** One server this process knows: its connection and tools, or why it has none. */
export interface McpConnection {
	readonly config: McpServerConfig;
	readonly scope: Scope.Closeable | undefined;
	readonly toolkit: McpToolkit | undefined;
	readonly status: McpServerView["status"];
}

const emptyToolkit: McpToolkit = { tools: {}, handle: () => Effect.die("no MCP tools") };

/** One toolkit whose calls go to the server that has the tool. */
const mergeToolkits = (toolkits: ReadonlyArray<McpToolkit>): McpToolkit => ({
	tools: Object.assign({}, ...toolkits.map((toolkit) => toolkit.tools)),
	handle: (name, params, id) => {
		const owner = toolkits.find((toolkit) => name in toolkit.tools) ?? emptyToolkit;
		return owner.handle(name, params, id);
	},
});

/** The first line of a failure, for the browser. */
const failureMessage = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause);
	const text = error instanceof Error ? error.message : String(error);
	return text.split("\n")[0] || "could not connect";
};

/** Closes a connection in the background, so the caller never waits on the server. */
const closeLater = (scope: Scope.Closeable) => Effect.forkDetach(Scope.close(scope, Exit.void).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore));

/** One attempt: a connection and its tools, or a failure that has already closed its scope. */
const attempt = (config: McpServerConfig) =>
	Effect.gen(function* () {
		const scope = yield* Scope.make();
		const connected = yield* Effect.gen(function* () {
			const context = yield* Layer.buildWithScope(
				McpClient.layerHttp({
					name: "claptraps",
					version: "0.1.0",
					protocol: McpProtocol.v2025_11_25,
					url: config.url,
					timeout: CONNECT_TIMEOUT,
					headers: config.token === undefined ? undefined : { authorization: `Bearer ${config.token}` },
				}).pipe(Layer.provide(FetchHttpClient.layer)),
				scope,
			);
			const client = Context.get(context, McpClient.McpClient);
			return yield* McpClient.toolkit(client, { prefix: `${config.name}__`, timeout: CALL_TIMEOUT, failureMode: "return" });
		}).pipe(Effect.timeout(CONNECT_TIMEOUT), Effect.exit);
		if (Exit.isFailure(connected)) {
			yield* closeLater(scope);
			return yield* Effect.failCause(connected.cause);
		}
		return { scope, toolkit: connected.value };
	});

/** Opens a connection that lives until its scope closes, trying twice. A failure becomes the status. */
const open = (config: McpServerConfig): Effect.Effect<McpConnection> =>
	Effect.gen(function* () {
		const connected = yield* attempt(config).pipe(Effect.retry({ times: 1 }), Effect.exit);

		if (Exit.isSuccess(connected)) {
			const { scope, toolkit } = connected.value;
			const tools = Object.keys(toolkit.tools).map((tool) => tool.slice(config.name.length + 2));
			yield* Effect.logInfo("connected MCP server").pipe(Effect.annotateLogs({ server: config.name, tools: tools.length }));
			return { config, scope, toolkit, status: { _tag: "Connected", tools } } as const;
		}

		const message = failureMessage(connected.cause);
		yield* Effect.logWarning("MCP server unavailable; check its URL and token").pipe(Effect.annotateLogs({ server: config.name, error: message }));
		return { config, scope: undefined, toolkit: undefined, status: { _tag: "Failed", message } } as const;
	});

/** The live connections of this process, filled from the `McpServers` actor on first use. */
export class McpTools extends Context.Service<
	McpTools,
	{
		/** Every connected server's tools. */
		readonly current: Effect.Effect<McpToolkit>;
		/** Connects to `config` without changing what is live. */
		readonly open: (config: McpServerConfig) => Effect.Effect<McpConnection>;
		/** Makes `connection` live, replacing and closing any server with its name. */
		readonly install: (connection: McpConnection) => Effect.Effect<void>;
		/** Closes and forgets the server called `name`. */
		readonly remove: (name: string) => Effect.Effect<void>;
		/** What the browser sees of each server in `configs`, connecting any this process does not know yet. */
		readonly views: (configs: ReadonlyArray<McpServerConfig>) => Effect.Effect<ReadonlyArray<McpServerView>>;
	}
>()("claptraps/McpTools") {
	/** Needs a Rivet `Client`, to wake the `McpServers` actor. */
	static readonly layer = Layer.effect(
		McpTools,
		Effect.gen(function* () {
			const serversActor = (yield* McpServers.client).getOrCreate("all");
			const connections = yield* Ref.make(new Map<string, McpConnection>());
			const loaded = yield* Ref.make(false);

			// Closes every connection when the process stops.
			yield* Effect.addFinalizer(() =>
				Effect.flatMap(Ref.get(connections), (all) =>
					Effect.forEach(all.values(), (connection) => (connection.scope === undefined ? Effect.void : Scope.close(connection.scope, Exit.void)), {
						discard: true,
					}),
				),
			);

			const install = (connection: McpConnection) =>
				Effect.gen(function* () {
					const previous = (yield* Ref.get(connections)).get(connection.config.name);
					yield* Ref.update(connections, (all) => new Map(all).set(connection.config.name, connection));
					if (previous?.scope !== undefined && previous.scope !== connection.scope) yield* closeLater(previous.scope);
				});

			const remove = (name: string) =>
				Effect.gen(function* () {
					const previous = (yield* Ref.get(connections)).get(name);
					yield* Ref.update(connections, (all) => {
						const next = new Map(all);
						next.delete(name);
						return next;
					});
					if (previous?.scope !== undefined) yield* closeLater(previous.scope);
				});

			const views = (configs: ReadonlyArray<McpServerConfig>) =>
				Effect.forEach(
					configs,
					(config) =>
						Effect.gen(function* () {
							const known = (yield* Ref.get(connections)).get(config.name);
							const same = known !== undefined && known.config.url === config.url && known.config.token === config.token;
							const connection = same ? known : yield* open(config);
							if (!same) yield* install(connection);
							return { name: config.name, url: config.url, hasToken: config.token !== undefined, status: connection.status };
						}),
					{ concurrency: "unbounded" },
				);

			// The first model call wakes the `McpServers` actor, whose list connects every saved server through `views`.
			const ensureLoaded = Effect.gen(function* () {
				if (yield* Ref.get(loaded)) return;
				yield* serversActor.ListMcpServers().pipe(
					Effect.andThen(Ref.set(loaded, true)),
					Effect.catchCause((cause) =>
						Effect.logWarning("could not load MCP servers; claptraps run without MCP tools").pipe(
							Effect.annotateLogs({ error: failureMessage(cause) }),
						),
					),
				);
			});

			const current = Effect.gen(function* () {
				yield* ensureLoaded;
				const all = yield* Ref.get(connections);
				return mergeToolkits([...all.values()].flatMap((connection) => (connection.toolkit === undefined ? [] : [connection.toolkit])));
			});

			return McpTools.of({ current, open, install, remove, views });
		}),
	);
}

export const mcp: Capability<{}> = {
	title: "MCP",
	prompt: [
		"Tools named `<server>__<tool>` come from MCP servers the user connected.",
		"Use them when a task needs that server's data, and say which server an answer came from.",
	].join(" "),
	toolkit: Toolkit.make(),
	handlers: Layer.empty,
};
