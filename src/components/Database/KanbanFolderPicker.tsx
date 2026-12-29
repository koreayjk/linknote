import { createPortal } from 'react-dom';
import { Folder } from 'lucide-react';
import { useModalFocus } from '../Modals/useModalFocus';
import type { NoteStatus } from '../../features/database/frontmatterProps';

interface KanbanFolderPickerProps {
  status: NoteStatus;
  destinations: (string | null)[];
  busy: boolean;
  error: string;
  onChoose: (folder: string | null) => void;
  onClose: () => void;
}

export function KanbanFolderPicker({ status, destinations, busy, error, onChoose, onClose }: KanbanFolderPickerProps) {
  const close = () => { if (!busy) onClose(); };
  const { titleId, dialogProps } = useModalFocus(true, close);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4" onMouseDown={close}>
      <div {...dialogProps} onMouseDown={event => event.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-xl">
        <h2 id={titleId} className="text-sm font-semibold">저장할 폴더 선택</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">새 노트 상태 · {status}</p>
        <ul className="my-3 max-h-[50vh] space-y-1 overflow-y-auto">
          {destinations.map(folder => (
            <li key={folder ?? ''}>
              <button type="button" disabled={busy} onClick={() => onChoose(folder)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50">
                <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-all">{folder ?? '최상위 폴더'}</span>
              </button>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-2 text-xs text-[var(--danger-fg)]">{error}</p>}
        <div className="mt-4 flex justify-end">
          <button type="button" disabled={busy} onClick={close}
            className="rounded-md border border-[var(--border-hairline)] px-3 py-1.5 text-xs disabled:opacity-50">취소</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
