import { ArrowUpRight, FileText, GitBranch, Link2, Network } from 'lucide-react';
import {
  extractWikiLinks,
  findUnlinkedMentions,
  resolveNoteByTarget,
  type BacklinkWithContext,
} from '../../features/links/wikiLinkParser';
import type { NoteDocument } from '../../types';

interface BacklinksPanelProps {
  activeNote: NoteDocument;
  allNotes: NoteDocument[];
  backlinks: BacklinkWithContext[];
  onSelectNote: (noteId: string) => void;
  onOpenOrCreateLink: (targetText: string) => void;
  onLinkMention: (sourceNoteId: string, matchedText: string, targetTitle: string) => void;
}

export function BacklinksPanel({
  activeNote,
  allNotes,
  backlinks,
  onSelectNote,
  onOpenOrCreateLink,
  onLinkMention,
}: BacklinksPanelProps) {
  const outgoingLinks = extractWikiLinks(activeNote.content);
  const unlinkedMentions = findUnlinkedMentions(activeNote, allNotes);

  return (
    <aside className="flex w-full shrink-0 lg:w-[272px] flex-col overflow-y-auto border-l border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-4 py-4">
      <div className="mb-5 flex items-center justify-between">
        <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
          연결된 노트
        </span>
        <Network className="h-4 w-4 text-[var(--text-muted)]" />
      </div>

      {/* Incoming Backlinks */}
      <section className="mb-6">
        <h3 className="mb-2.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
          이 노트를 참조함 ({backlinks.length})
        </h3>
        {backlinks.length === 0 ? (
          <p className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-xs leading-relaxed text-[var(--text-muted)]">
            아직 이 노트를 연결한 다른 노트가 없습니다.
          </p>
        ) : (
          <div className="space-y-2">
            {backlinks.map((item) => (
              <button
                key={`${item.sourceNoteId}-${item.position}`}
                type="button"
                onClick={() => onSelectNote(item.sourceNoteId)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-left transition-colors hover:border-[var(--border-strong)]"
              >
                <div className="flex items-center gap-1.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate">{item.sourceTitle}</span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {item.snippet}
                </p>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Outgoing Links */}
      <section className="mb-6">
        <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
          나가는 링크 ({outgoingLinks.length})
        </h3>
        {outgoingLinks.length === 0 ? (
          <p className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-xs leading-relaxed text-[var(--text-muted)]">
            에디터에 <code className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 text-[var(--accent)]">[[제목]]</code>을 입력하거나 드래그 후{' '}
            <span className="font-medium text-[var(--accent)]">노트 연결</span>을 눌러보세요.
          </p>
        ) : (
          <div className="space-y-1">
            {outgoingLinks.map((link) => {
              const target = resolveNoteByTarget(allNotes, link.targetText);
              return (
                <button
                  key={`${link.position}-${link.targetText}`}
                  type="button"
                  onClick={() => onOpenOrCreateLink(link.targetText)}
                  className="group flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <span className="flex min-w-0 items-center gap-2 text-[var(--text-primary)]">
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">{link.displayText}</span>
                  </span>
                  <span className="ml-2 flex shrink-0 items-center gap-0.5 text-[10px] text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                    {target ? '열기' : '새 노트'}
                    <ArrowUpRight className="h-3 w-3" />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Unlinked Mentions */}
      {unlinkedMentions.length > 0 && (
        <section>
          <h3 className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
            <GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>연결 추천 ({unlinkedMentions.length})</span>
          </h3>
          <div className="space-y-2">
            {unlinkedMentions.map((m) => (
              <div
                key={`${m.sourceNoteId}-${m.position}`}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectNote(m.sourceNoteId)}
                    className="truncate text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                  >
                    {m.sourceTitle}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLinkMention(m.sourceNoteId, m.matchedText, activeNote.title)
                    }
                    className="shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                  >
                    연결하기
                  </button>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {m.snippet}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}
    </aside>
  );
}
