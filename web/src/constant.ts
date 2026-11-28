import { DEFAULT_MODEL } from "../../shared/conversation-api.ts";
import type { Settings } from "./model.ts";

/** The localStorage key of the chats this browser started. */
export const RECENT_STORAGE_KEY = "claptrap-agents";

/** The localStorage key of the color theme. `index.html` reads it before the app starts. */
export const THEME_STORAGE_KEY = "research-theme";

/** How many recent chats the sidebar keeps, newest first. */
export const MAX_RECENT = 40;

/** The wait before a lost connection to a turn opens again. */
export const RECONNECT_DELAY = "2 seconds";

/** How often the clock ticks while a turn runs, so its timer moves. */
export const TICK_INTERVAL = "250 millis";

/** How long the copy button says it copied. */
export const COPIED_FOR = "1600 millis";

/** The localStorage key of the reader's settings: text size, what Enter does, and the model of new claptraps. */
export const SETTINGS_STORAGE_KEY = "claptraps-settings";

/** The settings before the reader changes any: default text, Enter steers a running claptrap, new ones start on the default model. */
export const DEFAULT_SETTINGS: Settings = { textSize: "default", enterMode: "steer", defaultModel: DEFAULT_MODEL };
