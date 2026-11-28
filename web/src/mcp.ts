/**
 * The browser's side of the `McpServers` actor: the commands of the settings
 * dialog's MCP tab, and the live list while the dialog is open.
 */
import { Command, Component } from "@effect/ui";
import type { Client } from "@rivetkit/effect";
import { Cause, Effect, Layer, Schedule, Schema, Stream } from "effect";
import { McpServers } from "../../shared/conversation-api.ts";
import { RECONNECT_DELAY } from "./constant.ts";
import { Message } from "./message.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The one `McpServers` actor every claptrap reads. */
const handle = McpServers.client.pipe(Effect.map((client) => client.getOrCreate("all")));

/** Reads every server with its live status. */
export class ListMcpServers extends Command.Service<ListMcpServers>()("ListMcpServers", {
	args: {},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(handle, (servers) => () =>
			servers.ListMcpServers().pipe(
				Effect.map((list) => Message.ReceivedMcpServers({ servers: list })),
				Effect.catch((error) => Effect.succeed(Message.FailedLoadMcpServers({ error: messageOf(error) }))),
			),
		),
	);
}

/**
 * How long the form waits for the server to connect and save. After that it
 * says so; a save that still lands later shows up through the live list.
 */
const ADD_TIMEOUT = "30 seconds";

/** Connects to a server and saves it. The server refuses one it cannot reach, with a reason. */
export class AddMcpServer extends Command.Service<AddMcpServer>()("AddMcpServer", {
	args: { name: Schema.String, url: Schema.String, token: Schema.optional(Schema.String) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(handle, (servers) => (payload) =>
			servers.AddMcpServer(payload).pipe(
				Effect.map((server) => Message.SucceededAddMcpServer({ server })),
				Effect.timeout(ADD_TIMEOUT),
				Effect.catch((error) =>
					Effect.succeed(
						Message.RejectedMcpServer({
							message: Cause.isTimeoutError(error) ? "The server did not answer within 30 seconds. Check the URL and try again." : messageOf(error),
						}),
					),
				),
			),
		),
	);
}

export class RemoveMcpServer extends Command.Service<RemoveMcpServer>()("RemoveMcpServer", {
	args: { name: Schema.String },
	success: Schema.Union([Message, Component.Noop]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(handle, (servers) => ({ name }) =>
			servers.RemoveMcpServer({ name }).pipe(
				Effect.as(Component.noop),
				Effect.catch((error) => Effect.succeed(Message.FailedRemoveMcpServer({ name, error: messageOf(error) }))),
			),
		),
	);
}

export const mcpCommandsLayer = Layer.mergeAll(ListMcpServers.layer, AddMcpServer.layer, RemoveMcpServer.layer);

/**
 * The servers, live, while the settings dialog is open: a read on connect,
 * then each change. A lost connection opens a new one after a delay.
 */
export const mcpServerEvents: Stream.Stream<Message, never, Client.Client> = Stream.unwrap(
	Effect.gen(function* () {
		const connection = yield* (yield* McpServers.client).getOrCreate("all").connect;
		const servers = yield* connection.ListMcpServers();
		return Stream.concat(
			Stream.succeed(Message.ReceivedMcpServers({ servers })),
			connection.events.McpServersChanged.pipe(Stream.map(({ servers: next }): Message => Message.ReceivedMcpServers({ servers: next }))),
		);
	}),
).pipe(
	Stream.catch((error) => Stream.succeed(Message.FailedLoadMcpServers({ error: messageOf(error) }))),
	Stream.repeat(Schedule.spaced(RECONNECT_DELAY)),
);
