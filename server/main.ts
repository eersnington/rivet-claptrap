/**
 * The server: one Rivet node that runs the app on Effect Cluster.
 *
 * - `RivetCluster.serve` hosts the `Conversation` entity and the `AgentRun`
 *   workflow, each instance as its own Rivet Actor with its own SQLite.
 * - The `Chat` actor is the live channel of each chat, and the `Directory`
 *   actor the live status of every agent. They are `@rivetkit/effect`
 *   actors, and they join the same RivetKit registry through `registry.use`.
 *   `Chat` calls the entity through a client-side cluster layer.
 * - The app's HTTP server starts once the node is up.
 *
 * In a cluster, Rivet sets `RIVET_ENDPOINT` and friends. `local.ts` sets
 * `RIVET_RUN_ENGINE=1` instead, so RivetKit starts a local engine.
 */
import { NodeRuntime } from "@effect/platform-node";
import { RivetCluster } from "@rivet-dev/effect-cluster";
import { Registry } from "@rivetkit/effect";
import { Effect, Layer } from "effect";
import { agentPublisherLayer } from "./agent/publisher.ts";
import { appHttpLayer } from "./app-http.ts";
import { McpTools } from "./capabilities/mcp.ts";
import { agentToolsLayer } from "./capabilities/registry.ts";
import { chatActorLayer } from "./chat-actor.ts";
import { Conversation } from "./cluster-api.ts";
import { conversationEntityLayer } from "./conversation-entity.ts";
import { directoryActorLayer } from "./directory-actor.ts";
import { mcpServersActorLayer } from "./mcp-servers-actor.ts";
import { Models, modelProviderChoice } from "./model-provider.ts";
import { rivetClientEndpoint, rivetClientLayer } from "./rivet-client.ts";
import { agentRunLayer } from "./run-workflow.ts";
import { titleWriterLayer } from "./title-writer.ts";
import { MAX_ACTOR_MESSAGE_BYTES } from "./uploads.ts";

/** The entity and workflow handlers that Cluster hosts. */
const clusterHandlersLayer = Layer.mergeAll(conversationEntityLayer, agentRunLayer).pipe(
	Layer.provide(Layer.mergeAll(agentToolsLayer, agentPublisherLayer.pipe(Layer.provideMerge(rivetClientLayer)))),
);

const nodeLayer = Layer.unwrap(
	Effect.gen(function* () {
		const endpoint = yield* rivetClientEndpoint;
		const client = endpoint === undefined ? undefined : { endpoint };

		// Registers the `Chat` and `Directory` actors into the
		// `@rivetkit/effect` registry, so their RivetKit definitions can join
		// the cluster's registry.
		const registry = yield* Registry.Registry;
		// One set of MCP connections, shared by the Chat actor, the run and the `McpServers` actor.
		const mcpTools = Layer.succeedContext(yield* Layer.build(McpTools.layer.pipe(Layer.provide(rivetClientLayer))));
		yield* Layer.build(directoryActorLayer);
		yield* Layer.build(mcpServersActorLayer.pipe(Layer.provide(mcpTools)));
		yield* Layer.build(
			chatActorLayer.pipe(
				Layer.provide(
					Layer.mergeAll(Models.layer, mcpTools, titleWriterLayer, rivetClientLayer, RivetCluster.layer({ entities: [Conversation], client })),
				),
			),
		);

		yield* Layer.build(
			RivetCluster.serve(clusterHandlersLayer.pipe(Layer.provide(mcpTools)), {
				entities: [Conversation],
				client,
				registry: {
					use: Object.fromEntries(registry.rivetkitActors),
					startServices: false,
					runtime: "native",
					// An upload crosses the `Chat` actor's boundary in one message.
					maxIncomingMessageSize: MAX_ACTOR_MESSAGE_BYTES,
					maxOutgoingMessageSize: MAX_ACTOR_MESSAGE_BYTES,
				},
			}),
		);
		return appHttpLayer;
	}),
).pipe(Layer.provide(Registry.layer()));

// The agent needs a real model, so check the key before anything starts.
const program = Effect.gen(function* () {
	yield* modelProviderChoice;
	return yield* Layer.launch(nodeLayer);
}).pipe(
	Effect.catchTag("ModelProviderMissingKey", (error) =>
		Effect.sync(() => {
			process.stderr.write(`${error.message}\n`);
			process.exitCode = 1;
		}),
	),
);

NodeRuntime.runMain(program);
