import { useState } from 'react';
import { Calendar, FileText, Plus, User } from 'lucide-react';
import {
  NOTE_STATUSES,
  type NoteMetadataRecord,
  type NoteStatus,
} from '../../features/database/frontmatterProps';
import { KanbanFolderPicker } from './KanbanFolderPicker';

interface KanbanViewProps {
  records: NoteMetadataRecord[];
  selectedFolder: string | null;
  destinations: (string | null)[];
  onCreateNote: (status: NoteStatus, folder: string | null) => Promise<void>;
  onSelectNote: (noteId: string) => void;
  onUpdateStatus: (noteId: string, status: NoteStatus) => void;
}

const COL_BADGE_STYLE: Record<NoteStatus, React.CSSProperties> = {
  대기: {
    backgroundColor: 'var(--status-wait-bg)',
    color: 'var(--status-wait-fg)',
    borderColor: 'var(--status-wait-border)',
  },
  진행중: {
    backgroundColor: 'var(--status-prog-bg)',
    color: 'var(--status-prog-fg)',
    borderColor: 'var(--status-prog-border)',
  },
  완료: {
    backgroundColor: 'var(--status-done-bg)',
    color: 'var(--status-done-fg)',
    borderColor: 'var(--status-done-border)',
  },
};

export function KanbanView({
  records,
  selectedFolder,
  destinations,
  onCreateNote,
  onSelectNote,
  onUpdateStatus,
}: KanbanViewProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoverCol, setHoverCol] = useState<NoteStatus | null>(null);

  const [pickerStatus, setPickerStatus] = useState<NoteStatus | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const canCreate = selectedFolder === null ? destinations.length > 0 : destinations.includes(selectedFolder);

  async function create(status: NoteStatus, folder: string | null) {
    if (creating || !destinations.includes(folder)) return;
    setCreating(true);
    setCreateError('');
    try {
      await onCreateNote(status, folder);
      setPickerStatus(null);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : '새 노트를 만들지 못했습니다.');
    } finally {
      setCreating(false);
    }
  }

  function startCreate(status: NoteStatus) {
    setCreateError('');
    if (selectedFolder === null) setPickerStatus(status);
    else void create(status, selectedFolder);
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden bg-[var(--bg-canvas)] px-3 py-4 sm:px-6 sm:py-6">
      <div className="mb-5">
        <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
          칸반 보드 · {selectedFolder ? selectedFolder : '전체 폴더'}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          카드를 드래그하면 해당 노트의 상태가 로컬 `.md`와 동기화 세션에 즉시 반영됩니다.
        </p>
        {!pickerStatus && createError && <p role="alert" className="mt-2 text-xs text-[var(--danger-fg)]">{createError}</p>}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[repeat(3,minmax(12rem,1fr))] gap-2 overflow-x-auto sm:gap-4">
        {NOTE_STATUSES.map((status) => {
          const colItems = records.filter((r) => r.status === status);
          const isOver = hoverCol === status;

          return (
            <div
              key={status}
              onDragOver={(e) => {
                e.preventDefault();
                setHoverCol(status);
              }}
              onDragLeave={() => setHoverCol(null)}
              onDrop={(e) => {
                e.preventDefault();
                setHoverCol(null);
                const id = e.dataTransfer.getData('text/plain') || draggingId;
                if (id) onUpdateStatus(id, status);
                setDraggingId(null);
              }}
              className={`flex flex-col overflow-hidden rounded-xl border p-3 transition-colors ${
                isOver
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-sidebar)]'
              }`}
            >
              <div className="mb-3 flex items-center justify-between px-1">
                <div className="flex items-center gap-1.5">
                  <span
                    style={COL_BADGE_STYLE[status]}
                    className="inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold"
                  >
                    {status}
                  </span>
                  <button type="button" disabled={!canCreate || creating}
                    aria-label={`${status} 상태로 새 노트 만들기`}
                    title={canCreate ? `${status} 상태로 새 노트 만들기` : '새 노트를 만들 수 있는 폴더를 선택해 주세요'}
                    onClick={() => startCreate(status)}
                    className="rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--accent)] disabled:opacity-40">
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  {colItems.length}
                </span>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto pr-0.5">
                {colItems.map((item) => (
                  <div
                    key={item.noteId}
                    draggable
                    onDragStart={(e) => {
                      setDraggingId(item.noteId);
                      e.dataTransfer.setData('text/plain', item.noteId);
                    }}
                    onDragEnd={() => {
                      setDraggingId(null);
                      setHoverCol(null);
                    }}
                    className="cursor-grab rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 transition-colors hover:border-[var(--border-strong)] active:cursor-grabbing"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectNote(item.noteId)}
                      className="flex w-full items-start gap-2 text-left text-[13px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span className="line-clamp-2">{item.title}</span>
                    </button>

                    {(item.dueDate || item.assignee) && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                        {item.dueDate && (
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3 w-3 text-[var(--text-muted)]" />
                            {item.dueDate}
                          </span>
                        )}
                        {item.assignee && (
                          <span className="inline-flex items-center gap-1">
                            <User className="h-3 w-3 text-[var(--text-muted)]" />
                            {item.assignee}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-3 flex items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2">
                      {NOTE_STATUSES.filter((s) => s !== status).map((next) => (
                        <button
                          key={next}
                          type="button"
                          onClick={() => onUpdateStatus(item.noteId, next)}
                          className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                        >
                          → {next}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {pickerStatus && (
        <KanbanFolderPicker
          status={pickerStatus}
          destinations={destinations}
          busy={creating}
          error={createError}
          onChoose={folder => void create(pickerStatus, folder)}
          onClose={() => setPickerStatus(null)}
        />
      )}
    </div>
  );
}
