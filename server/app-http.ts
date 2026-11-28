/**
 * The HTTP server of the app: the built frontend with `/config.json`,
 * `/token`, `/health` and `/uploads` on `PORT`. `RivetCluster.serve` serves the node's
 * Prometheus metrics on `127.0.0.1:RIVETKIT_METRICS_PORT`.
 */
import { createServer } from "node:http";
import { join } from "node:path";
import { NodeHttpServer } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http";
import { browserRivetConfig, browserTokenRoute, noStoreJson } from "./browser-token.ts";
import { rivetClientEndpoint, rivetClientLayer } from "./rivet-client.ts";
import { uploadRoutes } from "./uploads.ts";

const webRoot = join(import.meta.dirname, "../web/dist");

/** What the browser needs to reach the actors. It has no token; the browser gets one from `/token`. */
const configRoute = Layer.unwrap(
	Effect.map(browserRivetConfig, (rivet) => HttpRouter.add("GET", "/config.json", noStoreJson(rivet))),
);

/**
 * `/health` answers 200 once the node can serve. `RivetCluster.serve` starts
 * the RivetKit registry without waiting for it and has no ready signal, so
 * with a local engine the route asks that engine; a cluster's engine is
 * remote and up, so the started node is enough.
 */
const healthRoute = Layer.unwrap(
	Effect.gen(function* () {
		const localEngine = yield* rivetClientEndpoint;
		const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
		const isEngineUp =
			localEngine === undefined
				? Effect.succeed(true)
				: client.get(`${localEngine}/health`).pipe(
						Effect.as(true),
						Effect.catch(() => Effect.succeed(false)),
					);
		return HttpRouter.add(
			"GET",
			"/health",
			Effect.map(isEngineUp, (isUp) =>
				HttpServerResponse.jsonUnsafe({ status: isUp ? "ok" : "starting" }, { status: isUp ? 200 : 503 }),
			),
		);
	}),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * Layer that serves the app on `PORT`. Unknown paths get `index.html`, so the
 * browser routes them. It starts once the node has started.
 */
export const appHttpLayer = Layer.mergeAll(
	healthRoute,
	configRoute,
	browserTokenRoute,
	uploadRoutes,
	HttpStaticServer.layer({ root: webRoot, spa: true }),
).pipe(
	HttpRouter.serve,
	Layer.provide(
		NodeHttpServer.layerConfig(createServer, {
			port: Config.Port("PORT").pipe(Config.withDefault(8131)),
		}),
	),
	// `/uploads` reaches the `Chat` actors that hold the images.
	Layer.provide(rivetClientLayer),
);
