import { createPortal } from 'react-dom';
import { CheckSquare, Link2, Paperclip, Plus, Quote } from 'lucide-react';

export function KeyboardToolbar({ bottom, onBlocks, onLink, onChecklist, onQuote, onAttachment }: {
  bottom: number;
  onBlocks: () => void;
  onLink: () => void;
  onChecklist: () => void;
  onQuote: () => void;
  onAttachment: () => void;
}) {
  const commands = [
    { label: '블록', Icon: Plus, run: onBlocks },
    { label: '노트 연결', Icon: Link2, run: onLink },
    { label: '체크리스트', Icon: CheckSquare, run: onChecklist },
    { label: '인용', Icon: Quote, run: onQuote },
    { label: '첨부', Icon: Paperclip, run: onAttachment },
  ];
  return createPortal(
    <div role="toolbar" aria-label="키보드 편집 도구"
      style={{ bottom, paddingInline: 'max(0.25rem, env(safe-area-inset-left)) max(0.25rem, env(safe-area-inset-right))' }}
      className="fixed inset-x-0 z-30 flex h-12 items-center gap-1 overflow-x-auto overscroll-x-contain border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-lg">
      {commands.map(({ label, Icon, run }) => (
        <button key={label} type="button" onMouseDown={event => event.preventDefault()} onClick={run}
          className="flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
          <Icon aria-hidden="true" className="size-4" />{label}
        </button>
      ))}
    </div>, document.body,
  );
}
