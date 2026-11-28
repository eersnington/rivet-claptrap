/**
 * Uploads: the images you attach to messages. Each one is a row of the
 * `uploads` table in the SQLite of the `Chat` actor of its chat, so it
 * outlives a restart, reads the same from every node, and goes when the chat
 * is deleted. An upload's id is `<chat key>/<uuid>`, so the id alone names
 * the actor that holds it.
 *
 * The transcript and the saved model messages keep only an upload's id. The
 * `Chat` actor reads the bytes just before each model call, so no entity
 * message, workflow journal or transcript row ever carries them.
 *
 * `POST /uploads` takes the raw bytes, the image type as `Content-Type`, the
 * URI-encoded file name as `X-File-Name` and the chat's key as `X-Chat-Key`,
 * and answers the `Attachment`. `GET /uploads/:id` serves the bytes. Errors
 * answer `{ "error": string }`.
 */
import { randomUUID } from "node:crypto";
import { ByteSize, Effect, Layer } from "effect";
import type { Prompt } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { SqlClient } from "effect/sql";
import { Chat } from "../shared/conversation-api.ts";
import type { Attachment } from "../shared/transcript.ts";
import { noStoreJson } from "./browser-token.ts";

/** The largest upload, in bytes. The model takes 10 MB after base64, which is 7.5 MB of file. */
export const MAX_UPLOAD_BYTES = 7_500_000;

/**
 * The largest actor message, in bytes. An upload crosses the actor boundary
 * as base64, a third larger than the file. RivetKit's hard limit is 16 MiB.
 */
export const MAX_ACTOR_MESSAGE_BYTES = 12 * 1024 * 1024;

/** The longest file name an upload keeps. */
const MAX_NAME_LENGTH = 255;

export const UPLOAD_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS uploads (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		mime TEXT NOT NULL,
		size INTEGER NOT NULL,
		bytes BLOB NOT NULL,
		created_at INTEGER NOT NULL
	)`,
];

/** The image types the model reads, each with the first bytes of a valid file. */
const IMAGE_SIGNATURES: Record<string, (bytes: Uint8Array) => boolean> = {
	"image/png": (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	"image/jpeg": (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
	"image/gif": (bytes) => startsWith(bytes, [0x47, 0x49, 0x46, 0x38]),
	"image/webp": (bytes) => startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]),
};

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>) =>
	bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);

/** A chat key an upload can name. The browser makes chat keys with `crypto.randomUUID`. */
const CHAT_KEY = /^[A-Za-z0-9_-]{1,128}$/;

const UPLOAD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The key of the chat that holds upload `id`, or `undefined` when `id` is not an upload id. */
export const chatKeyOfUpload = (id: string) => {
	const [chatKey, uuid, ...rest] = id.split("/");
	if (chatKey === undefined || uuid === undefined || rest.length > 0) return undefined;
	return CHAT_KEY.test(chatKey) && UPLOAD_UUID.test(uuid) ? chatKey : undefined;
};

const isImageMime = (mime: string) => mime in IMAGE_SIGNATURES;

/** Whether `bytes` start like a file of `mime`, so a mislabeled file never reaches the model. */
const looksLike = (mime: string, bytes: Uint8Array) => IMAGE_SIGNATURES[mime]?.(bytes) ?? false;

/** The file name to keep, or `undefined` when it is empty or too long. */
const uploadNameOf = (name: string) => {
	const trimmed = name.trim();
	return trimmed === "" || trimmed.length > MAX_NAME_LENGTH ? undefined : trimmed;
};

export interface StoredUpload {
	readonly mime: string;
	readonly bytes: Uint8Array;
}

/** The `uploads` table of one `Chat` actor. */
export const makeUploadStore = (sql: SqlClient.SqlClient) => ({
	/** Saves an upload. Its id is the key, so saving it again keeps the first save. */
	save: (upload: { id: string; name: string; mime: string; bytes: Uint8Array }, createdAt: number) =>
		sql`
			INSERT INTO uploads (id, name, mime, size, bytes, created_at)
			VALUES (${upload.id}, ${upload.name}, ${upload.mime}, ${upload.bytes.length}, ${upload.bytes}, ${createdAt})
			ON CONFLICT (id) DO NOTHING`.pipe(Effect.asVoid),

	read: (id: string) =>
		sql<{ mime: string; bytes: Uint8Array }>`SELECT mime, bytes FROM uploads WHERE id = ${id}`.pipe(
			Effect.map(([row]): StoredUpload | null => (row === undefined ? null : { mime: row.mime, bytes: new Uint8Array(row.bytes) })),
		),

	delete: (ids: ReadonlyArray<string>) =>
		ids.length === 0 ? Effect.void : sql`DELETE FROM uploads WHERE id IN ${sql.in(ids)}`.pipe(Effect.asVoid),
});

/**
 * Deletes uploads from the chats that hold them. A chat that cannot be
 * reached is logged and its uploads stay, so this never fails and is safe
 * to repeat.
 */
export const deleteUploads = (ids: Iterable<string>) =>
	Effect.gen(function* () {
		const chats = yield* Chat.client;
		const byChat = new Map<string, Array<string>>();
		for (const id of new Set(ids)) {
			const chatKey = chatKeyOfUpload(id);
			if (chatKey === undefined) continue;
			byChat.set(chatKey, [...(byChat.get(chatKey) ?? []), id]);
		}
		yield* Effect.forEach(
			byChat,
			([chatKey, chatIds]) =>
				chats
					.getOrCreate(chatKey)
					.DeleteUploads({ ids: chatIds })
					.pipe(
						Effect.catch((error) =>
							Effect.logWarning("could not delete uploads; they stay as orphans").pipe(
								Effect.annotateLogs({ chat: chatKey, uploads: chatIds.length, error: String(error) }),
							),
						),
					),
			{ concurrency: 4, discard: true },
		);
	});

/**
 * Saved model messages name an upload with this prefix in a file part's
 * `data`. `inlineUploads` swaps it for the bytes before the model call.
 */
const UPLOAD_DATA_PREFIX = "upload:";

/** The model message part of an attachment, as saved: its id, never its bytes. */
export const attachmentPart = (attachment: Attachment): Prompt.FilePartEncoded => ({
	type: "file",
	mediaType: attachment.mime,
	fileName: attachment.name,
	data: `${UPLOAD_DATA_PREFIX}${attachment.id}`,
});

const unavailable = (name: string): Prompt.TextPartEncoded => ({ type: "text", text: `[image ${name} is no longer available]` });

type ReadUpload = (id: string) => Effect.Effect<StoredUpload | null>;

/** Reads the upload a saved file part names, as base64 data, or a note when it is gone. */
const inlinePart = (part: Prompt.FilePartEncoded, read: ReadUpload) =>
	Effect.gen(function* () {
		const data = part.data;
		if (typeof data !== "string" || !data.startsWith(UPLOAD_DATA_PREFIX)) return part;
		const upload = yield* read(data.slice(UPLOAD_DATA_PREFIX.length));
		if (upload === null) return unavailable(part.fileName ?? "image");
		return { ...part, mediaType: upload.mime, data: Buffer.from(upload.bytes).toString("base64") } satisfies Prompt.FilePartEncoded;
	});

/**
 * The messages of a model call with every upload a user message names read
 * in as base64. A missing upload becomes a short note, so the run goes on.
 */
export const inlineUploads = (messages: ReadonlyArray<Prompt.MessageEncoded>, read: ReadUpload) =>
	Effect.forEach(messages, (message) => {
		if (message.role !== "user" || typeof message.content === "string") return Effect.succeed(message);
		return Effect.map(
			Effect.forEach(message.content, (part) => (part.type === "file" ? inlinePart(part, read) : Effect.succeed(part)), {
				concurrency: 4,
			}),
			(content): Prompt.MessageEncoded => ({ ...message, content }),
		);
	});

const uploadError = (status: number, error: string) => noStoreJson({ error }, status);

const TOO_LARGE = "An image has at most 7.5 MB.";

/** `POST /uploads`: saves one image in its chat and answers its `Attachment`. */
const postUpload = Effect.gen(function* () {
	const request = yield* HttpServerRequest.HttpServerRequest;
	const mime = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
	if (!isImageMime(mime)) return uploadError(415, "Send a PNG, JPEG, GIF or WebP image.");

	const chatKey = request.headers["x-chat-key"] ?? "";
	if (!CHAT_KEY.test(chatKey)) return uploadError(400, "Set X-Chat-Key to the key of the chat the image is for.");

	const declared = Number(request.headers["content-length"] ?? "0");
	if (declared > MAX_UPLOAD_BYTES) return uploadError(413, TOO_LARGE);

	let name: string | undefined;
	try {
		name = uploadNameOf(decodeURIComponent(request.headers["x-file-name"] ?? ""));
	} catch {
		name = undefined;
	}
	if (name === undefined) return uploadError(400, `Set X-File-Name to the URI-encoded file name, 1 to ${MAX_NAME_LENGTH} characters.`);

	// The cap also holds for a body sent without a length.
	const body = yield* request.arrayBuffer.pipe(
		Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(MAX_UPLOAD_BYTES)),
		Effect.map((buffer) => new Uint8Array(buffer)),
		Effect.result,
	);
	if (body._tag === "Failure") {
		const tooLarge = body.failure.reason._tag === "RequestParseError" && body.failure.reason.reason === "BodyTooLarge";
		return tooLarge ? uploadError(413, TOO_LARGE) : uploadError(400, "The upload could not be read.");
	}
	if (body.success.length === 0) return uploadError(400, "The upload is empty.");
	if (!looksLike(mime, body.success)) return uploadError(415, `The file is not a valid ${mime} image.`);

	const attachment: Attachment = { id: `${chatKey}/${randomUUID()}`, name, mime, size: body.success.length };
	const chats = yield* Chat.client;
	const saved = yield* chats
		.getOrCreate(chatKey)
		.SaveUpload({ id: attachment.id, name, mime, bytes: body.success })
		.pipe(Effect.result);
	if (saved._tag === "Failure") {
		yield* Effect.logError("upload save failed").pipe(Effect.annotateLogs({ chat: chatKey, error: String(saved.failure) }));
		return uploadError(500, "The upload could not be saved.");
	}
	return noStoreJson(attachment);
});

/** `GET /uploads/:chat/:uuid`: an upload's bytes. Its id never changes what it serves, so browsers keep it. */
const getUpload = Effect.gen(function* () {
	const params = yield* HttpRouter.params;
	const id = `${params.chat ?? ""}/${params.uuid ?? ""}`;
	const chatKey = chatKeyOfUpload(id);
	if (chatKey === undefined) return uploadError(404, "No such upload.");

	const chats = yield* Chat.client;
	const upload = yield* chats.getOrCreate(chatKey).ReadUpload({ id }).pipe(Effect.result);
	if (upload._tag === "Failure") {
		yield* Effect.logError("upload read failed").pipe(Effect.annotateLogs({ chat: chatKey, error: String(upload.failure) }));
		return uploadError(500, "The upload could not be read.");
	}
	if (upload.success === null) return uploadError(404, "No such upload.");
	return HttpServerResponse.uint8Array(upload.success.bytes, {
		contentType: upload.success.mime,
		headers: { "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
	});
});

/** Route layer for `POST /uploads` and `GET /uploads/:chat/:uuid`. Needs a `@rivetkit/effect` `Client`. */
export const uploadRoutes = Layer.mergeAll(
	HttpRouter.add("POST", "/uploads", postUpload),
	HttpRouter.add("GET", "/uploads/:chat/:uuid", getUpload),
);
