/**
 * A mount on the composer field that reports images pasted into it, so a
 * screenshot on the clipboard attaches like a picked file. Pasted text stays
 * the field's own; only a paste that carries image files is taken over.
 */
import { Mount } from "@effect/ui";
import { Effect, Queue, Stream } from "effect";

export const PasteImages = Mount.makeStream("PasteImages", { args: {} }, (node: HTMLElement) =>
	Stream.callback<ReadonlyArray<File>>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const onPaste = (event: ClipboardEvent) => {
					const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("image/"));
					if (files.length === 0) return;
					event.preventDefault();
					Queue.offerUnsafe(queue, files);
				};
				node.addEventListener("paste", onPaste);
				return onPaste;
			}),
			(onPaste) => Effect.sync(() => node.removeEventListener("paste", onPaste)),
		),
	),
);
