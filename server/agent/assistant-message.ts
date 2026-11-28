/**
 * Reads one model reply, an assistant message as `effect/ai` encodes it, into
 * transcript entries: the reply itself and the results of the tools the
 * provider ran inside it. The tool calls the run must make are read back from
 * the saved reply, so a retry gets the first reply's calls. It has no I/O.
 */
import type { Entry, ToolCall } from "../../shared/transcript.ts";

/** An encoded message part, read loosely: only the fields this module uses. */
interface Part {
	readonly type?: unknown;
	readonly text?: unknown;
	readonly id?: unknown;
	readonly name?: unknown;
	readonly params?: unknown;
	readonly result?: unknown;
	readonly isFailure?: unknown;
	readonly providerExecuted?: unknown;
}

const MAX_TEXT = 1500;
const MAX_JSON = 2000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** JSON text of `value`, clipped, for a result the page shows as is. */
const clippedJson = (value: unknown) => clip(JSON.stringify(value) ?? "null", MAX_JSON);

/**
 * A short version of a tool result for the page: what a search found, the
 * page a fetch read, what code printed. The model keeps the full result.
 */
export const resultView = (name: string, result: unknown): string => {
	switch (name) {
		case "AnthropicWebSearch":
			return Array.isArray(result)
				? JSON.stringify(result.slice(0, 8).map((hit) => ({ url: text(record(hit)["url"]), title: text(record(hit)["title"]) })))
				: JSON.stringify({ error: text(record(result)["error_code"]) || "search failed" });
		case "AnthropicWebFetch": {
			const fetched = record(result);
			const document = record(fetched["content"]);
			const data = text(record(document["source"])["data"]);
			return JSON.stringify({
				url: text(fetched["url"]),
				title: text(document["title"]),
				// Fetched pages can start with a front matter block of metadata; the excerpt skips it.
				excerpt: clip(data.replace(/^---[\s\S]*?\n---\s*/, "").replace(/\s+/g, " ").trim(), 240),
				...(fetched["type"] === "web_fetch_result" ? {} : { error: text(fetched["error_code"]) || "fetch failed" }),
			});
		}
		case "AnthropicCodeExecution": {
			const ran = record(result);
			return JSON.stringify({
				stdout: clip(text(ran["stdout"]), MAX_TEXT),
				stderr: clip(text(ran["stderr"]), 500),
				returnCode: typeof ran["return_code"] === "number" ? ran["return_code"] : null,
			});
		}
		default:
			return clippedJson(result);
	}
};

type Assistant = Extract<Entry, { _tag: "Assistant" }>;

export interface ReadReply {
	readonly assistant: Assistant;
	/** The results of the tools the provider ran during the call. */
	readonly providerResults: ReadonlyArray<Extract<Entry, { _tag: "ToolResult" }>>;
}

/** The calls a saved reply asks the run to make itself, with their JSON parameters. */
export const userCallsOf = (assistant: Assistant) =>
	assistant.calls.flatMap((call) => (call.providerExecuted ? [] : [{ id: call.id, name: call.name, params: JSON.parse(call.input) as unknown }]));

/** Reads an encoded assistant message. `step` numbers the model call in its run. */
export const readReply = (step: number, message: unknown, paused: boolean): ReadReply => {
	const content = record(message)["content"];
	const parts: ReadonlyArray<Part> =
		typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Array<Part>) : [];

	// Text before a tool part is a note on the way; only the text after the last one is the answer.
	let answer = "";
	const reasoning: Array<string> = [];
	const settleNote = () => {
		if (answer.trim() !== "") reasoning.push(answer.trim());
		answer = "";
	};
	const calls: Array<ToolCall> = [];
	const providerResults: Array<Extract<Entry, { _tag: "ToolResult" }>> = [];
	for (const part of parts) {
		switch (part.type) {
			case "text":
				answer += text(part.text);
				break;
			case "reasoning":
				reasoning.push(text(part.text));
				break;
			case "tool-call": {
				settleNote();
				const call = {
					id: text(part.id),
					name: text(part.name),
					input: JSON.stringify(part.params ?? {}),
					providerExecuted: part.providerExecuted === true,
				};
				calls.push(call);
				break;
			}
			case "tool-result":
				settleNote();
				providerResults.push({
					_tag: "ToolResult",
					callId: text(part.id),
					name: text(part.name),
					output: resultView(text(part.name), part.result),
					isFailure: part.isFailure === true,
				});
				break;
		}
	}
	return {
		assistant: {
			_tag: "Assistant",
			step,
			text: answer.trim(),
			reasoning: reasoning.filter((part) => part.trim() !== "").join("\n\n"),
			calls,
			paused,
		},
		providerResults,
	};
};
