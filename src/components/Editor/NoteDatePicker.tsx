import { useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const dateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const fromKey = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12);
  return dateKey(date) === value ? date : new Date();
};
const moveDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];

export function NoteDatePicker({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const today = dateKey(new Date());
  const [cursor, setCursor] = useState(() => fromKey(value ?? today));
  const grid = useRef<HTMLDivElement>(null);
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1, 12);
  const start = moveDays(first, -first.getDay());
  const days = Array.from({ length: 42 }, (_, index) => moveDays(start, index));

  function moveMonth(delta: number) {
    setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1, 12));
  }

  function onDayKey(event: KeyboardEvent<HTMLButtonElement>, date: Date) {
    const offsets: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -date.getDay(), End: 6 - date.getDay(),
    };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    const next = moveDays(date, offsets[event.key]);
    setCursor(next);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-date="${dateKey(next)}"]`)?.focus());
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="이전 달" onClick={() => moveMonth(-1)} className="touch-target rounded-md hover:bg-[var(--bg-subtle)]">
          <ChevronLeft aria-hidden="true" className="size-4" />
        </button>
        <span aria-live="polite" className="text-sm font-semibold">{cursor.getFullYear()}년 {cursor.getMonth() + 1}월</span>
        <button type="button" aria-label="다음 달" onClick={() => moveMonth(1)} className="touch-target rounded-md hover:bg-[var(--bg-subtle)]">
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px] text-[var(--text-muted)]" aria-hidden="true">
        {weekdays.map(day => <span key={day}>{day}</span>)}
      </div>
      <div ref={grid} role="group" aria-label="마감일 선택" className="grid grid-cols-7 gap-y-0.5">
        {days.map(date => {
          const key = dateKey(date);
          return (
            <button key={key} data-date={key} type="button" aria-label={key} aria-pressed={value === key}
              aria-current={key === today ? 'date' : undefined} tabIndex={key === dateKey(cursor) ? 0 : -1}
              onClick={() => onChange(key)} onKeyDown={event => onDayKey(event, date)}
              className={`min-h-10 rounded-md text-xs focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                value === key ? 'bg-[var(--accent)] font-semibold text-white'
                  : date.getMonth() === cursor.getMonth() ? 'hover:bg-[var(--accent-soft)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}>
              {date.getDate()}
            </button>
          );
        })}
      </div>
      <div className="flex justify-between text-xs">
        <button type="button" className="min-h-11 px-2 text-[var(--accent)]" onClick={() => onChange(today)}>오늘</button>
        {value && <button type="button" className="min-h-11 px-2 text-[var(--text-secondary)]" onClick={() => onChange(null)}>마감일 지우기</button>}
      </div>
    </div>
  );
}
