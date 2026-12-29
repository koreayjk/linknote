import { useModalFocus } from './useModalFocus';
import { useEffect, useState } from 'react';
import { Check, Copy, Share2, X } from 'lucide-react';
import { useFolderSyncStore } from '../../features/sync/folderSyncStore';
import type { NoteDocument } from '../../types';

interface SharePublishModalProps {
  open: boolean;
  note: NoteDocument | null;
  onClose: () => void;
}

export function SharePublishModal({ open, note, onClose }: SharePublishModalProps) {
  if (!open || !note) return null;
  return <ShareForm key={note.id} note={note} onClose={onClose} />;
}

function ShareForm({ note, onClose }: { note: NoteDocument; onClose: () => void }) {
  const { titleId, dialogProps } = useModalFocus(true, onClose);
  const {
    serverUrl,
    authToken,
    defaultSpaceId,
    personalSpaceId,
  } = useFolderSyncStore();
  const [slug, setSlug] = useState('');
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const publishToWorker = async () => {
    setError(null);
    const targetSpace = personalSpaceId || defaultSpaceId;
    const chosenSlug =
      slug.trim() || `${targetSpace}-${note.id}`.replace(/[^a-zA-Z0-9_-]/g, '-');

    setPublishing(true);
    try {
      const token = authToken.trim();
      if (!token) {
        setError('먼저 좌측 하단의 "로그인 · 그룹 초대"에서 로그인해 주세요.');
        return;
      }

      const base = serverUrl.trim().replace(/\/+$/, '');
      const res = await fetch(
        `${base}/spaces/${encodeURIComponent(targetSpace)}/publish`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            docId: note.id,
            slug: chosenSlug,
            title: note.title,
            markdown: note.content,
          }),
        }
      );
      if (!res.ok) throw new Error(`게시 실패 (${res.status})`);
      const data = (await res.json()) as { url: string };
      setPublishedUrl(`${base}${data.url}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '게시 중 오류가 발생했습니다.');
    } finally {
      setPublishing(false);
    }
  };

  const copyLink = async () => {
    if (!publishedUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(publishedUrl);
      setCopied(true);
    } catch {
      setError('링크를 복사하지 못했습니다.');
    }
  };

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        {...dialogProps}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Share2 className="h-4 w-4 text-[var(--accent)]" />
            <h2 id={titleId} className="text-sm font-semibold text-[var(--text-primary)]">
              읽기 전용 웹 공유 · {note.title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
          앱 설치 없이 외부 사람들도 브라우저에서 바로 열람할 수 있는 읽기 전용 웹 페이지를 발행합니다.
        </p>

        <label className="mb-3.5 block text-xs">
          <span className="text-[var(--text-secondary)]">페이지 슬러그 (영문/숫자/-/_)</span>
          <input
            value={slug}
            disabled={publishing}
            onChange={(e) => {
              setSlug(e.target.value);
              setPublishedUrl(null);
              setCopied(false);
            }}
            placeholder={`${defaultSpaceId}-${note.id}`}
            className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        </label>

        {error && (
          <div
            style={{
              backgroundColor: 'var(--warning-bg)',
              color: 'var(--warning-fg)',
              borderColor: 'var(--warning-border)',
            }}
            className="mb-3 rounded-lg border p-2.5 text-xs"
          >
            {error}
          </div>
        )}

        {publishedUrl && (
          <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs text-[var(--text-primary)]">
            <a
              href={publishedUrl}
              target="_blank"
              rel="noreferrer"
              className="truncate font-mono text-[11px] text-[var(--accent)] underline underline-offset-2 hover:opacity-80"
            >
              {publishedUrl}
            </a>
            <button
              type="button"
              onClick={() => void copyLink()}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft-hover)]"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? '복사됨' : '복사'}</span>
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            닫기
          </button>
          <button
            type="button"
            disabled={publishing}
            onClick={() => void publishToWorker()}
            className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {publishing ? '게시 중...' : '웹 페이지 발행'}
          </button>
        </div>
      </div>
    </div>
  );
}
