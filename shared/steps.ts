/**
 * What a tool call does, in words, from its name and input. The sidebar, the
 * agent's face and the trail all read a step through `stepOf`, so a new
 * capability adds its tools here once.
 */
import { Schema } from "effect";

export const StepKind = Schema.Literals(["think", "search", "read", "code", "remember", "schedule", "ask", "notify", "tool"]);
export type StepKind = typeof StepKind.Type;

/** A step of a run: what kind it is, and what it touches, for example a query or a host. */
export const Step = Schema.Struct({ kind: StepKind, detail: Schema.String });
export type Step = typeof Step.Type;

export const THINKING: Step = { kind: "think", detail: "" };

/** The words for a step while it runs, and once it is over. */
export const STEP_VERBS: Record<StepKind, readonly [running: string, over: string]> = {
	think: ["Thinking", "Thought"],
	search: ["Searching", "Searched"],
	read: ["Reading", "Read"],
	code: ["Running code", "Ran code"],
	remember: ["Checking notes", "Checked notes"],
	schedule: ["Scheduling", "Scheduled"],
	ask: ["Asking you", "Asked you"],
	notify: ["Notifying you", "Notified you"],
	tool: ["Using", "Used"],
};

const KIND_OF_TOOL: Record<string, StepKind> = {
	AnthropicWebSearch: "search",
	AnthropicWebFetch: "read",
	AnthropicCodeExecution: "code",
	save_note: "remember",
	recall_notes: "remember",
	list_notes: "remember",
	schedule: "schedule",
	cancel_routine: "schedule",
	list_routines: "schedule",
	ask_user: "ask",
	notify: "notify",
};

export const hostOf = (url: string) => {
	try {
		return new URL(url).host.replace(/^www\./, "");
	} catch {
		return url;
	}
};

const firstLine = (text: string, max = 80) => {
	const line = text.trim().split("\n")[0] ?? "";
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const parseInput = (input: string): Record<string, unknown> => {
	try {
		const value: unknown = JSON.parse(input);
		return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
	} catch {
		return {};
	}
};

/** An MCP tool, named `<server>__<tool>`, reads as "server · tool words"; any other tool keeps its name. */
const toolLabel = (name: string) => {
	const split = name.indexOf("__");
	if (split <= 0) return name;
	const server = name.slice(0, split);
	const tool = name.slice(split + 2).replaceAll("_", " ");
	return `${server} · ${tool}`;
};

/** The step of one tool call. `input` is the call's JSON text. */
export const stepOf = (name: string, input: string): Step => {
	const kind = KIND_OF_TOOL[name] ?? "tool";
	const params = parseInput(input);
	const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
	switch (kind) {
		case "search":
			return { kind, detail: text("query") };
		case "read":
			return { kind, detail: hostOf(text("url")) };
		case "code":
			return { kind, detail: firstLine(text("command") || text("code") || text("path")) };
		case "remember":
			return { kind, detail: firstLine(text("text") || text("query")) };
		case "schedule":
			return { kind, detail: firstLine(text("task")) };
		case "ask":
			return { kind, detail: firstLine(text("question")) };
		case "notify":
			return { kind, detail: firstLine(text("text")) };
		case "think":
			return { kind, detail: name };
		case "tool":
			return { kind, detail: toolLabel(name) };
	}
};
