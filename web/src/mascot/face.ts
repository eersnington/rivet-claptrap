/**
 * What a mascot's face shows, from its agent's status. The page decides the
 * face; the mascot's own animation decides how it moves into and through it.
 */
import type { AgentStatus, AgentSummary } from "../../../shared/conversation-api.ts";
import type { StepKind } from "../../../shared/steps.ts";

export type FaceState =
	| "idle"
	| "thinking"
	| "searching"
	| "reading"
	| "calculating"
	| "writing"
	| "waiting"
	| "done"
	| "error"
	| "stopped"
	| "found";

export const FACE_STATES: ReadonlyArray<FaceState> = [
	"idle",
	"thinking",
	"searching",
	"reading",
	"calculating",
	"writing",
	"waiting",
	"done",
	"error",
	"stopped",
	"found",
];

/** The face of a step a run is on. */
export const faceOfStep = (kind: StepKind): FaceState => {
	switch (kind) {
		case "think":
		case "schedule":
		case "tool":
			return "thinking";
		case "search":
			return "searching";
		case "read":
		case "remember":
			return "reading";
		case "code":
			return "calculating";
		case "ask":
		case "notify":
			return "found";
	}
};

/** The face of an agent from its status. A notice it has not shown yet comes first. */
export const faceOfStatus = (status: AgentStatus, hasAttention: boolean): FaceState => {
	if (hasAttention) return "found";
	switch (status._tag) {
		case "Working":
			return faceOfStep(status.step.kind);
		case "Waiting":
			return "found";
		case "Scheduled":
			return "waiting";
		case "Stopped":
			return "stopped";
		case "Failed":
			return "error";
		case "Idle":
			return "done";
	}
};

export const faceOfSummary = (summary: AgentSummary | undefined): FaceState =>
	summary === undefined ? "idle" : faceOfStatus(summary.status, summary.attention !== "");

/** The muted word next to a working mascot, and what a screen reader hears. */
export const FACE_LABEL: Record<FaceState, string> = {
	idle: "Idle",
	thinking: "Thinking",
	searching: "Searching",
	reading: "Reading",
	calculating: "Running code",
	writing: "Drafting",
	waiting: "Waiting for its next run",
	done: "Done",
	error: "Ran into a problem",
	stopped: "Stopped",
	found: "Needs you",
};
