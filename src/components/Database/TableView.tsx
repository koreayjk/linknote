import { useEffect, useState } from 'react';
import { Calendar, FileText, Plus, X } from 'lucide-react';
import {
  NOTE_STATUSES,
  type NoteMetadataRecord,
  type NoteStatus,
} from '../../features/database/frontmatterProps';
import { ActionPanel } from '../Modals/ActionPanel';
import { NoteDatePicker } from '../Editor/NoteDatePicker';

interface TableViewProps {
  records: NoteMetadataRecord[];
  selectedFolder: string | null;
  onSelectNote: (noteId: string) => void;
  onUpdateMetadata: (
    noteId: string,
    patch: Partial<Pick<NoteMetadataRecord, 'status' | 'dueDate' | 'assignee' | 'tags'>>
  ) => void;
  onCreateInFolder: () => void;
}

const STATUS_STYLE: Record<NoteStatus, React.CSSProperties> = {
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

function AssigneeCell({
  value,
  onCommit,
}: {
  value: string | null;
  onCommit: (next: string | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? '');

  useEffect(() => {
    setDraft(value ?? '');
  }, [value]);

  const commit = () => {
    const normalized = draft.trim() || null;
    if (normalized !== (value ?? null)) {
      onCommit(normalized);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {draft.trim() && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent)]">
          {draft.trim().slice(0, 1)}
        </span>
      )}
      <input
        type="text"
        value={draft}
        placeholder="담당자 입력"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.currentTarget.blur();
          }
        }}
        className="w-24 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] hover:border-[var(--border-hairline)] focus:border-[var(--accent)] focus:bg-[var(--bg-subtle)] focus:outline-none"
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            setDraft('');
            onCommit(null);
          }}
          className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          title="담당자 삭제"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

export function TableView({
  records,
  selectedFolder,
  onSelectNote,
  onUpdateMetadata,
  onCreateInFolder,
}: TableViewProps) {
  const [dateNoteId, setDateNoteId] = useState<string | null>(null);
  const dateNote = records.find(record => record.noteId === dateNoteId);
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] px-3 py-4 sm:px-6 sm:py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
              {selectedFolder ? selectedFolder : '전체 노트'}
            </h2>
            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
              {records.length}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            `.md` 파일의 속성을 SQLite 캐시에서 즉시 조회하고 편집합니다.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateInFolder}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>새 항목</span>
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        <table className="w-full min-w-[620px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] text-[11px] font-semibold text-[var(--text-muted)]">
              <th className="px-4 py-2.5">제목</th>
              <th className="px-3 py-2.5">폴더</th>
              <th className="px-3 py-2.5">상태</th>
              <th className="px-3 py-2.5">마감일</th>
              <th className="px-3 py-2.5">담당자</th>
              <th className="px-3 py-2.5">태그</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {records.map((rec) => (
              <tr
                key={rec.noteId}
                className="transition-colors hover:bg-[var(--bg-sidebar)]"
              >
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectNote(rec.noteId)}
                    className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <span>{rec.title}</span>
                  </button>
                </td>
                <td className="px-3 py-2.5 text-[var(--text-secondary)]">
                  {rec.folderPath || '(루트)'}
                </td>
                <td className="px-3 py-2.5">
                  <select
                    value={rec.status}
                    onChange={(e) =>
                      onUpdateMetadata(rec.noteId, {
                        status: e.target.value as NoteStatus,
                      })
                    }
                    style={STATUS_STYLE[rec.status]}
                    className="cursor-pointer rounded-md border px-2 py-0.5 text-xs font-medium focus:outline-none"
                  >
                    {NOTE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2.5">
                  <button type="button" aria-label={`${rec.title} 마감일 편집`} onClick={() => setDateNoteId(rec.noteId)}
                    className="flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs hover:bg-[var(--bg-subtle)]">
                    <Calendar aria-hidden="true" className="size-3.5 shrink-0" /> {rec.dueDate ?? '마감일'}
                  </button>
                </td>
                <td className="px-3 py-2.5">
                  <AssigneeCell
                    value={rec.assignee}
                    onCommit={(assignee) => onUpdateMetadata(rec.noteId, { assignee })}
                  />
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {rec.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dateNote && (
        <ActionPanel title="마감일 선택" onClose={() => setDateNoteId(null)}>
          <NoteDatePicker value={dateNote.dueDate} onChange={dueDate => {
            onUpdateMetadata(dateNote.noteId, { dueDate });
            setDateNoteId(null);
          }} />
        </ActionPanel>
      )}
    </div>
  );
}
