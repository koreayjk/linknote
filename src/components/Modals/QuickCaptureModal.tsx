import { useEffect, useRef, useState } from 'react';
import { Zap, X } from 'lucide-react';

interface QuickCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (title: string, body: string, tags: string[]) => Promise<void>;
}

export function QuickCaptureModal({ open, onClose, onCapture }: QuickCaptureModalProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setTitle('');
      setBody('');
      setTagsRaw('');
      window.setTimeout(() => bodyRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    if (!body.trim() && !title.trim()) return;
    const tags = tagsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(
      2,
      '0'
    )}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(
      2,
      '0'
    )}${String(now.getMinutes()).padStart(2, '0')}`;
    const finalTitle = title.trim() || `빠른메모-${stamp}`;
    await onCapture(finalTitle, body.trim(), tags);
    onClose();
  };

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-start justify-center pt-24"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-lg rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Zap className="h-4 w-4 text-[var(--accent)]" />
            <span>빠른 메모</span>
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[var(--text-muted)]">
              Inbox/
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="제목 (비워두면 날짜/시간으로 자동 생성)"
          className="mb-2.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />

        <textarea
          ref={bodyRef}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void submit();
            } else if (e.key === 'Escape') {
              onClose();
            }
          }}
          rows={5}
          placeholder="생각이나 회의 메모, 아이디어를 바로 적으세요... (⌘↵ 저장)"
          className="mb-2.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />

        <input
          value={tagsRaw}
          onChange={(e) => setTagsRaw(e.target.value)}
          placeholder="태그 (쉼표 구분, 예: 업무, 아이디어)"
          className="mb-4 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />

        <div className="flex items-center justify-between">
          <span className="font-mono text-[11px] text-[var(--text-muted)]">⌘↵ 저장 · ESC 취소</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              취소
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              Inbox에 저장
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
