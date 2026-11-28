/**
 * Where this process reaches the Rivet engine. In a cluster, Rivet sets
 * `RIVET_ENDPOINT` with its namespace and token, and RivetKit reads it. A
 * local engine has no `RIVET_ENDPOINT`, so the clients use the port that
 * `local.ts` gives the engine.
 */
import { Client } from "@rivetkit/effect";
import { Config, Effect, Layer, Option } from "effect";

/** The client endpoint to set, or `undefined` to let RivetKit read `RIVET_ENDPOINT`. */
export const rivetClientEndpoint = Effect.gen(function* () {
	const endpoint = yield* Config.option(Config.String("RIVET_ENDPOINT"));
	if (Option.isSome(endpoint)) return undefined;
	const enginePort = yield* Config.Port("RIVET_RUN_ENGINE_PORT").pipe(Config.withDefault(6420));
	return `http://127.0.0.1:${enginePort}`;
}).pipe(Effect.orDie);

/** The `@rivetkit/effect` client that the workflow uses to reach the `Chat` actors. */
export const rivetClientLayer = Layer.unwrap(
	Effect.map(rivetClientEndpoint, (endpoint) => (endpoint === undefined ? Client.layer() : Client.layer({ endpoint }))),
);
