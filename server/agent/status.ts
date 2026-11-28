/**
 * An agent's status, derived from what its tables already hold, so it is
 * never stored and can never disagree with them. It has no I/O.
 */
import type { AgentStatus, Ask } from "../../shared/conversation-api.ts";
import type { Step } from "../../shared/steps.ts";
import type { EndReason } from "../../shared/transcript.ts";

export interface StatusInputs {
	/** The active run's current step, or `undefined` between runs. */
	readonly activeStep: Step | undefined;
	readonly ask: Ask | null;
	/** The earliest time an enabled routine runs next. */
	readonly nextRoutineAt: number | undefined;
	readonly lastEnded: { readonly reason: EndReason; readonly message: string } | undefined;
}

/**
 * A run that waits on you comes first, then a run that works. Between runs,
 * an armed routine says when the agent runs next; otherwise the last run's
 * end says how it stopped.
 */
export const statusOf = ({ activeStep, ask, nextRoutineAt, lastEnded }: StatusInputs): AgentStatus => {
	if (activeStep !== undefined && ask !== null) return { _tag: "Waiting", question: ask.question };
	if (activeStep !== undefined) return { _tag: "Working", step: activeStep };
	if (nextRoutineAt !== undefined) return { _tag: "Scheduled", at: nextRoutineAt };
	switch (lastEnded?.reason) {
		case "stopped":
			return { _tag: "Stopped" };
		case "failed":
			return { _tag: "Failed", message: lastEnded.message };
		case "done":
		case undefined:
			return { _tag: "Idle" };
	}
};
