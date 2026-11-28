/** Web: Anthropic's server tools search the web and read pages during the model call. No extra key is needed. */
import { AnthropicTool } from "@effect/ai-anthropic";
import { Layer } from "effect";
import { Toolkit } from "effect/ai";
import type { Capability } from "./capability.ts";

const toolkit = Toolkit.make(
	AnthropicTool.WebSearch_20250305({ maxUses: 6 }),
	// Fetched pages stay short, so a run can read several and keep a bounded prompt.
	AnthropicTool.WebFetch_20250910({ maxUses: 6, maxContentTokens: 8000 }),
);

export const web: Capability<Toolkit.Tools<typeof toolkit>> = {
	title: "Web",
	prompt: [
		"Look things up before you answer; do not answer current facts from memory.",
		"Use web_search to find sources, then web_fetch to read the pages that matter.",
		"Cite each fact right after it with a Markdown link whose text is a number, for example [1](https://example.com/page). Link only pages you found or read.",
	].join(" "),
	toolkit,
	handlers: Layer.empty,
};
