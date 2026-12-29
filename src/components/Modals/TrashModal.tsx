import { useModalFocus } from './useModalFocus';
import { useMemo, useState } from 'react';
import { RotateCcw, Search, Trash2, X } from 'lucide-react';
import {
  useTrashAndHistoryStore,
  type TrashedNote,
  pruneExpiredTrash,
} from '../../features/history/trashAndHistoryStore';

interface TrashModalProps {
  open: boolean;
  vaultId: string;
  onClose: () => void;
  onRestore: (item: TrashedNote) => Promise<void>;
}

export function TrashModal({ open, vaultId, onClose, onRestore }: TrashModalProps) {
  if (!open) return null;
  return <TrashContents key={vaultId} vaultId={vaultId} onClose={onClose} onRestore={onRestore} />;
}

function TrashContents({ vaultId, onClose, onRestore }: Omit<TrashModalProps, 'open'>) {
  const trash = useTrashAndHistoryStore(state => state.trash);
  const removeFromTrash = useTrashAndHistoryStore(state => state.removeFromTrash);
  const emptyTrash = useTrashAndHistoryStore(state => state.emptyTrash);
  const [query, setQuery] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const { titleId, dialogProps } = useModalFocus(true, onClose);
  const [error, setError] = useState<string | null>(null);
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pruneExpiredTrash(trash)
      .filter((item) => item.vaultId === vaultId)
      .filter((item) => !q || item.title.toLowerCase().includes(q));
  }, [query, trash, vaultId]);

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        {...dialogProps}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-[var(--text-secondary)]" />
            <h2 id={titleId} className="text-sm font-semibold text-[var(--text-primary)]">
              휴지통 (최대 30일 · Vault별 최근 100개)
            </h2>
          </div>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-[var(--border-hairline)] px-4 py-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              aria-label="삭제된 노트 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="삭제된 노트 검색..."
              className="flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
            />
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto p-3">
          {error && <p role="alert" className="p-2 text-xs text-[var(--danger-fg)]">{error}</p>}
          {items.length === 0 ? (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">
              휴지통이 비어 있습니다.
            </p>
          ) : (
            <div className="space-y-1.5">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {item.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                      {item.folderPath || '(루트)'} ·{' '}
                      {new Date(item.deletedAt).toLocaleString('ko-KR')}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={restoringId !== null}
                      onClick={async () => {
                        setError(null);
                        setRestoringId(item.id);
                        try {
                          await onRestore(item);
                          removeFromTrash(item.id);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : '복원하지 못했습니다.');
                        } finally {
                          setRestoringId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft-hover)] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>복원</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromTrash(item.id)}
                      className="rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--danger-fg)]"
                      title="영구 삭제"
                    >
                      삭제
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-5 py-3">
          {items.length > 0 ? (
            <button
              type="button"
              onClick={() => emptyTrash(vaultId)}
              className="text-xs font-medium text-[var(--danger-fg)] hover:underline"
            >
              휴지통 비우기
            </button>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">
              삭제된 노트는 30일 후 자동 정리됩니다.
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
