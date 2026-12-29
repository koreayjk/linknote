import { useShallow } from 'zustand/react/shallow';
import { AccountModal } from '../components/Modals/AccountModal';
import { ExportModal } from '../components/Modals/ExportModal';
import { FolderSyncModal } from '../components/Modals/FolderSyncModal';
import { GoogleDriveBackupModal } from '../components/Modals/GoogleDriveBackupModal';
import { QuickCaptureModal } from '../components/Modals/QuickCaptureModal';
import { QuickOpenModal } from '../components/Modals/QuickOpenModal';
import { SettingsModal } from '../components/Modals/SettingsModal';
import { SharePublishModal } from '../components/Modals/SharePublishModal';
import { TemplateGalleryModal } from '../components/Modals/TemplateGalleryModal';
import { TrashModal } from '../components/Modals/TrashModal';
import { VersionHistoryModal } from '../components/Modals/VersionHistoryModal';
import { WebClipperModal } from '../components/Modals/WebClipperModal';
import { restoreTrashedNote } from '../features/history/restoreTrashedNote';
import { restoreVaultBackup } from '../features/backup/googleDriveBackup';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { flushPendingEditorSave, useNoteStore } from '../stores/noteStore';
import type { Navigation } from './useNavigation';
export function ModalHost({ navigation }: { navigation: Navigation }) {
  const {
    theme,
    toggleTheme,
    handleSelectNote,
    flushBeforeTransition,
    templateGalleryOpen,
    setTemplateGalleryOpen,
    templateDraft,
    setTemplateDraft,
    setViewMode,
    webClipperOpen,
    setWebClipperOpen,
    quickCaptureOpen,
    setQuickCaptureOpen,
    shareOpen,
    setShareOpen,
    accountOpen,
    setAccountOpen,
    trashOpen,
    setTrashOpen,
    historyOpen,
    setHistoryOpen,
    exportOpen,
    setExportOpen,
    backupOpen,
    setBackupOpen,
    settingsOpen,
    setSettingsOpen,
  } = navigation;
  const {
    vaultId,
    vaultPath,
    notes,
    activeNoteId,
    quickOpenVisible,
    chooseVaultFolder,
    createNote,
    saveNoteContent,
    applyTemplateToNewNote,
    setQuickOpenVisible,
  } = useNoteStore(
    useShallow((s) => ({
      vaultId: s.vaultId,
      vaultPath: s.vaultPath,
      notes: s.notes,
      activeNoteId: s.activeNoteId,
      quickOpenVisible: s.quickOpenVisible,
      chooseVaultFolder: s.chooseVaultFolder,
      createNote: s.createNote,
      saveNoteContent: s.saveNoteContent,
      applyTemplateToNewNote: s.applyTemplateToNewNote,
      setQuickOpenVisible: s.setQuickOpenVisible,
    })),
  );
  const { userName, activeSyncFolderModal, openSyncModal } = useFolderSyncStore(
    useShallow((s) => ({
      userName: s.userName,
      activeSyncFolderModal: s.activeSyncFolderModal,
      openSyncModal: s.openSyncModal,
    })),
  );
  const activeNote = notes.find((n) => n.id === activeNoteId) ?? null;
  return (
    <>
      {' '}
      <QuickOpenModal
        open={quickOpenVisible}
        notes={notes}
        onClose={() => setQuickOpenVisible(false)}
        onSelectNote={(id) => {
          void handleSelectNote(id, true);
        }}
        onCreateNote={(title) => {
          void (async () => {
            if (!(await flushBeforeTransition())) return;
            await createNote(title);
            setViewMode('editor');
          })();
        }}
      />
      <FolderSyncModal
        folderPath={activeSyncFolderModal}
        notes={notes}
        activeNote={activeNote}
        onOpenAccount={() => setAccountOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenWebShare={activeNote ? () => setShareOpen(true) : undefined}
        onClose={() => openSyncModal(null)}
      />
      <SettingsModal
        open={settingsOpen}
        theme={theme}
        vaultPath={vaultPath}
        onToggleTheme={toggleTheme}
        onChooseVault={() => void chooseVaultFolder()}
        onOpenAccount={() => setAccountOpen(true)}
        onClose={() => setSettingsOpen(false)}
      />
      <TemplateGalleryModal
        open={templateGalleryOpen}
        authorName={userName}
        initialDraft={templateDraft}
        onUseTemplate={(tplId) => {
          void (async () => {
            if (!(await flushBeforeTransition())) return;
            setViewMode('editor');
            await applyTemplateToNewNote(tplId);
          })();
        }}
        onClose={() => {
          setTemplateGalleryOpen(false);
          setTemplateDraft(null);
        }}
      />
      <WebClipperModal
        open={webClipperOpen}
        onClose={() => setWebClipperOpen(false)}
        onSaveClip={async (title, markdown) => {
          await flushPendingEditorSave();
          setViewMode('editor');
          await createNote(title, markdown, 'Inbox');
        }}
      />
      <QuickCaptureModal
        open={quickCaptureOpen}
        onClose={() => setQuickCaptureOpen(false)}
        onCapture={async (title, body, tags) => {
          await flushPendingEditorSave();
          const tagsYaml =
            tags.length > 0 ? `tags: [${tags.map((t) => `"${t}"`).join(', ')}]\n` : '';
          const md = `---\nstatus: "대기"\n${tagsYaml}---\n# ${title}\n\n${body}\n`;
          setViewMode('editor');
          await createNote(title, md, 'Inbox');
        }}
      />
      <SharePublishModal open={shareOpen} note={activeNote} onClose={() => setShareOpen(false)} />
      <AccountModal open={accountOpen} onClose={() => setAccountOpen(false)} />
      <ExportModal open={exportOpen} note={activeNote} onClose={() => setExportOpen(false)} />
      <TrashModal
        open={trashOpen}
        vaultId={vaultId ?? ''}
        onClose={() => setTrashOpen(false)}
        onRestore={async (item) => {
          await restoreTrashedNote(item, vaultId);
          setViewMode('editor');
        }}
      />
      <VersionHistoryModal
        open={historyOpen}
        vaultId={vaultId ?? ''}
        note={activeNote}
        onClose={() => setHistoryOpen(false)}
        onRestoreVersion={async (snap) => {
          if (!activeNote) return;
          await flushPendingEditorSave();
          await saveNoteContent(activeNote.id, snap.content, snap.title);
        }}
      />
      <GoogleDriveBackupModal
        open={backupOpen}
        vaultId={vaultId}
        vaultPath={vaultPath}
        notes={notes}
        onClose={() => setBackupOpen(false)}
        onRestoreBundle={async (bundle) => {
          await flushPendingEditorSave();
          return restoreVaultBackup(bundle, useNoteStore.getState(), createNote, vaultId);
        }}
      />
    </>
  );
}
