import { ArrowLeft, Ellipsis, PanelLeft, Share2 } from 'lucide-react';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ActionPanel, PanelAction } from '../components/Modals/ActionPanel';
import { deriveFolderPath } from '../features/database/frontmatterProps';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { expandFolderPaths } from '../stores/vaultSyncHelpers';
import { useNoteStore } from '../stores/noteStore';
import type { Navigation } from './useNavigation';

export function WorkspaceHeader({ navigation }: { navigation: Navigation }) {
  const { layout, viewMode, setLeftSidebarOpen, showNoteList, setShareOpen, setHistoryOpen,
    setExportOpen, setTemplateDraft, setTemplateGalleryOpen, theme, toggleTheme,
    rightPanelOpen, setRightPanelOpen, flushBeforeTransition } = navigation;
  const [panel, setPanel] = useState<'share' | 'more' | 'move' | null>(null);
  const { vaultId, activeNoteId, activeNote, folders, selectedFolder, conflictMessage, clearConflict } = useNoteStore(
    useShallow(s => ({
      vaultId: s.vaultId, activeNoteId: s.activeNoteId,
      activeNote: s.notes.find(note => note.id === s.activeNoteId),
      folders: s.folders, selectedFolder: s.selectedFolder, conflictMessage: s.conflictMessage, clearConflict: s.clearConflict,
    })),
  );
  const { userEmail, pendingVaultSyncPrompt, setVaultAutoSync, setPendingVaultSyncPrompt, openSyncModal,
    getFolderConfig, isNoteExcluded } = useFolderSyncStore();
  const note = activeNote;
  const folder = viewMode === 'editor' && note ? deriveFolderPath(note.filePath) : selectedFolder ?? '';
  const breadcrumb = viewMode === 'home' ? '홈' : folder || (note ? '최상위 폴더' : '전체 노트');
  const noteFolder = note ? deriveFolderPath(note.filePath) : '';
  const readOnly = note ? useNoteStore.getState().isNoteReadOnly(note.id) : false;
  const close = () => setPanel(null);
  const run = (action: () => void) => { close(); action(); };
  const selectNote = (id: string) => void useNoteStore.getState().selectNote(id);
  const openNoteAction = (action: () => void) => run(() => {
    void flushBeforeTransition().then(saved => {
      if (saved && useNoteStore.getState().activeNoteId === activeNoteId) action();
    });
  });
  return (
    <>
      <header className="sticky top-0 z-10 flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 sm:px-4">
        <button type="button" aria-label={layout === 'mobile' ? '노트 목록으로 돌아가기' : '사이드바 토글 (Cmd+\\)'}
          onClick={() => layout === 'mobile' ? void showNoteList() : setLeftSidebarOpen(open => !open)}
          className="touch-target shrink-0 rounded-md hover:bg-[var(--bg-subtle)]">
          {layout === 'mobile' ? <ArrowLeft className="size-5" aria-hidden="true" /> : <PanelLeft className="size-5" aria-hidden="true" />}
        </button>
        <span title={breadcrumb} className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-secondary)]">{breadcrumb}</span>
        <button type="button" onClick={() => setPanel('share')} aria-haspopup="dialog"
          className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]">
          <Share2 className="size-4" aria-hidden="true" /> 공유
        </button>
        <button type="button" onClick={() => setPanel('more')} aria-haspopup="dialog" aria-label="더보기"
          className="touch-target shrink-0 rounded-md hover:bg-[var(--bg-subtle)]">
          <Ellipsis className="size-5" aria-hidden="true" />
        </button>
      </header>

      {panel === 'share' && (
        <ActionPanel title="공유" onClose={close}>
          <PanelAction onClick={() => run(() => openSyncModal(folder))}>팀 공유 · 폴더 저장 방식</PanelAction>
          <PanelAction disabled={!note} onClick={() => openNoteAction(() => setShareOpen(true))}>웹 공유 · 읽기 전용 링크 발행</PanelAction>
        </ActionPanel>
      )}
      {panel === 'more' && (
        <ActionPanel title="더보기" onClose={close}>
          {note && (
            <>
              {userEmail && (
                <PanelAction disabled={readOnly} onClick={() => run(() => {
                  if (getFolderConfig(noteFolder, vaultId).excluded) openSyncModal(noteFolder);
                  else void useNoteStore.getState().toggleNoteExcluded(note.id, !isNoteExcluded(note.id, vaultId));
                })}>
                  {isNoteExcluded(note.id, vaultId) ? '노트 동기화 다시 켜기' : '동기화 제외'}
                </PanelAction>
              )}
              <PanelAction onClick={() => openNoteAction(() => {
                const current = useNoteStore.getState().notes.find(item => item.id === note.id);
                if (!current) return;
                setTemplateDraft({ name: current.title, description: '현재 노트에서 만든 내 템플릿', content: current.content });
                setTemplateGalleryOpen(true);
              })}>템플릿 저장</PanelAction>
              <PanelAction onClick={() => openNoteAction(() => setExportOpen(true))}>내보내기</PanelAction>
              <PanelAction onClick={() => openNoteAction(() => setHistoryOpen(true))}>버전 기록</PanelAction>
              <PanelAction onClick={() => run(() => setRightPanelOpen(open => !open))}>
                {rightPanelOpen ? '연결된 노트 닫기' : '연결된 노트 열기'}
              </PanelAction>
              <PanelAction disabled={readOnly} onClick={() => setPanel('move')}>폴더로 이동</PanelAction>
              <PanelAction disabled={readOnly} destructive onClick={() => run(() => void useNoteStore.getState().deleteNote(note.id))}>휴지통으로 이동</PanelAction>
            </>
          )}
          <PanelAction onClick={() => run(toggleTheme)}>
            {theme === 'light' ? '다크 모드로 전환' : '라이트 모드로 전환'}
          </PanelAction>
        </ActionPanel>
      )}
      {panel === 'move' && note && (
        <ActionPanel title="이동할 폴더 선택" onClose={close}>
          {['', ...expandFolderPaths(folders)].filter(path => path !== noteFolder).map(path => {
            const config = getFolderConfig(path, vaultId);
            return <PanelAction key={path} disabled={config.syncMode !== 'local_only' && config.role === 'reader'}
              onClick={() => run(() => void useNoteStore.getState().moveNoteToFolder(note.id, path || null))}>
              <span className="min-w-0 break-all">{path || '최상위 폴더'}</span>
            </PanelAction>;
          })}
        </ActionPanel>
      )}
      {/* Secondary Vault Auto-Sync Confirmation Banner */}
      {pendingVaultSyncPrompt && userEmail && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-3 py-2 sm:px-6 text-xs">
          <span className="text-[var(--text-secondary)]">
            새 Vault(
            <strong className="text-[var(--text-primary)]">
              {pendingVaultSyncPrompt.vaultPath}
            </strong>
            )를 열었습니다. 내 클라우드({userEmail})와 자동 동기화할까요?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setVaultAutoSync(pendingVaultSyncPrompt.vaultId, true);
                void useNoteStore.getState().syncActiveManifests();
                if (activeNoteId) selectNote(activeNoteId);
              }}
              className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              자동 동기화 켜기
            </button>
            <button
              type="button"
              onClick={() => {
                setVaultAutoSync(pendingVaultSyncPrompt.vaultId, false);
                setPendingVaultSyncPrompt(null);
              }}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              이 Vault는 로컬만 사용
            </button>
          </div>
        </div>
      )}
      {/* Conflict Banner */}
      {conflictMessage && (
        <div
          className="flex items-center justify-between border-b px-3 py-2 sm:px-6 text-xs"
          style={{
            backgroundColor: 'var(--warning-bg)',
            color: 'var(--warning-fg)',
            borderColor: 'var(--warning-border)',
          }}
        >
          <span>{conflictMessage}</span>
          <button
            type="button"
            onClick={clearConflict}
            className="rounded px-2 py-0.5 font-medium underline underline-offset-2"
          >
            확인
          </button>
        </div>
      )}
    </>
  );
}
