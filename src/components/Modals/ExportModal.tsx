import { useState } from 'react';
import {
  Download,
  FileCode2,
  FileImage,
  FileText,
  Presentation,
  X,
} from 'lucide-react';
import {
  exportNoteAsImage,
  exportNoteAsMarkdown,
  exportNoteAsPdf,
  exportNoteAsPptx,
} from '../../features/export/noteExporter';
import type { NoteDocument } from '../../types';

interface ExportModalProps {
  open: boolean;
  note: NoteDocument | null;
  onClose: () => void;
}

export function ExportModal({ open, note, onClose }: ExportModalProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!open || !note) return null;

  const runExport = async (key: string, label: string, fn: () => Promise<void> | void) => {
    setBusy(key);
    setNotice(null);
    try {
      await fn();
      setNotice(`${label} 내보내기가 완료되었습니다.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '내보내기 중 오류가 발생했습니다.');
    } finally {
      setBusy(null);
    }
  };

  const options = [
    {
      key: 'pdf',
      label: 'PDF 문서 (.pdf)',
      desc: '깔끔한 인쇄용 레이아웃으로 PDF 저장',
      Icon: FileText,
      action: () => exportNoteAsPdf(note),
    },
    {
      key: 'pptx',
      label: '파워포인트 (.pptx)',
      desc: '제목/소제목 기준으로 슬라이드 자동 생성',
      Icon: Presentation,
      action: () => exportNoteAsPptx(note),
    },
    {
      key: 'png',
      label: 'PNG 이미지 (.png)',
      desc: '고화질 문서 카드로 저장 (단톡방 공유용)',
      Icon: FileImage,
      action: () => exportNoteAsImage(note, 'png'),
    },
    {
      key: 'jpeg',
      label: 'JPEG 이미지 (.jpg)',
      desc: '가벼운 용량의 이미지로 저장',
      Icon: FileImage,
      action: () => exportNoteAsImage(note, 'jpeg'),
    },
    {
      key: 'md',
      label: '마크다운 원본 (.md)',
      desc: '표준 Markdown 텍스트 파일 그대로 다운로드',
      Icon: FileCode2,
      action: () => exportNoteAsMarkdown(note),
    },
  ];

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              내보내기 · {note.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2">
          {options.map(({ key, label, desc, Icon, action }) => (
            <button
              key={key}
              type="button"
              disabled={busy !== null}
              onClick={() => void runExport(key, label, action)}
              className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-sidebar)] disabled:opacity-50"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--accent)]">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">{label}</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">{desc}</div>
                </div>
              </div>
              <span className="text-[11px] font-medium text-[var(--accent)]">
                {busy === key ? '생성 중...' : '저장'}
              </span>
            </button>
          ))}
        </div>

        {notice && (
          <div className="mt-3 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent)]">
            {notice}
          </div>
        )}
      </div>
    </div>
  );
}
