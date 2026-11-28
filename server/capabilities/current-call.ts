/**
 * What a tool handler knows about the call it serves: its conversation, its
 * run and its id. A tool lists `CurrentCall` in its `dependencies`, and the
 * run workflow provides it for each call.
 */
import { Context, type Effect } from "effect";

export class CurrentCall extends Context.Service<
	CurrentCall,
	{
		readonly conversation: string;
		readonly run: number;
		readonly callId: string;
		/**
		 * Parks the call: the run waits, durably, until the entity completes the
		 * call's `callReply`, and the handler's own result is dropped. `ask_user`
		 * parks until you answer.
		 */
		readonly park: Effect.Effect<void>;
	}
>()("claptraps/CurrentCall") {}
