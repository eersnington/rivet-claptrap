/**
 * The agent's capabilities, merged into one toolkit and one prompt. To add
 * one, such as a full computer or skills, write its module and list it here.
 */
import { Layer } from "effect";
import { Toolkit } from "effect/ai";
import { code } from "./code.ts";
import { mcp } from "./mcp.ts";
import { memory } from "./memory.ts";
import { people } from "./people.ts";
import { schedule } from "./schedule.ts";
import { web } from "./web.ts";

/** `mcp` adds only a prompt section: its tools come from the servers added in Settings, see `McpTools`. */
export const CAPABILITIES = [web, code, mcp, memory, schedule, people] as const;

/** Every tool the model sees. */
export const AgentTools = Toolkit.merge(web.toolkit, code.toolkit, memory.toolkit, schedule.toolkit, people.toolkit);

/** The handlers of the tools the run makes itself. Needs `Sharding`. */
export const agentToolsLayer = Layer.mergeAll(web.handlers, code.handlers, memory.handlers, schedule.handlers, people.handlers);

/** The capability sections of the system prompt. */
export const capabilityPrompt = CAPABILITIES.map(({ title, prompt }) => `## ${title}\n${prompt}`).join("\n\n");
