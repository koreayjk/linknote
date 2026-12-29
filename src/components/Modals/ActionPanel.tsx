import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useVisualViewport } from '../../lib/useVisualViewport';
import { useModalFocus } from './useModalFocus';

export function ActionPanel({ title, children, onClose, className = '' }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const [inputFocused, setInputFocused] = useState(false);
  const keyboard = useVisualViewport(inputFocused);
  const { titleId, dialogProps } = useModalFocus(true, onClose);
  return createPortal(
    <div className="linknote-action-overlay fixed inset-0 z-[60] flex items-end justify-center bg-[var(--scrim)] md:items-center md:p-4"
      style={keyboard ? { bottom: keyboard.bottom } : undefined} onMouseDown={onClose}>
      <div {...dialogProps} onMouseDown={event => event.stopPropagation()}
        style={keyboard ? { maxHeight: keyboard.height } : undefined}
        onFocusCapture={event => setInputFocused((event.target as HTMLElement).matches('input:not([type=button]),textarea'))}
        onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setInputFocused(false); }}
        className={`linknote-action-panel w-full overflow-y-auto rounded-t-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-xl md:max-w-sm md:rounded-xl ${className}`}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id={titleId} className="min-w-0 truncate text-sm font-semibold">{title}</h2>
          <button type="button" aria-label="닫기" onClick={onClose} className="touch-target rounded-md hover:bg-[var(--bg-subtle)]">
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>, document.body,
  );
}

export function PanelAction({ children, onClick, disabled, destructive }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--bg-subtle)] disabled:opacity-45 ${destructive ? 'text-[var(--danger-fg)]' : ''}`}>
      {children}
    </button>
  );
}
