/**
 * Per-note FIFO mutation queue & editor flush coordinator.
 *
 * - M-01: Serializes body saves (`saveNoteContent`), frontmatter/title saves (`updateMetadata`),
 *   and remote reconciliations per `noteId` so concurrent saves always read the freshest
 *   `contentHash` and never overwrite or conflict with each other.
 * - H-05: Propagates editor flush failures to callers so note switches, vault switches,
 *   deletions, and sync mode transitions abort instead of discarding unsaved editor drafts.
 */

const noteMutationChains = new Map<string, Promise<unknown>>();
let titleFlusher: (() => Promise<void>) | null = null;

export function registerTitleFlusher(flusher: typeof titleFlusher): void {
  titleFlusher = flusher;
}

let activeEditorFlusher: (() => Promise<void>) | null = null;

export function enqueueNoteMutation<T>(
  noteId: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = noteMutationChains.get(noteId) ?? Promise.resolve();
  const next = prev.then(task, task);
  const tracked = next.catch(() => undefined).finally(() => {
    if (noteMutationChains.get(noteId) === tracked) {
      noteMutationChains.delete(noteId);
    }
  });
  noteMutationChains.set(noteId, tracked);
  return next;
}

export function clearNoteMutationQueues(): void {
  noteMutationChains.clear();
}

export function registerEditorFlusher(flusher: (() => Promise<void>) | null): void {
  activeEditorFlusher = flusher;
}

/**
 * Flushes any debounced draft in the active `NoteEditor`.
 * Throws if persistence fails so the caller can abort destructive navigation/transitions (H-05).
 */
export async function flushPendingEditorSave(): Promise<void> {
  await activeEditorFlusher?.();
  await titleFlusher?.();
}
