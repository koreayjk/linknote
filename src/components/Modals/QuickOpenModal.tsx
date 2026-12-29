import { useModalFocus } from './useModalFocus';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FilePlus2, FileText, Search, X } from 'lucide-react';
import { vaultAdapter } from '../../lib/vaultAdapter';
import type { NoteDocument, SearchResult } from '../../types';

const PAGE_SIZE = 20;
const DEBOUNCE_MS = 150;

interface QuickOpenModalProps {
  open: boolean;
  notes: NoteDocument[];
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
  onCreateNote: (title: string) => void;
}

export function QuickOpenModal({
  open,
  notes,
  onClose,
  onSelectNote,
  onCreateNote,
}: QuickOpenModalProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const { titleId, dialogProps } = useModalFocus(open, onClose);
  const requestIdRef = useRef(0);
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const search = useCallback(async (after?: SearchResult) => {
    if (busy.current || !query.trim()) return;
    const reqId = requestIdRef.current;
    busy.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const found = await vaultAdapter.searchNotes(query, notes, {
        limit: PAGE_SIZE + 1, after,
      });
      if (requestIdRef.current !== reqId) return;
      setHasMore(found.length > PAGE_SIZE);
      const page = found.slice(0, PAGE_SIZE);
      setResults((prev) => after ? [...prev, ...page] : page);
    } catch {
      if (requestIdRef.current === reqId) setFailed(true);
    } finally {
      if (requestIdRef.current === reqId) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [query, notes]);

  useEffect(() => {
    if (!open) return;
    setHasMore(false);
    setSelectedIndex(0);
    setFailed(false);
    setLoading(Boolean(query.trim()));
    if (!query.trim()) {
      setResults(
        notes.slice(0, 8).map((n) => ({
          noteId: n.id,
          title: n.title,
          filePath: n.filePath,
          snippet: n.content.slice(0, 72).replace(/\s+/g, ' '),
          rank: 1,
        }))
      );
      return;
    }
    setResults([]);
    const timer = window.setTimeout(() => void search(), DEBOUNCE_MS);
    return () => {
      ++requestIdRef.current;
      busy.current = false;
      window.clearTimeout(timer);
    };
  }, [open, query, notes, search]);

  if (!open) return null;

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-start justify-center pt-24"
      onMouseDown={onClose}
    >
      <div
        {...dialogProps}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="sr-only">노트 빠른 검색</h2>
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--text-muted)]" />
          <input
            aria-label="노트 제목이나 본문 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(i + 1, Math.max(0, results.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const picked = results[selectedIndex];
                if (picked) {
                  onSelectNote(picked.noteId);
                  onClose();
                } else if (query.trim() && !loading && !failed) {
                  onCreateNote(query.trim());
                  onClose();
                }
              }
            }}
            placeholder="노트 제목이나 본문 검색..."
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
          />
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {results.map((item, idx) => (
            <button
              key={item.noteId}
              type="button"
              onMouseEnter={() => setSelectedIndex(idx)}
              onClick={() => {
                onSelectNote(item.noteId);
                onClose();
              }}
              className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                idx === selectedIndex
                  ? 'bg-[var(--bg-active)]'
                  : 'hover:bg-[var(--bg-subtle)]'
              }`}
            >
              <FileText
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  idx === selectedIndex ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-[var(--text-primary)]">
                  {item.title}
                </div>
                <div className="truncate text-xs text-[var(--text-secondary)]">
                  {item.snippet}
                </div>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                {item.filePath}
              </span>
            </button>
          ))}

          {failed && <p role="alert" className="p-2 text-xs text-[var(--danger-fg)]">검색에 실패했습니다.</p>}
          {(hasMore || failed) && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void search(results[results.length - 1])}
              className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] py-1.5 text-center text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              {loading ? '검색 중…' : failed ? '다시 시도' : '더 보기'}
            </button>
          )}

          {query.trim() && (
            <button
              type="button"
              onClick={() => {
                onCreateNote(query.trim());
                onClose();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-2 text-left text-xs font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
            >
              <FilePlus2 className="h-4 w-4" />
              <span>&quot;{query.trim()}&quot; 새 노트로 만들기</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <span>↑↓ 이동 · ↵ 열기</span>
          <span>ESC 닫기</span>
        </div>
      </div>
    </div>
  );
}
