/** Code: Anthropic's code execution sandbox, for calculation and data work. */
import { AnthropicTool } from "@effect/ai-anthropic";
import { Layer } from "effect";
import { Toolkit } from "effect/ai";
import type { Capability } from "./capability.ts";

const toolkit = Toolkit.make(AnthropicTool.CodeExecution_20250825());

export const code: Capability<Toolkit.Tools<typeof toolkit>> = {
	title: "Code",
	prompt: "Use code execution for every calculation, unit conversion, date arithmetic or table of numbers. Do not do math in your head.",
	toolkit,
	handlers: Layer.empty,
};
