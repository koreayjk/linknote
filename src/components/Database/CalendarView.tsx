import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { NoteMetadataRecord } from '../../features/database/frontmatterProps';

interface CalendarViewProps {
  records: NoteMetadataRecord[];
  onSelectNote: (noteId: string) => void;
  onCreateNoteForDate: (dueDate: string) => void;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function CalendarView({
  records,
  onSelectNote,
  onCreateNoteForDate,
}: CalendarViewProps) {
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth());

  const byDate = useMemo(() => {
    const map = new Map<string, NoteMetadataRecord[]>();
    for (const rec of records) {
      if (!rec.dueDate) continue;
      const list = map.get(rec.dueDate) ?? [];
      list.push(rec);
      map.set(rec.dueDate, list);
    }
    return map;
  }, [records]);

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDay; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  const prevMonth = () => {
    if (month === 0) {
      setYear((y) => y - 1);
      setMonth(11);
    } else {
      setMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (month === 11) {
      setYear((y) => y + 1);
      setMonth(0);
    } else {
      setMonth((m) => m + 1);
    }
  };

  return (
    <div className="flex flex-1 flex-col overflow-auto bg-[var(--bg-canvas)] min-h-0 px-3 py-4 sm:px-6 sm:py-6">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
            {year}년 {month + 1}월
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            노트의 마감일(`due_date`) 속성을 기준으로 일정을 표시합니다.
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="이전 달"
            onClick={prevMonth}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setYear(today.getFullYear());
              setMonth(today.getMonth());
            }}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            오늘
          </button>
          <button
            type="button"
            aria-label="다음 달"
            onClick={nextMonth}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="grid min-w-[460px] shrink-0 grid-cols-7 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        {['일', '월', '화', '수', '목', '금', '토'].map((w) => (
          <div
            key={w}
            className="border-b border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-2 py-2 text-center text-[11px] font-semibold text-[var(--text-muted)] last:border-r-0"
          >
            {w}
          </div>
        ))}

        {cells.map((day, idx) => {
          const isLastCol = idx % 7 === 6;
          if (day === null) {
            return (
              <div
                key={`empty-${idx}`}
                className={`min-h-28 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/50 ${
                  isLastCol ? '' : 'border-r'
                }`}
              />
            );
          }

          const dateStr = `${year}-${pad2(month + 1)}-${pad2(day)}`;
          const isToday = dateStr === todayStr;
          const items = byDate.get(dateStr) ?? [];

          return (
            <div
              key={dateStr}
              className={`folder-row flex min-h-28 flex-col border-b border-[var(--border-hairline)] p-2 transition-colors hover:bg-[var(--bg-sidebar)]/60 ${
                isLastCol ? '' : 'border-r'
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span
                  className={
                    isToday
                      ? 'flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] font-semibold text-white'
                      : 'px-1 font-medium text-[var(--text-secondary)]'
                  }
                >
                  {day}
                </span>
                <button
                  type="button"
                  onClick={() => onCreateNoteForDate(dateStr)}
                  className="folder-menu-trigger rounded p-0.5 text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--accent)]"
                  aria-label={`${dateStr} 새 노트`}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="space-y-1">
                {items.map((rec) => (
                  <button
                    key={rec.noteId}
                    type="button"
                    onClick={() => onSelectNote(rec.noteId)}
                    className="block w-full truncate rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-left text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft-hover)]"
                  >
                    {rec.title}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
