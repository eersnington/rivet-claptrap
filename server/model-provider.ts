/**
 * The language models, on Anthropic. The agent's web and code capabilities
 * are Anthropic server tools, so `ANTHROPIC_API_KEY` is the only key the app
 * needs. `ANTHROPIC_BASE_URL` points the client at another server.
 */
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { Config, Context, Effect, Layer, Option, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { DEFAULT_MODEL, Effort, MODELS, type ModelId } from "../shared/conversation-api.ts";

/** The model key is not set, so the agent cannot run. */
export class ModelProviderMissingKey extends Schema.TaggedError<ModelProviderMissingKey>()("ModelProviderMissingKey", {}) {
	override get message() {
		return "Set ANTHROPIC_API_KEY to run the agent.";
	}
}

/** Reads the key and the default model. Fails with `ModelProviderMissingKey` when no key is set. */
export const modelProviderChoice = Effect.gen(function* () {
	const apiKey = yield* Config.option(Config.Redacted("ANTHROPIC_API_KEY"));
	if (Option.isNone(apiKey)) return yield* new ModelProviderMissingKey();
	const defaultModel = yield* Config.String("ANTHROPIC_MODEL").pipe(Config.withDefault(DEFAULT_MODEL));
	return {
		apiKey: apiKey.value,
		apiUrl: yield* Config.option(Config.String("ANTHROPIC_BASE_URL")),
		defaultModel: MODELS.find((model) => model.id === defaultModel)?.id ?? DEFAULT_MODEL,
	};
});

/** Layer that provides `AnthropicClient`. */
export const anthropicClientLayer = Layer.unwrap(
	Effect.map(modelProviderChoice, (choice) =>
		AnthropicClient.layer({ apiKey: choice.apiKey, apiUrl: Option.getOrUndefined(choice.apiUrl) }),
	),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * The effort to send for `effort` on `model`: the effort itself when the
 * model accepts it, else the nearest level it accepts, the lower one on a
 * tie, or `undefined` when it accepts none.
 */
const acceptedEffort = (model: ModelId, effort: Effort): Effort | undefined => {
	const accepted: ReadonlyArray<Effort> = MODELS.find((known) => known.id === model)?.efforts ?? [];
	if (accepted.includes(effort)) return effort;
	const rank = (level: Effort) => Effort.literals.indexOf(level);
	const distance = (level: Effort) => Math.abs(rank(level) - rank(effort));
	let nearest: Effort | undefined;
	for (const level of accepted) {
		if (nearest === undefined) {
			nearest = level;
			continue;
		}
		const closer = distance(level) < distance(nearest);
		const lowerOnTie = distance(level) === distance(nearest) && rank(level) < rank(nearest);
		if (closer || lowerOnTie) nearest = level;
	}
	return nearest;
};

/** One `LanguageModel` for each model an agent can pick. */
export class Models extends Context.Service<
	Models,
	{
		/** Runs `effect`'s model calls on `model` at `effort`, or at the nearest effort `model` accepts. */
		readonly use: (
			model: ModelId,
			effort: Effort,
		) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, Exclude<R, LanguageModel.LanguageModel>>;
	}
>()("claptraps/Models") {
	static readonly layer = Layer.effect(
		Models,
		Effect.gen(function* () {
			const entries = yield* Effect.forEach(MODELS, ({ id }) =>
				AnthropicLanguageModel.make({ model: id, config: { thinking: { type: "adaptive", display: "summarized" } } }).pipe(
					Effect.map((model) => [id, model] as const),
				),
			);
			const byId = new Map<ModelId, LanguageModel.LanguageModel>(entries);
			const fallback = byId.get(DEFAULT_MODEL) ?? entries[0]![1];
			return Models.of({
				use: (model, effort) => (effect) => {
					const withModel = Effect.provideService(effect, LanguageModel.LanguageModel, byId.get(model) ?? fallback);
					const sent = acceptedEffort(model, effort);
					return sent === undefined
						? withModel
						: AnthropicLanguageModel.withConfigOverride(withModel, { output_config: { effort: sent } });
				},
			});
		}),
	).pipe(Layer.provide(anthropicClientLayer));
}
