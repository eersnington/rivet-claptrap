/**
 * Names a new agent from its first message with a small, fast model, in
 * parallel with the agent's first turn. It never delays the turn: the call is
 * forked, bounded by a short timeout, and any failure leaves the page's
 * fallback, the first words of the message.
 */
import { AnthropicLanguageModel } from "@effect/ai-anthropic";
import { Context, Duration, Effect, Layer, Option } from "effect";
import { LanguageModel } from "effect/ai";
import { anthropicClientLayer } from "./model-provider.ts";

/** The model that writes titles. Thinking is off, so a title costs one short reply. */
const TITLE_MODEL = "claude-haiku-5-5";

/** A title that takes longer than this is not worth waiting for. */
const TITLE_TIMEOUT = Duration.seconds(8);

const MAX_TITLE_CHARS = 48;

const INSTRUCTIONS =
	"Write a title for the task below. Use 2 to 5 plain words in sentence case. " +
	"Reply with the title only: no quotes, no emoji and no punctuation at the end.";

/** Trims what a model adds around a title: quotes, a label, end punctuation and extra words. */
export const cleanTitle = (text: string): Option.Option<string> => {
	const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
	const title = firstLine
		.replace(/^title\s*:\s*/i, "")
		.replace(/^["'“‘*\s]+|["'”’*\s]+$/g, "")
		.replace(/[.!?:;,]+$/, "")
		.replace(/\s+/g, " ")
		.split(" ")
		.slice(0, 6)
		.join(" ")
		.slice(0, MAX_TITLE_CHARS)
		.trim();
	return title === "" ? Option.none() : Option.some(title);
};

export class TitleWriter extends Context.Service<
	TitleWriter,
	{ readonly write: (prompt: string) => Effect.Effect<Option.Option<string>> }
>()("effect-rivet-agent/TitleWriter") {}

/** Writes titles with Claude Haiku. */
export const titleWriterLayer = Layer.effect(
	TitleWriter,
	Effect.gen(function* () {
		const model = yield* AnthropicLanguageModel.make({
			model: TITLE_MODEL,
			config: { thinking: { type: "disabled" }, output_config: { effort: "low" } },
		});
		return TitleWriter.of({
			write: (prompt) =>
				LanguageModel.generateText({
					prompt: [
						{ role: "system", content: INSTRUCTIONS },
						{ role: "user", content: [{ type: "text", text: prompt.slice(0, 2000) }] },
					],
				}).pipe(
					Effect.provideService(LanguageModel.LanguageModel, model),
					Effect.map((response) => cleanTitle(response.text)),
					Effect.timeoutOption(TITLE_TIMEOUT),
					Effect.map(Option.flatten),
					Effect.catchCause(() => Effect.succeed(Option.none())),
				),
		});
	}),
).pipe(Layer.provide(anthropicClientLayer), Layer.orDie);
