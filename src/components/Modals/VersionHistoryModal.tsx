import { useMemo, useState } from 'react';
import { History, Plus, RotateCcw, X } from 'lucide-react';
import {
  useTrashAndHistoryStore,
  type NoteVersionSnapshot,
} from '../../features/history/trashAndHistoryStore';
import type { NoteDocument } from '../../types';

interface VersionHistoryModalProps {
  open: boolean;
  vaultId: string;
  note: NoteDocument | null;
  onClose: () => void;
  onRestoreVersion: (snapshot: NoteVersionSnapshot) => Promise<void>;
}

export function VersionHistoryModal({
  open,
  vaultId,
  note,
  onClose,
  onRestoreVersion,
}: VersionHistoryModalProps) {
  const { versions, recordVersion } = useTrashAndHistoryStore();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const list = useMemo(() => {
    if (!note) return [];
    return versions[`${vaultId}::${note.id}`] ?? [];
  }, [note, vaultId, versions]);

  const activeSnap = useMemo(
    () => list.find((s) => s.id === selectedId) ?? list[0] ?? null,
    [list, selectedId]
  );

  if (!open || !note) return null;

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="flex h-[520px] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              버전 기록 · {note.title}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => recordVersion(vaultId, note, 'manual')}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>현재 시점 저장</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Left: Snapshots */}
          <div className="w-60 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-2.5">
            {list.length === 0 ? (
              <p className="p-3 text-xs leading-relaxed text-[var(--text-muted)]">
                아직 저장된 버전 기록이 없습니다. 노트를 편집하거나 상단의{' '}
                <strong>현재 시점 저장</strong>을 눌러 스냅샷을 남겨보세요.
              </p>
            ) : (
              <div className="space-y-1">
                {list.map((snap) => {
                  const selected = activeSnap?.id === snap.id;
                  return (
                    <button
                      key={snap.id}
                      type="button"
                      onClick={() => setSelectedId(snap.id)}
                      className={`w-full rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div className="truncate">{new Date(snap.savedAt).toLocaleString('ko-KR')}</div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        {snap.reason === 'manual'
                          ? '수동 저장'
                          : snap.reason === 'before-restore'
                          ? '복원 전 자동 백업'
                          : '자동 스냅샷'}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Preview */}
          <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
            {activeSnap ? (
              <>
                <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-2.5 text-xs">
                  <span className="font-medium text-[var(--text-primary)]">
                    {activeSnap.title}
                  </span>
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={async () => {
                      setRestoring(true);
                      try {
                        recordVersion(vaultId, note, 'before-restore');
                        await onRestoreVersion(activeSnap);
                        onClose();
                      } finally {
                        setRestoring(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{restoring ? '복원 중...' : '이 버전으로 되돌리기'}</span>
                  </button>
                </div>
                <pre className="flex-1 overflow-auto whitespace-pre-wrap p-5 font-mono text-xs leading-relaxed text-[var(--text-secondary)]">
                  {activeSnap.content}
                </pre>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
                미리볼 버전을 선택하세요.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
