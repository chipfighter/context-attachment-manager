// Experimental cross-media view. Live image selection uses its own request index.
import type { MediaScope, Recovery } from "../../plugin/src/core/media/types.ts";
import type { Selection } from "../../plugin/src/core/selection.ts";
import { replayTurn } from "../../plugin/src/adapters/codex/replay.ts";
import { verifiedImages, type IndexedImage, type ThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";

export type CodexImageView = Readonly<Pick<IndexedImage,
  "id" | "key" | "item" | "part" | "turn" | "source" | "name" | "label" | "mime" | "replaceable"
> & {
  scope: Readonly<MediaScope>;
  version: string | null;
  recovery: Extract<Recovery, "history" | "unavailable">;
  pinned: boolean;
  excluded: boolean;
}>;

// Pass the verified scope and loadRequestIndex for the same request. The cutoff
// is the last response_item ordinal (zero based). A panel index can contain
// later names, copies and corrections even when its first images look identical.
// This is a momentary availability check, never permission to read or omit.
export function codexImageViews(scope: MediaScope, index: ThreadIndex, selection: Selection): readonly CodexImageView[] {
  if (scope.host !== "codex" || scope.thread !== index.threadId || selection.threadId !== index.threadId ||
      !index.requestTurn || index.requestAmbiguous || !index.items || index.items.length - 1 !== scope.cutoff ||
      index.turnNumbers.get(scope.turn) !== index.turns) return [];

  // A call may carry additional credentials. Retain only the image scope,
  // detached from any subsequent change to the caller's request.
  const { host, actor, project, thread, turn, window, cutoff } = scope;
  const prefix = Object.freeze({ host, actor, project, thread, turn, window, cutoff });
  const originals = replayTurn(index, scope.turn, selection) ? verifiedImages(index) : undefined;
  // Only originals have rows. Keep using index.copies, index.aliases and
  // index.notes with the original key/id instead of recreating those tables.
  return index.images.map<CodexImageView>(image => {
    const { id, key, item, part, turn, source, name, label, mime, replaceable } = image;
    return {
      scope: prefix, id, key, item, part, turn, source, name, label, mime, replaceable,
      // Scoped to this occurrence. The index hashes the Base64 text, not the
      // original file bytes. A provider file_id has no local content proof.
      version: image.base64Chars ? `base64-sha256:${image.contentId}` : null,
      recovery: originals?.available(image) ? "history" : "unavailable",
      pinned: !!selection.auto && !!selection.pinned?.[key],
      excluded: !selection.auto && !!selection.unchecked[key],
    };
  });
}
