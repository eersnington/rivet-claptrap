import { Route } from "@effect/ui";
import { Schema } from "effect";

/** `/` starts a new agent. `/c/{key}` opens one, so a reload or a shared link opens it again. */
export const AppRoute = Route.union({
	Home: Route.make("/"),
	Chat: Route.make("/c/:key", { params: { key: Schema.String } }),
	NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

export const homeRoute = AppRoute.Home();

export const chatRoute = (key: string) => AppRoute.Chat({ params: { key } });

export const chatPath = (key: string) => AppRoute.print(chatRoute(key));

export const homePath = AppRoute.print(homeRoute);
