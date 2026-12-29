import { useTemplateStore } from '../features/templates/templateStore';
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Home,
  LayoutTemplate,
  Lock,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ActionPanel, PanelAction } from '../components/Modals/ActionPanel';
import { DeleteFolderModal } from '../components/Modals/DeleteFolderModal';
import { expandFolderPaths, folderInScope, noteInFolderScope } from '../stores/vaultSyncHelpers';
import { SwipeableNoteItem } from '../components/Sidebar/SwipeableNoteItem';
import { deriveFolderPath } from '../features/database/frontmatterProps';
import { useTrashAndHistoryStore } from '../features/history/trashAndHistoryStore';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { isTauriEnv } from '../lib/vaultAdapter';
import { useNoteStore } from '../stores/noteStore';
import type { Navigation, ViewMode } from './useNavigation';
export function Sidebar({ navigation }: { navigation: Navigation }) {
  const {
    layout,
    isOnline,
    handleSelectNote,
    flushBeforeTransition,
    switchViewMode,
    setLeftSidebarOpen,
    setTemplateGalleryOpen,
    setTemplateDraft,
    viewMode,
    setViewMode,
    setWebClipperOpen,
    setQuickCaptureOpen,
    setAccountOpen,
    setTrashOpen,
    setBackupOpen,
    setSettingsOpen,
  } = navigation;
  const {
    vaultId,
    vaultPath,
    notes,
    folders,
    selectedFolder,
    activeNoteId,
    isSaving,
    chooseVaultFolder,
    createFolder,
    deleteFolder,
    moveNoteToFolder,
    setSelectedFolder,
    createNote,
    deleteNote,
    setQuickOpenVisible,
  } = useNoteStore(
    useShallow((s) => ({
      vaultId: s.vaultId,
      vaultPath: s.vaultPath,
      notes: s.notes,
      folders: s.folders,
      selectedFolder: s.selectedFolder,
      activeNoteId: s.activeNoteId,
      isSaving: s.isSaving,
      chooseVaultFolder: s.chooseVaultFolder,
      createFolder: s.createFolder,
      deleteFolder: s.deleteFolder,
      moveNoteToFolder: s.moveNoteToFolder,
      setSelectedFolder: s.setSelectedFolder,
      createNote: s.createNote,
      deleteNote: s.deleteNote,
      setQuickOpenVisible: s.setQuickOpenVisible,
    })),
  );
  const { userEmail, userName, getFolderConfig, isNoteExcluded, openSyncModal, syncStatus, conflicts } =
    useFolderSyncStore(
      useShallow((s) => ({
        userEmail: s.userEmail,
        userName: s.userName,
        getFolderConfig: s.getFolderConfig,
        isNoteExcluded: s.isNoteExcluded,
        openSyncModal: s.openSyncModal,
        syncStatus: s.syncStatus,
        conflicts: s.conflicts,
      })),
    );
  const [folderDraftParent, setFolderDraftParent] = useState<string | null | undefined>();
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<{ path: string; vaultId: string } | null>(null);
  const [newFolderDraft, setNewFolderDraft] = useState('');
  const [folderError, setFolderError] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [creatingNote, setCreatingNote] = useState(false);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const newFolderBoxRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    setCollapsedFolders(new Set());
    setFolderDraftParent(undefined);
    setFolderToDelete(null);
    setFolderMenu(null);
    setNewFolderDraft('');
    setFolderError('');
    setDragOverFolder(null);
  }, [vaultId]);

  useEffect(() => {
    if (folderDraftParent === undefined) return;
    const onMouseDown = (event: MouseEvent) => {
      if (event.target instanceof Element &&
          (newFolderBoxRef.current?.contains(event.target) || event.target.closest('[data-folder-create]'))) return;
      setFolderDraftParent(undefined);
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [folderDraftParent]);

  useEffect(() => {
    if (layout !== 'tablet') return;
    const dismiss = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) {
        setLeftSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [layout, setLeftSidebarOpen]);

  const folderTree = useMemo(() => {
    const paths = expandFolderPaths(folders);
    const children = new Map<string, string[]>();
    for (const path of paths) {
      const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
      const siblings = children.get(parent) ?? [];
      siblings.push(path);
      children.set(parent, siblings);
    }
    for (const siblings of children.values()) siblings.sort((a, b) => a.localeCompare(b, 'ko'));
    return { paths, children };
  }, [folders]);

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) {
      const fp = deriveFolderPath(n.filePath);
      if (fp) counts.set(fp, (counts.get(fp) ?? 0) + 1);
    }
    return counts;
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const base = selectedFolder
      ? notes.filter((n) => deriveFolderPath(n.filePath) === selectedFolder)
      : notes;
    return [...base].sort(
      (a, b) =>
        b.updatedAt - a.updatedAt ||
        a.title.localeCompare(b.title, 'ko') ||
        a.id.localeCompare(b.id),
    );
  }, [notes, selectedFolder]);

  const templateCount = useTemplateStore((s) => s.getAllTemplates().length);
  const vaultTrashCount = useTrashAndHistoryStore((s) =>
    vaultId ? s.getVaultTrash(vaultId).length : 0,
  );
  useFolderSyncStore(
    useShallow((s) => [s.folders, s.excludedNoteIds, s.vaultAutoSync, s.personalSpaceId]),
  );
  const syncLabel = conflicts.length || syncStatus === 'conflict'
    ? '동기화 충돌 확인'
    : !isOnline || !userEmail || syncStatus === 'offline'
      ? '오프라인 저장'
      : syncStatus === 'connecting' ? '동기화 중' : '동기화됨';

  async function createSidebarNote() {
    if (!(await flushBeforeTransition())) return;
    await createNote('새 노트');
    setViewMode('editor');
  }

  const isReadOnlyFolder = (path: string) => {
    const config = getFolderConfig(path, vaultId);
    return config.syncMode !== 'local_only' && config.role === 'reader';
  };

  function startFolderDraft(parent: string | null) {
    setFolderDraftParent(current => current === parent ? undefined : parent);
    setNewFolderDraft('');
    setFolderError('');
    if (parent) {
      setCollapsedFolders(current => {
        const next = new Set(current);
        next.delete(parent);
        return next;
      });
    }
  }

  function saveFolderDraft(parent: string | null) {
    const parts = newFolderDraft.split('/').map(part => part.trim());
    if (parts.some(part => !part || part === '.' || part === '..') || (parent && parts.length > 1)) {
      setFolderError('폴더 이름을 확인해 주세요.');
      return;
    }
    if (parent && isReadOnlyFolder(parent)) return;
    const path = parent ? `${parent}/${parts[0]}` : parts.join('/');
    if (folderTree.paths.includes(path)) {
      setFolderError('같은 이름의 폴더가 이미 있습니다.');
      return;
    }
    const created = createFolder(path);
    if (!created) return;
    setCollapsedFolders(current => {
      const next = new Set(current);
      const parts = created.split('/');
      for (let i = 1; i < parts.length; i++) next.delete(parts.slice(0, i).join('/'));
      return next;
    });
    setFolderDraftParent(undefined);
  }

  async function createNoteInFolder(folder: string) {
    if (!vaultId || creatingNote || isReadOnlyFolder(folder)) return;
    setCreatingNote(true);
    try {
      if (!(await flushBeforeTransition()) || useNoteStore.getState().vaultId !== vaultId || isReadOnlyFolder(folder)) return;
      await createNote('새 노트', undefined, folder);
      if (useNoteStore.getState().vaultId === vaultId) {
        setSelectedFolder(folder);
        setViewMode('editor');
      }
    } catch (error) {
      useNoteStore.setState({ conflictMessage: error instanceof Error ? error.message : '새 노트를 만들지 못했습니다.' });
    } finally {
      setCreatingNote(false);
    }
  }

  function renderFolderDraft(parent: string | null, depth: number) {
    if (folderDraftParent !== parent) return null;
    return (
      <form
        ref={newFolderBoxRef}
        className="space-y-1 px-1 py-1"
        style={{ paddingInlineStart: 4 + Math.min(depth, 6) * 9 }}
        onSubmit={(event) => {
          event.preventDefault();
          saveFolderDraft(parent);
        }}
      >
        <div className="flex items-center gap-1">
          <input
            key={parent ?? ''}
            autoFocus
            aria-label={parent ? `${parent}의 하위 폴더 이름` : '새 폴더 이름'}
            value={newFolderDraft}
            onChange={(event) => {
              setNewFolderDraft(event.target.value);
              setFolderError('');
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                if (event.key === 'Enter') event.preventDefault();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setFolderDraftParent(undefined);
              }
            }}
            placeholder={parent ? '하위 폴더 이름' : '폴더 이름'}
            className="min-w-0 flex-1 rounded-md border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 py-1 text-xs focus:outline-none"
          />
          <button type="submit" className="rounded-md bg-[var(--accent)] px-2 py-1 text-[11px] text-white">
            추가
          </button>
        </div>
        {folderError && <p role="alert" className="text-[11px] text-[var(--danger-fg)]">{folderError}</p>}
      </form>
    );
  }

  function renderFolder(folder: string, depth: number) {
    const syncConfig = getFolderConfig(folder, vaultId);
    const isShared = syncConfig.syncMode === 'cloud_shared';
    const readOnly = syncConfig.syncMode !== 'local_only' && syncConfig.role === 'reader';
    const childPaths = folderTree.children.get(folder) ?? [];
    const isExpanded = !collapsedFolders.has(folder);
    const FolderIcon = isShared ? Users : syncConfig.excluded ? Lock : childPaths.length && isExpanded ? FolderOpen : Folder;
    const isDropTarget = dragOverFolder === folder;
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    const actionStyle = 'shrink-0 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-30';

    return (
      <li key={folder}>
        <div
          style={{ paddingInlineStart: Math.min(depth, 6) * 9 }}
          onDragOver={(event) => {
            if (readOnly) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDragOverFolder(folder);
          }}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDragOverFolder(current => current === folder ? null : current);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragOverFolder(null);
            if (readOnly) return;
            const noteId = event.dataTransfer.getData('application/x-linknote-note-id') || event.dataTransfer.getData('text/plain');
            if (noteId) void moveNoteToFolder(noteId, folder);
          }}
          className={`folder-row flex min-w-0 items-center rounded-md border ${
            isDropTarget ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent'
          }`}
        >
          {childPaths.length > 0 ? (
            <button
              type="button"
              className={actionStyle}
              aria-label={`${folder} ${isExpanded ? '접기' : '펼치기'}`}
              aria-expanded={isExpanded}
              onClick={() => setCollapsedFolders(current => {
                const next = new Set(current);
                if (next.has(folder)) next.delete(folder);
                else next.add(folder);
                return next;
              })}
            >
              {isExpanded ? <ChevronDown aria-hidden="true" className="h-3 w-3" /> : <ChevronRight aria-hidden="true" className="h-3 w-3" />}
            </button>
          ) : <span aria-hidden="true" className="w-5 shrink-0" />}
          <button
            type="button"
            onClick={() => setSelectedFolder(folder)}
            aria-current={selectedFolder === folder || undefined}
            title={folder}
            className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1.5 text-left text-xs ${
              selectedFolder === folder
                ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <FolderIcon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${isShared ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{folderCounts.get(folder) ?? 0}</span>
          </button>
          <button type="button" onClick={() => setFolderMenu(folder)}
            className={`folder-menu-trigger touch-target ${actionStyle}`}
            aria-haspopup="dialog" aria-label={`${folder} 폴더 작업`} title="폴더 작업">
            <Ellipsis aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        {renderFolderDraft(folder, depth + 1)}
        {isExpanded && childPaths.length > 0 && (
          <ul>{childPaths.map(path => renderFolder(path, depth + 1))}</ul>
        )}
      </li>
    );
  }

  return (
    <aside className={`linknote-sidebar flex min-h-0 shrink-0 flex-col bg-[var(--bg-sidebar)] px-3 py-2 ${
      layout === 'mobile' ? 'w-full' : layout === 'tablet'
        ? 'fixed left-0 z-40 w-[min(22rem,88vw)] border-r border-[var(--border-hairline)] shadow-lg'
        : 'w-[256px] border-r border-[var(--border-hairline)]'
    }`}>
      {/* Brand + Primary CTA */}
      <div className="mb-3 flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={() => void switchViewMode('home')}
          className="flex items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
          title="홈 화면으로 이동"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent)] text-xs font-bold text-white">
            L
          </span>
          <span className="text-[14px] font-bold tracking-tight text-[var(--text-primary)]">
            LinkNote
          </span>
        </button>
        {layout !== 'mobile' && (
          <button type="button" onClick={() => void createSidebarNote()}
            className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            title={isTauriEnv() ? '새 노트 만들기 (Cmd+N)' : '새 노트 만들기 (Option+N)'}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> 새 노트
          </button>
        )}
        {layout === 'tablet' && (
          <button type="button" onClick={() => setLeftSidebarOpen(false)} aria-label="목록 닫기"
            className="touch-target shrink-0 rounded-md hover:bg-[var(--bg-subtle)]"><X aria-hidden="true" className="size-4" /></button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {/* Vault Selector */}
      <button
        type="button"
        onClick={() => chooseVaultFolder()}
        className="mb-1 flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm font-semibold hover:bg-[var(--bg-subtle)]"
        title="로컬 Vault 폴더 변경"
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <span className="min-w-0 flex-1 truncate">{vaultPath}</span>
        <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
      </button>

      {/* Quick Open Search */}
      <button
        type="button"
        onClick={() => setQuickOpenVisible(true)}
        className="mb-2 flex min-h-11 w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)]"
      >
        <span className="flex items-center gap-2">
          <Search className="h-3.5 w-3.5" />
          <span>빠른 검색</span>
        </span>
        <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
          ⌘K
        </kbd>
      </button>

      <label className="mb-3 flex min-h-11 items-center gap-2 px-2 text-xs text-[var(--text-secondary)]">
        <span className="shrink-0">보기</span>
        <select aria-label="보기 선택" value={viewMode}
          onChange={event => void switchViewMode(event.target.value as ViewMode)}
          className="min-h-10 min-w-0 flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2">
          <option value="home">홈</option>
          <option value="editor">에디터</option>
          <option value="table">표</option>
          <option value="kanban">칸반</option>
          <option value="calendar">캘린더</option>
          <option value="graph">그래프</option>
        </select>
      </label>

      {/* Quick Actions */}
      <div className="mb-4 space-y-0.5">
        <button
          type="button"
          onClick={() => void switchViewMode('home')}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
            viewMode === 'home'
              ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Home
            className={`h-3.5 w-3.5 ${
              viewMode === 'home' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
            }`}
          />
          <span>홈</span>
        </button>
        <button
          type="button"
          onClick={() => setQuickCaptureOpen(true)}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          title={isTauriEnv() ? '빠른 메모 (Cmd+Shift+N)' : '빠른 메모 (Option+Shift+N)'}
        >
          <span className="flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>빠른 메모</span>
          </span>
          <span className="font-mono text-[10px] text-[var(--text-muted)]">
            {isTauriEnv() ? '⇧⌘N' : '⇧⌥N'}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setWebClipperOpen(true)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <Globe className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <span>웹 클리퍼</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setTemplateDraft(null);
            setTemplateGalleryOpen(true);
          }}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <LayoutTemplate className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>템플릿</span>
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">{templateCount}</span>
        </button>
      </div>

      {/* Folders (always visible + create new folder) */}
      <div className="mb-4">
        <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold text-[var(--text-muted)]">
          <span>폴더</span>
          <button
            type="button"
            data-folder-create
            disabled={!vaultId}
            onClick={() => startFolderDraft(null)}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            title="새 폴더 만들기"
          >
            <Plus className="h-3 w-3" />
            <span>새 폴더</span>
          </button>
        </div>
        {renderFolderDraft(null, 0)}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => setSelectedFolder(null)}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverFolder !== '__root__') setDragOverFolder('__root__');
            }}
            onDragLeave={() => {
              if (dragOverFolder === '__root__') setDragOverFolder(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOverFolder(null);
              const noteId =
                e.dataTransfer.getData('application/x-linknote-note-id') ||
                e.dataTransfer.getData('text/plain');
              if (noteId) void moveNoteToFolder(noteId, null);
            }}
            className={`flex w-full items-center justify-between rounded-md border px-2 py-1.5 text-left text-xs transition-colors ${
              dragOverFolder === '__root__'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                : selectedFolder === null
                  ? 'border-transparent bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
            }`}
            title="노트를 여기로 드래그하면 (루트)로 이동합니다"
          >
            <span className="flex items-center gap-2">
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>전체 노트</span>
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">{notes.length}</span>
          </button>
          <ul>
            {(folderTree.children.get('') ?? []).map(folder => renderFolder(folder, 0))}
          </ul>
        </div>
      </div>

      {/* Notes List */}
      <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold text-[var(--text-muted)]">
        <span>노트</span>
        <span>{filteredNotes.length}</span>
      </div>
      <div className="space-y-0.5">
        {filteredNotes.map((n) => {
          const noteFolder = deriveFolderPath(n.filePath);
          const localOnly = Boolean(
            vaultId &&
            userEmail &&
            (isNoteExcluded(n.id, vaultId) ||
              getFolderConfig(noteFolder, vaultId).excluded === true),
          );
          return (
            <SwipeableNoteItem
              key={n.id}
              note={n}
              isActive={n.id === activeNoteId}
              isLocalOnly={localOnly}
              onSelect={() => void handleSelectNote(n.id, true)}
              onDelete={() => void deleteNote(n.id)}
            />
          );
        })}
      </div>

      </div>

      {/* Sidebar Footer: Account, Google Drive Backup, Trash */}
      <div className={`mt-2 shrink-0 space-y-0.5 border-t border-[var(--border-hairline)] pt-2 ${layout === 'mobile' ? 'pr-16' : ''}`}>
        <button
          type="button"
          onClick={() => setAccountOpen(true)}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <UserCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="truncate">{userEmail ? userName : '로그인 · 그룹 초대'}</span>
          </span>
          {userEmail && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />}
        </button>
        <button
          type="button"
          onClick={() => setBackupOpen(true)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className="min-w-0">
            <span className="block">구글 드라이브 백업</span>
            <span role="status" className="block text-[11px] text-[var(--text-muted)]">● {isSaving ? '저장 중…' : syncLabel}</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <Settings2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>설정</span>
        </button>
        <button
          type="button"
          onClick={() => setTrashOpen(true)}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <Trash2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>휴지통</span>
          </span>
          {vaultTrashCount > 0 && (
            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
              {vaultTrashCount}
            </span>
          )}
        </button>
      </div>
      {layout === 'mobile' && (
        <button type="button" aria-label="새 노트" onClick={() => void createSidebarNote()}
          className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,calc(env(safe-area-inset-bottom)+0.5rem))] z-20 inline-flex size-14 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg">
          <Plus aria-hidden="true" className="size-6" />
        </button>
      )}
      {folderMenu && (
        <ActionPanel title={folderMenu} onClose={() => setFolderMenu(null)}>
          <PanelAction disabled={!vaultId || isReadOnlyFolder(folderMenu)} onClick={() => { setFolderMenu(null); startFolderDraft(folderMenu); }}>
            <FolderPlus aria-hidden="true" className="size-4" /> 하위 폴더 만들기
          </PanelAction>
          <PanelAction disabled={!vaultId || isReadOnlyFolder(folderMenu) || creatingNote} onClick={() => {
            setFolderMenu(null); void createNoteInFolder(folderMenu);
          }}><FilePlus2 aria-hidden="true" className="size-4" /> 새 노트 만들기</PanelAction>
          <PanelAction onClick={() => { setFolderMenu(null); openSyncModal(folderMenu); }}>폴더 공유 · 동기화 설정</PanelAction>
          <PanelAction destructive disabled={!vaultId || isReadOnlyFolder(folderMenu)} onClick={() => {
            if (vaultId) setFolderToDelete({ path: folderMenu, vaultId });
            setFolderMenu(null);
          }}><Trash2 aria-hidden="true" className="size-4" /> 폴더 삭제</PanelAction>
        </ActionPanel>
      )}
      {folderToDelete && folderToDelete.vaultId === vaultId && (
        <DeleteFolderModal
          folder={folderToDelete.path}
          noteCount={notes.filter(note => noteInFolderScope(note.filePath, folderToDelete.path)).length}
          subfolderCount={folderTree.paths.filter(path => path !== folderToDelete.path && folderInScope(path, folderToDelete.path)).length}
          onDelete={() => deleteFolder(folderToDelete.path)}
          onClose={() => setFolderToDelete(null)}
        />
      )}
    </aside>
  );
}
