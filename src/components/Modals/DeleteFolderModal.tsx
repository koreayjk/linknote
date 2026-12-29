import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from './useModalFocus';

interface DeleteFolderModalProps {
  folder: string;
  noteCount: number;
  subfolderCount: number;
  onDelete: () => Promise<void>;
  onClose: () => void;
}

export function DeleteFolderModal({ folder, noteCount, subfolderCount, onDelete, onClose }: DeleteFolderModalProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!busy) onClose(); };
  const { titleId, dialogProps } = useModalFocus(true, close);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onDelete();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '폴더를 삭제하지 못했습니다.');
      setBusy(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4" onMouseDown={close}>
      <div {...dialogProps} onMouseDown={event => event.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5 shadow-xl">
        <h2 id={titleId} className="text-sm font-semibold">폴더를 삭제할까요?</h2>
        <p className="mt-2 break-all text-sm">{folder}</p>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          하위 폴더 {subfolderCount}개가 목록에서 제거됩니다. 노트 {noteCount}개는 휴지통에 보관됩니다.
        </p>
        {error && <p role="alert" className="mt-3 text-xs text-[var(--danger-fg)]">{error}</p>}
        <div className="mt-5 flex justify-end gap-2 text-xs">
          <button type="button" disabled={busy} onClick={close}
            className="rounded-md border border-[var(--border-hairline)] px-3 py-1.5 disabled:opacity-50">
            취소
          </button>
          <button type="button" disabled={busy} onClick={() => void confirm()}
            className="rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-1.5 font-medium text-[var(--danger-fg)] disabled:opacity-50">
            {busy ? '삭제 중…' : '폴더 삭제'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
