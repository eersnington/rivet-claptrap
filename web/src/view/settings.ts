/**
 * The settings dialog, from the sliders in the sidebar's foot or the "," key.
 * A nav of tabs on the left, the open tab on the right. General holds this
 * browser's settings; MCP servers lists the servers whose tools reach every
 * claptrap, from the `McpServers` actor.
 */
import { Option } from "effect";
import type { McpServerView } from "../../../shared/conversation-api.ts";
import { titleWithKey } from "../keys.ts";
import { Message } from "../message.ts";
import { isMcpServerName, type McpDraft, type Model, pickableModels, SETTINGS_TABS, type SettingsTab, type TextSize } from "../model.ts";
import { Icon, IconView, type IconPaths } from "./icon.ts";
import type { H, Node } from "./shared.ts";

const TEXT_SIZES: ReadonlyArray<{ readonly value: TextSize; readonly label: string }> = [
	{ value: "small", label: "Small" },
	{ value: "default", label: "Default" },
	{ value: "large", label: "Large" },
];

const TABS: Record<SettingsTab, { readonly label: string; readonly icon: IconPaths }> = {
	general: { label: "General", icon: Icon.sliders },
	mcp: { label: "MCP servers", icon: Icon.plug },
};

/** The empty state's one-click server: public, with no token. */
const SUGGESTED_SERVER: McpDraft = { name: "deepwiki", url: "https://mcp.deepwiki.com/mcp", token: "" };

/** A row of choices where one is on, like a segmented control. */
const Segmented = <A extends string>(
	h: H,
	label: string,
	options: ReadonlyArray<{ readonly value: A; readonly label: string }>,
	current: A,
	pick: (value: A) => Message,
): Node =>
	h.div.attrs({ role: "radiogroup", "aria-label": label }).class("segmented").children(
		...options.map(({ value, label: text }) =>
			h.button
				.key(value)
				.attrs({ type: "button", role: "radio", "aria-checked": String(value === current) })
				.on("click", pick(value))
				.class("segment")
				.children(text),
		),
	);

/** One row of a card: label and note on the left, the control on the right. */
const Row = (h: H, label: string, note: string, control: Node): Node =>
	h.div.class("settings-row").children(
		h.div.class("settings-row-text").children(
			h.p.class("settings-row-label").children(label),
			note !== "" && h.p.class("settings-row-note").children(note),
		),
		control,
	);

const Group = (h: H, title: string | null, children: ReadonlyArray<Node>): Node =>
	h.section.class("settings-group").children(
		title !== null && h.h3.class("settings-group-title").children(title),
		h.div.class("settings-card").children(...children),
	);

// GENERAL

const GeneralTab = (h: H, model: Model): ReadonlyArray<Node> => [
	Group(h, null, [
		Row(h, "Text size", "Chats and the composer", Segmented(h, "Text size", TEXT_SIZES, model.settings.textSize, (size) => Message.PickedTextSize({ size }))),
		Row(
			h,
			"Enter while it works",
			model.settings.enterMode === "steer" ? "⌘ Enter queues after the run" : "⌘ Enter sends now",
			Segmented(
				h,
				"Enter while it works",
				[
					{ value: "steer", label: "Send now" },
					{ value: "queue", label: "Queue" },
				],
				model.settings.enterMode,
				(mode) => Message.PickedEnterMode({ mode }),
			),
		),
		Row(
			h,
			"New claptraps use",
			"The model a new claptrap starts on",
			Segmented(
				h,
				"New claptraps use",
				pickableModels(model.settings.defaultModel).map(({ id, label }) => ({ value: id, label: label.replace("Claude ", "") })),
				model.settings.defaultModel,
				(chosen) => Message.PickedDefaultModel({ model: chosen }),
			),
		),
	]),
	h.p.class("settings-foot-note").children("These settings live in this browser."),
];

// MCP SERVERS

const toolCount = (count: number) => (count === 1 ? "1 tool" : `${count} tools`);

const ServerStatus = (h: H, model: Model, server: McpServerView): Node => {
	if (server.status._tag === "Failed") {
		return h.p.class("mcp-status is-failed").children(h.span.attr("aria-hidden", "true").class("mcp-dot"), h.span.class("mcp-failure").children(server.status.message));
	}
	const tools = server.status.tools;
	const isOpen = model.mcp.expanded.includes(server.name);
	return h.div.class("mcp-status-wrap").children(
		h.button
			.attrs({ type: "button", "aria-expanded": String(isOpen) })
			.disabled(tools.length === 0)
			.on("click", Message.ToggledMcpTools({ name: server.name }))
			.class("mcp-status is-connected")
			.children(
				h.span.attr("aria-hidden", "true").class("mcp-dot"),
				h.span.children(toolCount(tools.length)),
				tools.length > 0 && IconView(h, Icon.chevronDown, "icon-xs mcp-chevron"),
			),
		isOpen &&
			h.ul.attr("aria-label", `Tools of ${server.name}`).class("mcp-tools").children(...tools.map((tool) => h.li.key(tool).class("mcp-tool").children(tool))),
	);
};

const RemoveControl = (h: H, model: Model, server: McpServerView): Node => {
	if (model.mcp.removing.includes(server.name)) return h.span.class("mcp-pending").children("Removing…");
	if (Option.contains(model.mcp.maybeConfirmRemove, server.name)) {
		return h.div.class("mcp-confirm").children(
			h.span.class("mcp-confirm-text").children("Remove?"),
			h.button.attr("type", "button").on("click", Message.CancelledRemoveMcpServer()).class("mcp-text-button").children("Cancel"),
			h.button.attr("type", "button").on("click", Message.ConfirmedRemoveMcpServer({ name: server.name })).class("mcp-text-button is-danger").children("Remove"),
		);
	}
	return h.button
		.attrs({ type: "button", "aria-label": `Remove ${server.name}`, title: "Remove" })
		.on("click", Message.ClickedRemoveMcpServer({ name: server.name }))
		.class("icon-button small mcp-remove")
		.children(IconView(h, Icon.trash, "icon-sm"));
};

const ServerRow = (h: H, model: Model, server: McpServerView): Node =>
	h.div.key(server.name).class("settings-row mcp-server").children(
		h.div.class("settings-row-text").children(
			h.p.class("mcp-name").children(server.name, server.hasToken && h.span.class("mcp-badge").children("token saved")),
			h.p.attr("title", server.url).class("mcp-url").children(server.url),
			ServerStatus(h, model, server),
		),
		RemoveControl(h, model, server),
	);

const EmptyServers = (h: H, model: Model): Node => {
	const isAdding = Option.contains(model.mcp.maybeAdding, SUGGESTED_SERVER.name);
	return h.div.class("mcp-empty").children(
		h.p.class("settings-row-note").children("No servers yet. Tools from the servers you add here reach every claptrap."),
		h.div.class("mcp-suggestion").children(
			h.div.class("settings-row-text").children(h.p.class("mcp-name").children("DeepWiki"), h.p.class("mcp-url").children(SUGGESTED_SERVER.url)),
			h.button
				.attr("type", "button")
				.disabled(Option.isSome(model.mcp.maybeAdding))
				.on("click", Message.ClickedSuggestedMcpServer({ draft: SUGGESTED_SERVER }))
				.class("pill-button small")
				.children(isAdding ? "Connecting…" : "Add DeepWiki"),
		),
	);
};

const ServerList = (h: H, model: Model): Node =>
	Option.match(model.mcp.maybeServers, {
		onNone: () =>
			Option.match(model.mcp.maybeLoadError, {
				onNone: () => h.p.class("mcp-loading").children("Loading servers…"),
				onSome: (error) => h.p.class("mcp-loading is-failed").children(`Could not read the servers: ${error}`),
			}),
		onSome: (servers) => (servers.length === 0 ? EmptyServers(h, model) : h.div.class("mcp-list").children(...servers.map((server) => ServerRow(h, model, server)))),
	});

const Field = (h: H, field: "name" | "url" | "token", label: string, input: { readonly type: string; readonly placeholder: string }, value: string): Node =>
	h.label.class("mcp-field").children(
		h.span.class("mcp-field-label").children(label),
		h.input
			.attrs({ ...input, name: field, autocomplete: field === "token" ? "new-password" : "off", spellcheck: "false" })
			.value(value)
			.on("input", ({ value: next }) => Message.ChangedMcpDraft({ field, value: next }))
			.class("mcp-input"),
	);

const AddForm = (h: H, model: Model): Node => {
	const { draft } = model.mcp;
	const isAdding = Option.isSome(model.mcp.maybeAdding);
	const isNameBad = draft.name !== "" && !isMcpServerName(draft.name.trim());
	const canSubmit = !isAdding && isMcpServerName(draft.name.trim()) && draft.url.trim() !== "";
	return h.form
		// The server checks the URL when it connects, and says why one fails under the form.
		.attrs({ "aria-label": "Add an MCP server", novalidate: "" })
		.on("submit", Message.SubmittedMcpServer())
		.class("mcp-form")
		.children(
			h.div.class("mcp-form-row").children(
				Field(h, "name", "Name", { type: "text", placeholder: "deepwiki" }, draft.name),
				Field(h, "url", "URL", { type: "url", placeholder: "https://mcp.example.com/mcp" }, draft.url),
			),
			h.p
				.class(isNameBad ? "settings-row-note is-bad" : "settings-row-note")
				.children("The name uses lowercase letters, digits and dashes, and prefixes the server's tools."),
			h.div.class("mcp-form-row is-token").children(
				Field(h, "token", "Token", { type: "password", placeholder: "Optional bearer token" }, draft.token),
				h.button
					.attrs({ type: "submit" })
					.disabled(!canSubmit)
					.class("pill-button small is-primary mcp-submit")
					.children(isAdding ? "Connecting…" : "Add server"),
			),
			h.p.class("settings-row-note").children("The token stays on the server and is never shown again."),
			Option.match(model.mcp.maybeAddError, {
				onNone: () => null,
				onSome: (error) => h.p.attr("role", "alert").class("mcp-form-error").children(error),
			}),
		);
};

const McpTab = (h: H, model: Model): ReadonlyArray<Node> => [
	h.p.class("settings-intro").children("Remote MCP servers. Their tools reach every claptrap's next model call."),
	Group(h, "Servers", [ServerList(h, model)]),
	Group(h, "Add a server", [AddForm(h, model)]),
];

// DIALOG

export const SettingsButton = (h: H): Node =>
	h.button
		.attrs({ type: "button", "aria-label": "Settings", title: titleWithKey("Settings", "settings") })
		.on("click", Message.ClickedOpenSettings())
		.class("icon-button round")
		.children(IconView(h, Icon.sliders, "icon"));

export const SettingsDialog = (h: H, model: Model): Node => {
	const tab = model.settingsTab;
	return h.div.class("overlay").children(
		h.div.attr("aria-hidden", "true").on("click", Message.ClickedCloseOverlay()).class("overlay-scrim"),
		h.div.attrs({ role: "dialog", "aria-modal": "true", "aria-label": "Settings" }).class("settings-dialog").children(
			h.nav.class("settings-nav").children(
				h.p.class("settings-nav-title").children("Settings"),
				h.div.attrs({ role: "tablist", "aria-orientation": "vertical", "aria-label": "Settings" }).class("settings-tabs").children(
					...SETTINGS_TABS.map((id) =>
						h.button
							.key(id)
							.attrs({ type: "button", role: "tab", id: `settings-tab-${id}`, "aria-selected": String(id === tab), "aria-controls": "settings-panel" })
							.on("click", Message.PickedSettingsTab({ tab: id }))
							.class("settings-tab")
							.children(h.span.class("settings-tab-icon").children(IconView(h, TABS[id].icon, "icon-sm")), h.span.children(TABS[id].label)),
					),
				),
			),
			h.section.attrs({ role: "tabpanel", id: "settings-panel", "aria-labelledby": `settings-tab-${tab}` }).class("settings-pane").children(
				h.header.class("settings-pane-head").children(
					h.h2.class("settings-pane-title").children(TABS[tab].label),
					h.button
						.attrs({ type: "button", "aria-label": "Close settings", title: "Close (Esc)" })
						.on("click", Message.ClickedCloseOverlay())
						.class("icon-button small")
						.children(IconView(h, Icon.cross, "icon")),
				),
				h.div.key(tab).class("settings-pane-body").children(...(tab === "general" ? GeneralTab(h, model) : McpTab(h, model))),
			),
		),
	);
};
