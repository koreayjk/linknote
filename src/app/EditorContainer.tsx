import { Copy } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { InlineNoteTitle } from '../components/Editor/InlineNoteTitle';
import { NoteEditor } from '../components/Editor/NoteEditor';
import { NoteProperties } from '../components/Editor/NoteProperties';
import { replaceLeadingTitleHeading } from '../features/database/leadingTitleHeading';
import { useTrashAndHistoryStore } from '../features/history/trashAndHistoryStore';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { useTemplateStore } from '../features/templates/templateStore';
import { registerEditorFlusher, useNoteStore } from '../stores/noteStore';
import type { Navigation } from './useNavigation';

export function EditorContainer({ navigation }: { navigation: Navigation }) {
  const { vaultId, notes, activeNoteId, metadataRecords, isNoteReadOnly } = useNoteStore(
    useShallow(s => ({ vaultId: s.vaultId, notes: s.notes, activeNoteId: s.activeNoteId,
      metadataRecords: s.metadataRecords, isNoteReadOnly: s.isNoteReadOnly })),
  );
  useFolderSyncStore(useShallow(s => [s.folders, s.excludedNoteIds, s.vaultAutoSync, s.personalSpaceId]));
  const templates = useTemplateStore(useShallow(s => s.getAllTemplates()));
  const note = notes.find(item => item.id === activeNoteId);
  if (!note) return null;
  const readOnly = isNoteReadOnly(note.id);
  const meta = metadataRecords.find(item => item.noteId === note.id);

  return (
    <div className="linknote-editor-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto flex w-full max-w-[740px] flex-col px-4 py-5 sm:px-7 sm:py-7 lg:px-10 lg:py-9">
        {readOnly && (
          <div className="mb-2 flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            읽기 전용
            <button type="button" className="inline-flex min-h-11 items-center gap-1 text-[var(--accent)]"
              onClick={() => void useNoteStore.getState().duplicateNoteAsLocalCopy(note.id)}>
              <Copy className="size-4" aria-hidden="true" /> 로컬 사본 만들기
            </button>
          </div>
        )}
        <InlineNoteTitle key={`title:${note.id}`} noteId={note.id} title={note.title} readOnly={readOnly} />
        {meta && <NoteProperties key={`properties:${note.id}`} meta={meta} readOnly={readOnly} mobile={navigation.layout === 'mobile'}
          onChange={patch => useNoteStore.getState().updateMetadata(note.id, patch, true)} />}
        <NoteEditor
          readOnly={readOnly}
          note={note}
          allNotes={notes}
          templates={templates}
          onSaveMarkdown={async (markdown, id, originalTitle) => {
            const current = useNoteStore.getState().notes.find(item => item.id === id);
            if (current && current.title !== originalTitle) {
              markdown = replaceLeadingTitleHeading(markdown, originalTitle, current.title);
            }
            if (vaultId && current) {
              useTrashAndHistoryStore.getState().recordVersion(vaultId, { ...current, content: markdown }, 'auto');
            }
            await useNoteStore.getState().saveNoteContent(id, markdown);
          }}
          onRegisterFlush={registerEditorFlusher}
          onClickWikiLink={target => {
            void (async () => {
              if (await navigation.flushBeforeTransition()) await useNoteStore.getState().openOrCreateWikiLink(target);
            })();
          }}
        />
      </div>
    </div>
  );
}
