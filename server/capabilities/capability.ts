/**
 * A capability is one module: a toolkit, the handlers of its own tools, and
 * a short section of the system prompt that says when to use it. The
 * registry merges every capability into the agent's toolkit and prompt.
 */
import type { Layer } from "effect";
import type { Tool, Toolkit } from "effect/ai";

export interface Capability<Tools extends Record<string, Tool.Any>, R = never> {
	readonly title: string;
	/** When to use the tools, in a few sentences. */
	readonly prompt: string;
	readonly toolkit: Toolkit.Toolkit<Tools>;
	/** The handlers of its own tools. Tools the provider runs need none. */
	readonly handlers: Layer.Layer<Tool.HandlersFor<Tools>, never, R>;
}
