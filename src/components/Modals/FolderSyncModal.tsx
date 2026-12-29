import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  Lock,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { deriveFolderPath } from '../../features/database/frontmatterProps';
import { planAttachmentSync } from '../../features/sync/attachmentSync';
import { normalizeFolderPath, useFolderSyncStore } from '../../features/sync/folderSyncStore';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { useNoteStore } from '../../stores/noteStore';
import type { AttachmentRecord, FolderSyncMode, NoteDocument } from '../../types';

const storageOptions = [
  { mode: 'local_only', label: '로컬 저장', detail: '이 기기에만 저장', Icon: Lock },
  { mode: 'cloud_private', label: '개인 온라인 저장', detail: '내 기기 간 동기화', Icon: Cloud },
  { mode: 'cloud_shared', label: '팀 공유', detail: '팀원과 공동 작업', Icon: Users },
] as const;

interface FolderSyncModalProps {
  folderPath: string | null;
  notes: NoteDocument[];
  activeNote?: NoteDocument | null;
  onOpenAccount: () => void;
  onOpenSettings?: () => void;
  onOpenWebShare?: () => void;
  onClose: () => void;
}

export function FolderSyncModal({
  folderPath,
  notes,
  activeNote,
  onOpenAccount,
  onOpenSettings,
  onOpenWebShare,
  onClose,
}: FolderSyncModalProps) {
  const {
    activeVaultId,
    defaultSpaceId,
    userEmail,
    authToken,
    groups,
    conflicts,
    folders: syncFoldersMap,
    excludedNoteIds,
    folderGroupRoles: folderGroupRolesMap,
    vaultAutoSync,
    getFolderConfig,
    isNoteExcluded,
    isFolderExcludedByAncestor,
    getFolderGroupRoles,
    setFolderGroupRole,
    resolveConflict,
  } = useFolderSyncStore();
  void syncFoldersMap;
  void excludedNoteIds;
  void folderGroupRolesMap;
  void vaultAutoSync;

  const [attachments, setAttachments] = useState<AttachmentRecord[]>([]);
  const [changingMode, setChangingMode] = useState(false);
  const [modeError, setModeError] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [cloudCleanupStatus, setCloudCleanupStatus] = useState<
    'idle' | 'pending' | 'done' | 'failed'
  >('idle');
  const [noteCloudCleanupStatus, setNoteCloudCleanupStatus] = useState<
    'idle' | 'pending' | 'done' | 'failed'
  >('idle');

  const normFolder = folderPath !== null ? normalizeFolderPath(folderPath) : null;
  const config = normFolder !== null ? getFolderConfig(normFolder, activeVaultId) : null;

  useEffect(() => {
    if (normFolder === null) return;
    setModeError('');
    setCloudCleanupStatus('idle');
    setNoteCloudCleanupStatus('idle');
    let cancelled = false;
    setAttachments([]);
    void vaultAdapter.listAttachments().then(items => {
      if (!cancelled) setAttachments(items);
    }).catch(() => {
      if (!cancelled) setAttachments([]);
    });
    return () => { cancelled = true; };
  }, [activeVaultId, normFolder]);

  if (normFolder === null || !config) return null;

  const folderNotes = notes.filter((n) => {
    const nf = normalizeFolderPath(deriveFolderPath(n.filePath));
    return normFolder ? nf === normFolder || nf.startsWith(`${normFolder}/`) : nf === '';
  });

  const activeNoteInFolder =
    Boolean(activeNote) &&
    normalizeFolderPath(deriveFolderPath(activeNote!.filePath)) === normFolder;
  const activeNoteExcluded = activeNote
    ? isNoteExcluded(activeNote.id, activeVaultId)
    : false;

  const plannedAssets = planAttachmentSync(config, folderNotes.filter(note => {
    const cfg = getFolderConfig(deriveFolderPath(note.filePath), activeVaultId);
    return !isNoteExcluded(note.id, activeVaultId) && cfg.syncMode !== 'local_only' &&
      cfg.spaceId === config.spaceId;
  }), attachments);
  const groupRoles = getFolderGroupRoles(normFolder, activeVaultId);

  const isLoggedIn = Boolean(userEmail && authToken);
  const isExcluded = config.excluded === true;
  const excludedAncestor = isFolderExcludedByAncestor(normFolder, activeVaultId);
  const isInheritedExclusion = excludedAncestor !== null;
  const isTeamShared = config.syncMode === 'cloud_shared';

  const currentMode = isLoggedIn ? config.syncMode : 'local_only';
  const settingsHint = isInheritedExclusion
    ? `상위 폴더 ‘${excludedAncestor}’의 로컬 저장 설정이 적용됩니다.`
    : !isLoggedIn
      ? '개인 온라인 저장이나 팀 공유를 선택하면 로그인 화면이 열립니다.'
      : isTeamShared
        ? `공유 공간 · ${config.spaceId ?? defaultSpaceId}`
        : '';

  async function chooseMode(mode: FolderSyncMode) {
    if (normFolder === null || changingMode || isInheritedExclusion) return;
    if (mode === currentMode && (mode !== 'local_only' || isExcluded)) return;
    if (mode !== 'local_only' && !isLoggedIn) {
      onClose();
      onOpenAccount();
      return;
    }

    setChangingMode(true);
    setModeError('');
    setCloudCleanupStatus('idle');
    try {
      const store = useNoteStore.getState();
      if (mode === 'local_only') await store.toggleFolderExcluded(normFolder, true);
      else await store.setFolderCloudMode(normFolder, mode);
    } catch (error) {
      setModeError(error instanceof Error ? error.message : '저장 방식을 변경하지 못했습니다.');
    } finally {
      setChangingMode(false);
    }
  }

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              폴더 설정 · {normFolder || '(루트)'}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              노트 {folderNotes.length}개 · 참조 첨부파일 {plannedAssets.length}건
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4">
          <h3 id="folder-storage-mode" className="mb-2 text-xs font-semibold">폴더 저장 방식</h3>
          <div role="group" aria-labelledby="folder-storage-mode" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3">
            {storageOptions.map(({ mode, label, detail, Icon }) => {
              const selected = currentMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={selected}
                  aria-label={label}
                  disabled={changingMode || isInheritedExclusion}
                  onClick={() => void chooseMode(mode)}
                  className={`flex min-w-0 items-center gap-2 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-60 min-[420px]:flex-col min-[420px]:items-start ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-sidebar)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <span className="flex shrink-0 items-center gap-1.5 min-[420px]:w-full min-[420px]:justify-between">
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {selected && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
                  </span>
                  <span className="text-xs font-semibold">{label}</span>
                  <span className="text-[11px] text-[var(--text-secondary)]">{detail}</span>
                </button>
              );
            })}
          </div>
          {settingsHint && <p className="mt-2 text-[11px] text-[var(--text-secondary)]">{settingsHint}</p>}
          {modeError && <p role="alert" className="mt-2 text-xs text-[var(--danger-fg)]">{modeError}</p>}
        </div>

        {/* 1.5 Current Note-Level Exclusion (when viewing a note in this folder) */}
        {activeNote && activeNoteInFolder && isLoggedIn && (
          <div className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Lock className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    이 노트만 동기화 제외 · {activeNote.title}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    폴더 전체가 아니라 지금 열린 이 파일 1개만 이 기기에 보관합니다.
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={activeNoteExcluded}
                disabled={isExcluded}
                onClick={() => {
                  setNoteCloudCleanupStatus('idle');
                  void useNoteStore
                    .getState()
                    .toggleNoteExcluded(activeNote.id, !activeNoteExcluded);
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  activeNoteExcluded ? 'bg-[var(--text-primary)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    activeNoteExcluded ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            {activeNoteExcluded && !isExcluded && (
              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2 text-[11px]">
                <span
                  className={
                    noteCloudCleanupStatus === 'failed'
                      ? 'text-[var(--danger-fg)]'
                      : 'text-[var(--text-muted)]'
                  }
                >
                  {noteCloudCleanupStatus === 'done'
                    ? '클라우드 사본 제거 요청 전송됨 (로컬 .md 유지)'
                    : noteCloudCleanupStatus === 'failed'
                    ? '요청 실패 · 연결 상태와 권한을 확인해 주세요'
                    : '이미 서버에 올라간 이 노트 사본도 제거할까요?'}
                </span>
                {noteCloudCleanupStatus !== 'done' && (
                  <button
                    type="button"
                    disabled={noteCloudCleanupStatus === 'pending'}
                    onClick={async () => {
                      setNoteCloudCleanupStatus('pending');
                      const { syncedToServer } = await useNoteStore
                        .getState()
                        .removeCloudCopyForNote(activeNote.id)
                        .catch(() => ({ syncedToServer: false }));
                      setNoteCloudCleanupStatus(syncedToServer ? 'done' : 'failed');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-0.5 font-medium text-[var(--text-secondary)] hover:border-[var(--danger-border)] hover:text-[var(--danger-fg)] disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>
                      {noteCloudCleanupStatus === 'pending' ? '제거 중...' : '클라우드 사본 제거'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {isLoggedIn && isTeamShared && (
          <div className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-[var(--text-primary)]">
                그룹별 접근 권한
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAccount();
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                <span>초대 링크 관리</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <div className="space-y-1.5">
              {groups.map((grp) => {
                const current = groupRoles[grp.id] ?? 'none';
                return (
                  <div
                    key={grp.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-3 py-1.5"
                  >
                    <span className="font-medium text-[var(--text-primary)]">{grp.name}</span>
                    <select
                      value={current}
                      onChange={(e) =>
                        setFolderGroupRole(
                          normFolder,
                          grp.id,
                          e.target.value as 'reader' | 'editor' | 'admin' | 'none'
                        )
                      }
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="none">접근 불가</option>
                      <option value="reader">읽기 전용</option>
                      <option value="editor">편집 가능</option>
                      <option value="admin">관리자</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeNoteInFolder && onOpenWebShare && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
            <span className="text-[11px] text-[var(--text-secondary)]">
              외부 열람용 읽기 전용 링크가 필요하신가요?
            </span>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenWebShare();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]"
            >
              <Share2 className="h-3 w-3 text-[var(--accent)]" />
              <span>웹 링크 발행</span>
            </button>
          </div>
        )}


        {/* Optional cleanup and server settings */}
        <div className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)]">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span>고급 옵션</span>
            {showAdvanced ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>

          {showAdvanced && (
            <div className="space-y-3 border-t border-[var(--border-hairline)] p-3.5 text-xs">
              {isExcluded && !isInheritedExclusion && isLoggedIn && folderNotes.length > 0 && (
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={
                      cloudCleanupStatus === 'failed'
                        ? 'text-[var(--danger-fg)]'
                        : 'text-[var(--text-muted)]'
                    }
                  >
                    {cloudCleanupStatus === 'done'
                      ? '클라우드 사본 제거 요청 전송됨 (로컬 .md 유지)'
                      : cloudCleanupStatus === 'failed'
                      ? '요청 실패 · 연결 상태와 권한을 확인해 주세요'
                      : '이전에 클라우드에 올라간 사본도 제거할까요?'}
                  </span>
                  {cloudCleanupStatus !== 'done' && (
                    <button
                      type="button"
                      disabled={cloudCleanupStatus === 'pending'}
                      onClick={async () => {
                        setCloudCleanupStatus('pending');
                        const { syncedToServer } = await useNoteStore
                          .getState()
                          .removeCloudCopiesForFolder(normFolder)
                          .catch(() => ({ syncedToServer: false }));
                        setCloudCleanupStatus(syncedToServer ? 'done' : 'failed');
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-0.5 font-medium text-[var(--text-secondary)] hover:border-[var(--danger-border)] hover:text-[var(--danger-fg)] disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>
                        {cloudCleanupStatus === 'pending' ? '제거 중...' : '클라우드 사본 제거'}
                      </span>
                    </button>
                  )}
                </div>
              )}


              {onOpenSettings && (
                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span>동기화 서버 URL 및 인증 키 확인</span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSettings();
                    }}
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    설정 열기 →
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 4. Conflict Copies Warning (only if any) */}
        {conflicts.length > 0 && (
          <div
            style={{
              backgroundColor: 'var(--warning-bg)',
              color: 'var(--warning-fg)',
              borderColor: 'var(--warning-border)',
            }}
            className="mb-4 rounded-lg border p-3 text-xs"
          >
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>외부 수정 충돌 사본 ({conflicts.length})</span>
            </div>
            <div className="space-y-1">
              {conflicts.map((c) => (
                <div
                  key={c.conflictFilePath}
                  className="flex items-center justify-between text-[11px]"
                >
                  <span className="truncate font-mono">{c.conflictFilePath}</span>
                  <button
                    type="button"
                    onClick={() => resolveConflict(c.conflictFilePath)}
                    className="ml-2 shrink-0 rounded px-2 py-0.5 font-medium underline underline-offset-2"
                  >
                    확인
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            완료
          </button>
        </div>
      </div>
    </div>
  );
}
