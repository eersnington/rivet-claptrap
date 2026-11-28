import { DevToolsVite } from "@effect/ui-devtools/node";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/** The running app server, which `pnpm dev:web` proxies to. */
const APP_SERVER = process.env.AGENT_SERVER ?? "http://127.0.0.1:8131";

export default defineConfig({
	root: import.meta.dirname,
	// The devtools plugin starts its MCP server under `vite dev` only. Each
	// demo has its own port, so several can run side by side.
	plugins: [tailwindcss(), DevToolsVite.plugin({ dispatch: true, port: 4781 })],
	optimizeDeps: {
		entries: ["src/entry.ts"],
	},
	server: {
		port: 8181,
		strictPort: true,
		proxy: {
			"/config.json": APP_SERVER,
			"/token": APP_SERVER,
			"/health": APP_SERVER,
			"/uploads": APP_SERVER,
		},
	},
});
