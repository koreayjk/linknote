import { useRef, useState } from 'react';
import { FileText, Lock, Trash2 } from 'lucide-react';
import type { NoteDocument } from '../../types';

interface SwipeableNoteItemProps {
  note: NoteDocument;
  isActive: boolean;
  isLocalOnly?: boolean;
  onSelect: () => void;
  onDelete: () => void;
}

const REVEAL_WIDTH = 68;
const FULL_SWIPE_DELETE = 135;

export function SwipeableNoteItem({
  note,
  isActive,
  isLocalOnly = false,
  onSelect,
  onDelete,
}: SwipeableNoteItemProps) {
  const [offsetX, setOffsetX] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const [dragging, setDragging] = useState(false);
  const touchRef = useRef<{
    startX: number;
    startY: number;
    baseOffset: number;
    lockedAxis: 'none' | 'x' | 'y';
  }>({ startX: 0, startY: 0, baseOffset: 0, lockedAxis: 'none' });

  const handleTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    touchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      baseOffset: offsetX,
      lockedAxis: 'none',
    };
    setSwiping(true);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - touchRef.current.startX;
    const dy = t.clientY - touchRef.current.startY;

    if (touchRef.current.lockedAxis === 'none') {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      touchRef.current.lockedAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (touchRef.current.lockedAxis !== 'x') return;

    const raw = touchRef.current.baseOffset + dx;
    const clamped = Math.max(-FULL_SWIPE_DELETE - 16, Math.min(0, raw));
    setOffsetX(clamped);
  };

  const handleTouchEnd = () => {
    setSwiping(false);
    if (touchRef.current.lockedAxis !== 'x') return;

    if (offsetX <= -FULL_SWIPE_DELETE) {
      setOffsetX(0);
      onDelete();
    } else if (offsetX <= -REVEAL_WIDTH / 2) {
      setOffsetX(-REVEAL_WIDTH);
    } else {
      setOffsetX(0);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-md">
      {/* Touch swipe-revealed Apple Notes style red delete action */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOffsetX(0);
          onDelete();
        }}
        style={{
          backgroundColor: 'var(--danger-fg)',
          width: `${Math.max(REVEAL_WIDTH, Math.abs(offsetX))}px`,
        }}
        className={`absolute inset-y-0 right-0 flex items-center justify-center gap-1 text-[11px] font-medium text-white ${
          offsetX < -4 ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
        aria-label="휴지통으로 이동"
      >
        <Trash2 className="h-3.5 w-3.5" />
        <span>삭제</span>
      </button>

      {/* Foreground row */}
      <div
        draggable
        onDragStart={(e) => {
          setDragging(true);
          e.dataTransfer.setData('application/x-linknote-note-id', note.id);
          e.dataTransfer.setData('text/plain', note.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => setDragging(false)}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          transform: `translateX(${offsetX}px)`,
          transition: swiping ? 'none' : 'transform 160ms ease-out',
        }}
        className={`group relative flex w-full cursor-grab items-center gap-1 rounded-md pr-1 transition-colors active:cursor-grabbing ${
          dragging ? 'opacity-50' : ''
        } ${
          isActive
            ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
            : 'bg-[var(--bg-sidebar)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            if (offsetX < -4) {
              setOffsetX(0);
              return;
            }
            onSelect();
          }}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs"
        >
          <FileText
            className={`h-3.5 w-3.5 shrink-0 ${
              isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
            }`}
          />
          <span className="truncate">{note.title}</span>
          {isLocalOnly && (
            <span title="이 기기에만 보관 (동기화 제외)" className="shrink-0 text-[var(--text-muted)]">
              <Lock className="h-3 w-3" />
            </span>
          )}
        </button>

        {/* Desktop hover trash button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="shrink-0 rounded p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-active)] hover:text-[var(--danger-fg)] group-hover:opacity-100"
          title="휴지통으로 이동 (최대 30일 · Vault별 최근 100개)"
          aria-label={`${note.title} 삭제`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
