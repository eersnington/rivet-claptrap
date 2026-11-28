import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { platformLayer } from "./client.ts";
import { App, appProps } from "./main.ts";
import { AppRoute } from "./route.ts";

/**
 * The devtools overlay, on a local page or with `?devtools` in the URL. The
 * demo is a production build, so `import.meta.env.DEV` can't decide. The
 * dynamic import keeps the devtools out of the bundle other visitors load.
 */
const isDevToolsOn =
	["localhost", "127.0.0.1"].includes(location.hostname) || new URLSearchParams(location.search).has("devtools");

const devToolsLayer = isDevToolsOn
	? Layer.unwrap(
			Effect.promise(() => import("@effect/ui-devtools")).pipe(
				Effect.map(({ DevTools }) =>
					// The clock ticks four times a second and tokens stream fast; both would bury the timeline.
					DevTools.layer({ position: "BottomRight", exclude: ["Ticked", "ReceivedToken", "ReceivedReasoning"] }),
				),
			),
		)
	: Layer.empty;

// The entry provides only the platform: the Router, the engine client and
// `localStorage`. The app provides its own Commands.
const Main = BrowserHost.mount(App, appProps, document.getElementById("root") as HTMLElement).pipe(
	Layer.provide([BrowserRouter.layer({ routes: AppRoute }), platformLayer, devToolsLayer]),
);

Layer.launch(Main).pipe(Effect.runFork);
