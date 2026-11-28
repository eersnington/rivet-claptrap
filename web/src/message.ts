import { UiSchema } from "@effect/ui";
import { Schema } from "effect";
import { AgentState, AgentSummary, Effort, McpServerView, ModelId, SendMode, SendOutcome } from "../../shared/conversation-api.ts";
import { Mascot, MascotAccessory, MascotColor, MascotShape } from "../../shared/mascot.ts";
import { Attachment, LiveTool, TranscriptItem } from "../../shared/transcript.ts";
import { KeyAction } from "./keys.ts";
import { LiveCall, McpDraft, NotificationPermission, PickerPlace, SettingsTab, TextSize } from "./model.ts";
import { AppRoute } from "./route.ts";

/** A streamed delta of a model call. */
const Delta = { chatKey: Schema.String, run: Schema.Number, step: Schema.Number, offset: Schema.Number, delta: Schema.String };

/** Chat messages carry the chat's `chatKey`, so a late message from a chat the page left changes nothing. */
export const Message = UiSchema.TaggedEnum({
	// Page
	ChangedRoute: { route: AppRoute },
	Ticked: { now: Schema.Number },

	// Shell
	ClickedNewChat: {},
	/** A key of the keymap. `key` is the spec it matched, such as "B" of the choice letters. */
	PressedKey: { action: KeyAction, key: Schema.String },
	StartedKeySequence: { key: Schema.String },
	ExpiredKeySequence: { count: Schema.Number },
	ClickedShortcuts: {},
	ClickedCloseOverlay: {},
	ChangedPaletteQuery: { value: Schema.String },
	MovedPaletteSelection: { by: Schema.Number },
	ChosePaletteItem: {},
	ClickedPaletteItem: { index: Schema.Number },
	FocusedComposer: {},
	BlurredComposer: {},
	ClickedToggleSidebar: {},
	ClickedOpenDrawer: {},
	ClickedCloseDrawer: {},
	ClickedToggleTheme: {},
	ClickedOpenSettings: {},
	PickedSettingsTab: { tab: SettingsTab },
	/** Arrow keys or j and k in the settings dialog: the next or previous tab. */
	MovedSettingsTab: { by: Schema.Number },
	PickedTextSize: { size: TextSize },
	PickedEnterMode: { mode: SendMode },
	PickedDefaultModel: { model: ModelId },
	ClickedTogglePanel: {},

	// MCP servers, in the settings dialog
	ReceivedMcpServers: { servers: Schema.Array(McpServerView) },
	FailedLoadMcpServers: { error: Schema.String },
	ChangedMcpDraft: { field: Schema.Literals(["name", "url", "token"]), value: Schema.String },
	SubmittedMcpServer: {},
	/** The empty state's one-click suggestion. */
	ClickedSuggestedMcpServer: { draft: McpDraft },
	SucceededAddMcpServer: { server: McpServerView },
	RejectedMcpServer: { message: Schema.String },
	ClickedRemoveMcpServer: { name: Schema.String },
	CancelledRemoveMcpServer: {},
	ConfirmedRemoveMcpServer: { name: Schema.String },
	FailedRemoveMcpServer: { name: Schema.String, error: Schema.String },
	ToggledMcpTools: { name: Schema.String },

	// Sidebar rows
	/** A right click on a row, or its "…" button. The trigger's `id` names the row. */
	RequestedOpenRowMenu: { triggerId: Schema.NullOr(Schema.String) },
	RequestedCloseRowMenu: {},
	PickedRowAction: { value: Schema.String },
	ChangedRenameDraft: { value: Schema.String },
	CommittedRename: {},
	CancelledRename: {},
	FailedRename: { chatKey: Schema.String, previous: Schema.String },
	RequestedCloseDeleteConfirm: {},
	ConfirmedDelete: {},
	SucceededDelete: { chatKey: Schema.String },
	FailedDelete: { chatKey: Schema.String, error: Schema.String },
	/** Another page deleted a claptrap. */
	ReceivedRemoved: { key: Schema.String },
	/** The pointer rests on a row. The trigger's `id` names the row. */
	RequestedOpenPeek: { triggerId: Schema.NullOr(Schema.String) },
	RequestedClosePeek: {},

	// Mascot
	RequestedOpenPicker: { place: PickerPlace },
	RequestedClosePicker: {},
	PickedMascotShape: { shape: MascotShape },
	PickedMascotColor: { color: MascotColor },
	PickedMascotAccessory: { accessory: MascotAccessory },
	UpdatedMascotName: { value: Schema.String },
	CommittedMascotName: {},
	ClickedSurpriseMascot: {},
	RolledMascot: { mascot: Mascot },
	ClickedNextMascot: {},
	GeneratedNextKey: { key: Schema.String },

	// Composer
	ChangedDraft: { value: Schema.String },
	SubmittedDraft: {},
	/** Cmd+Enter or Ctrl+Enter: while a run is active, the message waits to start its own run. */
	SubmittedDraftToQueue: {},
	ClickedRemoveQueued: { chatKey: Schema.String, sendId: Schema.String },
	ClickedRetry: { prompt: Schema.String },
	ClickedStop: { chatKey: Schema.String, run: Schema.Number },
	FailedStop: { chatKey: Schema.String, error: Schema.String },
	ClickedAttach: {},
	/** Files from the picker or a drop. */
	AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	RejectedFiles: { reason: Schema.String },
	StartedUpload: { localId: Schema.String, scope: Schema.String, name: Schema.String, mime: Schema.String, size: Schema.Number, previewUrl: Schema.String },
	ProgressedUpload: { localId: Schema.String, progress: Schema.Number },
	SucceededUpload: { localId: Schema.String, attachment: Attachment },
	FailedUpload: { localId: Schema.String, error: Schema.String },
	ClickedRemoveAttachment: { localId: Schema.String },
	RequestedOpenAttachmentCard: { localId: Schema.String },
	RequestedCloseAttachmentCard: {},
	ClickedOpenLightbox: { src: Schema.String, name: Schema.String, mime: Schema.String },
	CompletedStampNewChat: { chatKey: Schema.String, prompt: Schema.String, at: Schema.Number, attachments: Schema.Array(Attachment) },
	SucceededSend: { chatKey: Schema.String, prompt: Schema.String, outcome: SendOutcome },
	FailedSend: { chatKey: Schema.String, prompt: Schema.String, error: Schema.String },

	// Agent
	ClickedAskChoice: { chatKey: Schema.String, callId: Schema.String, text: Schema.String },
	ClickedAnswerInComposer: {},
	SelectedModel: { chatKey: Schema.String, model: ModelId },
	SelectedEffort: { chatKey: Schema.String, effort: Effort },
	ToggledRoutine: { chatKey: Schema.String, id: Schema.String, enabled: Schema.Boolean },
	ClickedDeleteRoutine: { chatKey: Schema.String, id: Schema.String },
	FailedAgentChange: { chatKey: Schema.String, error: Schema.String },
	ReceivedAgent: { chatKey: Schema.String, agent: AgentState },
	ReceivedStatuses: { summaries: Schema.Array(AgentSummary) },
	ReceivedStatus: { summary: AgentSummary },
	ClickedEnableNotifications: {},
	CompletedNotificationPermission: { permission: NotificationPermission },

	// Answer
	ClickedCopy: { runKey: Schema.String, text: Schema.String },
	CopiedAnswer: { runKey: Schema.String },
	ExpiredCopied: { runKey: Schema.String },

	// Chat
	SucceededLoadChat: {
		chatKey: Schema.String,
		items: Schema.Array(TranscriptItem),
		maybeLive: Schema.Option(LiveCall),
		agent: AgentState,
	},
	FailedLoadChat: { chatKey: Schema.String, error: Schema.String, isMissing: Schema.Boolean },
	ConnectedChat: { chatKey: Schema.String },
	FailedChatConnection: { chatKey: Schema.String, error: Schema.String },
	AppendedItem: { chatKey: Schema.String, item: TranscriptItem },
	ReceivedToken: Delta,
	ReceivedReasoning: Delta,
	ReceivedTool: { chatKey: Schema.String, run: Schema.Number, step: Schema.Number, tool: LiveTool },
});
export type Message = typeof Message.Type;
