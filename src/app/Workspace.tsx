import { FolderOpen } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CalendarView } from '../components/Database/CalendarView';
import { KanbanView } from '../components/Database/KanbanView';
import { TableView } from '../components/Database/TableView';
import { GraphView } from '../components/Graph/GraphView';
import { HomeView } from '../components/Home/HomeView';
import { BacklinksPanel } from '../components/Sidebar/BacklinksPanel';
import { applyFrontmatterProps, type NoteStatus } from '../features/database/frontmatterProps';
import { expandFolderPaths } from '../stores/vaultSyncHelpers';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { useTemplateStore } from '../features/templates/templateStore';
import { useNoteStore } from '../stores/noteStore';
import { EditorContainer } from './EditorContainer';
import type { Navigation } from './useNavigation';
import { WorkspaceHeader } from './WorkspaceHeader';
export function Workspace({ navigation }: { navigation: Navigation }) {
  const {
    handleSelectNote,
    flushBeforeTransition,
    rightPanelOpen,
    setTemplateGalleryOpen,
    setTemplateDraft,
    viewMode,
    setViewMode,
    setWebClipperOpen,
    setQuickCaptureOpen,
  } = navigation;
  const {
    vaultId,
    vaultReady,
    notes,
    metadataRecords,
    folders,
    selectedFolder,
    activeNoteId,
    backlinks,
    chooseVaultFolder,
    setSelectedFolder,
    createNote,
    updateMetadata,
    openOrCreateWikiLink,
    linkMentionInNote,
    applyTemplateToNewNote,
    setQuickOpenVisible,
  } = useNoteStore(
    useShallow((s) => ({
      vaultId: s.vaultId,
      vaultReady: s.vaultReady,
      notes: s.notes,
      metadataRecords: s.metadataRecords,
      folders: s.folders,
      selectedFolder: s.selectedFolder,
      activeNoteId: s.activeNoteId,
      backlinks: s.backlinks,
      chooseVaultFolder: s.chooseVaultFolder,
      setSelectedFolder: s.setSelectedFolder,
      createNote: s.createNote,
      updateMetadata: s.updateMetadata,
      openOrCreateWikiLink: s.openOrCreateWikiLink,
      linkMentionInNote: s.linkMentionInNote,
      applyTemplateToNewNote: s.applyTemplateToNewNote,
      setQuickOpenVisible: s.setQuickOpenVisible,
    })),
  );
  useFolderSyncStore(useShallow((s) => [s.folders, s.vaultAutoSync, s.personalSpaceId]));
  const { getFolderConfig } = useFolderSyncStore(
    useShallow((s) => ({ getFolderConfig: s.getFolderConfig })),
  );
  const allTemplates = useTemplateStore(useShallow((s) => s.getAllTemplates()));
  const filteredMetadata = useMemo(() => {
    if (!selectedFolder) return metadataRecords;
    return metadataRecords.filter((m) => m.folderPath === selectedFolder);
  }, [metadataRecords, selectedFolder]);

  const folderPaths = useMemo(() => expandFolderPaths(folders).sort((a, b) => a.localeCompare(b, 'ko')), [folders]);
  const canCreateInFolder = (folder: string | null) => {
    if (!vaultReady || !vaultId) return false;
    const config = getFolderConfig(folder ?? '', vaultId);
    return config.syncMode === 'local_only' || config.role !== 'reader';
  };

  async function createKanbanNote(status: NoteStatus, folder: string | null) {
    if (!(await flushBeforeTransition())) throw new Error('편집 중인 노트를 먼저 저장해 주세요.');
    if (useNoteStore.getState().vaultId !== vaultId) throw new Error('보관함이 변경되었습니다.');
    if (!canCreateInFolder(folder)) throw new Error('선택한 폴더에 새 노트를 만들 수 없습니다.');
    const markdown = applyFrontmatterProps('# 새 노트\n\n', { status });
    await createNote('새 노트', markdown, folder);
  }

  const activeNote = notes.find((n) => n.id === activeNoteId) ?? null;
  return (
    <>
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
        <WorkspaceHeader navigation={navigation} /> {/* Active View Content */}
        {viewMode === 'home' ? (
          <HomeView
            notes={notes}
            metadataRecords={metadataRecords}
            folders={folders}
            templates={allTemplates}
            getFolderConfig={(folderPath) => getFolderConfig(folderPath, vaultId)}
            onSelectNote={(id) => {
              void handleSelectNote(id, true);
            }}
            onSelectFolder={(folder) => {
              setSelectedFolder(folder);
              setViewMode('table');
            }}
            onCreateNote={() => {
              void (async () => {
                if (!(await flushBeforeTransition())) return;
                setViewMode('editor');
                await createNote('새 노트');
              })();
            }}
            onApplyTemplate={(tplId) => {
              setViewMode('editor');
              applyTemplateToNewNote(tplId);
            }}
            onOpenTemplateGallery={() => {
              setTemplateDraft(null);
              setTemplateGalleryOpen(true);
            }}
            onOpenQuickOpen={() => setQuickOpenVisible(true)}
            onOpenQuickCapture={() => setQuickCaptureOpen(true)}
            onOpenWebClipper={() => setWebClipperOpen(true)}
            onUpdateStatus={(id, status) => updateMetadata(id, { status })}
          />
        ) : viewMode === 'graph' ? (
          <GraphView
            notes={notes}
            activeNoteId={activeNoteId}
            onSelectNote={(id) => {
              void handleSelectNote(id, true);
            }}
            onCreateNoteFromGhost={async (title) => {
              await createNote(title);
              setViewMode('editor');
            }}
          />
        ) : viewMode === 'table' ? (
          <TableView
            records={filteredMetadata}
            selectedFolder={selectedFolder}
            onSelectNote={(id) => {
              void handleSelectNote(id, true);
            }}
            onUpdateMetadata={(id, patch) => updateMetadata(id, patch)}
            onCreateInFolder={() => {
              setViewMode('editor');
              createNote('새 항목');
            }}
          />
        ) : viewMode === 'kanban' ? (
          <KanbanView
            key={JSON.stringify([vaultId, selectedFolder])}
            destinations={[null, ...folderPaths].filter(canCreateInFolder)}
            onCreateNote={createKanbanNote}
            records={filteredMetadata}
            selectedFolder={selectedFolder}
            onSelectNote={(id) => {
              void handleSelectNote(id, true);
            }}
            onUpdateStatus={(id, status) => updateMetadata(id, { status })}
          />
        ) : viewMode === 'calendar' ? (
          <CalendarView
            records={filteredMetadata}
            onSelectNote={(id) => {
              void handleSelectNote(id, true);
            }}
            onCreateNoteForDate={(dueDate) => {
              setViewMode('editor');
              createNote(
                `일정 ${dueDate}`,
                `---\nstatus: "대기"\ndue_date: "${dueDate}"\n---\n# 일정 ${dueDate}\n\n`,
              );
            }}
          />
        ) : activeNote ? (
          <EditorContainer navigation={navigation} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent)] text-base font-bold text-white">
              L
            </div>
            <h1 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
              LinkNote
            </h1>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
              {vaultReady
                ? 'Cmd+N 으로 새 노트를 만들거나 왼쪽 사이드바에서 노트를 선택하세요.'
                : '먼저 노트북의 로컬 Vault 폴더를 선택해 주세요.'}
            </p>
            {!vaultReady && (
              <button
                type="button"
                onClick={() => chooseVaultFolder()}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                <FolderOpen className="h-4 w-4" />
                <span>Vault 폴더 선택</span>
              </button>
            )}
          </div>
        )}
      </main>

      {/* Right Backlinks Sidebar */}
      {activeNote && viewMode === 'editor' && rightPanelOpen && (
        <div className="absolute inset-y-0 right-0 z-20 w-[min(20rem,100%)] border-l border-[var(--border-hairline)] bg-[var(--bg-canvas)] lg:static lg:z-auto lg:block lg:w-auto lg:shrink-0">
          <button type="button" onClick={() => navigation.setRightPanelOpen(false)}
            className="min-h-11 px-4 text-xs lg:hidden">연결된 노트 닫기</button>
          <div className="h-[calc(100%-44px)] overflow-y-auto lg:h-full">
          <BacklinksPanel
          activeNote={activeNote}
          allNotes={notes}
          backlinks={backlinks}
          onSelectNote={(id) => {
            void handleSelectNote(id, true);
          }}
          onOpenOrCreateLink={(target) => {
            void (async () => {
              if (!(await flushBeforeTransition())) return;
              await openOrCreateWikiLink(target);
              setViewMode('editor');
            })();
          }}
          onLinkMention={(sourceId, matchedText, targetTitle) => {
            linkMentionInNote(sourceId, matchedText, targetTitle);
          }}
          />
          </div>
        </div>
      )}
    </>
  );
}
