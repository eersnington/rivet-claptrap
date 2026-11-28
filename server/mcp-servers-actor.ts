/**
 * The `McpServers` actor: one actor, keyed `all`, that saves the MCP servers
 * you add in Settings in its SQLite. An add connects first and saves only a
 * server that works. The live connections belong to `McpTools`, so every
 * claptrap's next model call sees the change. Tokens stay in this SQLite and
 * this process; the browser only learns whether a server has one.
 */
import { db } from "@rivetkit/effect";
import { Effect } from "effect";
import { McpServerRejected, McpServers, McpServersChanged } from "../shared/conversation-api.ts";
import { type McpServerConfig, McpTools } from "./capabilities/mcp.ts";

const SCHEMA = ["CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, token TEXT)"];

/** A URL a server can be reached at, or the reason it is not one. */
const checkUrl = (url: string): Effect.Effect<string, McpServerRejected> => {
	try {
		const parsed = new URL(url.trim());
		if (parsed.protocol === "https:" || parsed.protocol === "http:") return Effect.succeed(parsed.toString());
	} catch {}
	return Effect.fail(new McpServerRejected({ message: "Enter a full http or https URL, like https://mcp.example.com/mcp." }));
};

/** Layer that runs the `McpServers` actor. Needs `McpTools`. */
export const mcpServersActorLayer = McpServers.toLayer(
	Effect.gen(function* () {
		const sql = yield* McpServers.sql;
		const events = yield* McpServers.events;
		const tools = yield* McpTools;

		const saved = sql<{ name: string; url: string; token: string | null }>`SELECT name, url, token FROM mcp_servers ORDER BY name`.pipe(
			Effect.map((rows): ReadonlyArray<McpServerConfig> => rows.map(({ name, url, token }) => ({ name, url, token: token ?? undefined }))),
			Effect.orDie,
		);

		/** Every saved server's view, connecting any this process does not know yet. */
		const list = Effect.flatMap(saved, tools.views);

		const announce = Effect.flatMap(list, (servers) => events.broadcast(McpServersChanged, { servers }));

		return McpServers.of({
			ListMcpServers: () => list,

			AddMcpServer: ({ payload: { name, url, token } }) =>
				Effect.gen(function* () {
					const config: McpServerConfig = { name, url: yield* checkUrl(url), token: token?.trim() || undefined };
					const connection = yield* tools.open(config);
					if (connection.status._tag === "Failed") {
						return yield* new McpServerRejected({ message: `Could not connect: ${connection.status.message}` });
					}

					// Saved before it goes live, so a crash in between leaves a server the next list connects again.
					yield* sql`
						INSERT INTO mcp_servers (name, url, token) VALUES (${config.name}, ${config.url}, ${config.token ?? null})
						ON CONFLICT (name) DO UPDATE SET url = excluded.url, token = excluded.token`.pipe(Effect.orDie);
					yield* tools.install(connection);
					yield* announce;
					return { name, url: config.url, hasToken: config.token !== undefined, status: connection.status };
				}),

			RemoveMcpServer: ({ payload: { name } }) =>
				Effect.gen(function* () {
					yield* sql`DELETE FROM mcp_servers WHERE name = ${name}`.pipe(Effect.orDie);
					yield* tools.remove(name);
					yield* announce;
				}),
		});
	}),
	{
		db: db({
			onMigrate: async (client) => {
				for (const statement of SCHEMA) await client.execute(statement);
			},
		}),
	},
);
