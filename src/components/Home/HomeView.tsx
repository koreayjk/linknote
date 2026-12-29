import { useMemo } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  Globe,
  LayoutTemplate,
  Lock,
  Search,
  Users,
  Zap,
} from 'lucide-react';
import {
  deriveFolderPath,
  type NoteMetadataRecord,
  type NoteStatus,
} from '../../features/database/frontmatterProps';
import type { NoteTemplate } from '../../features/templates/templateEngine';
import type { FolderSyncConfig, NoteDocument } from '../../types';

interface HomeViewProps {
  notes: NoteDocument[];
  metadataRecords: NoteMetadataRecord[];
  folders: string[];
  templates: NoteTemplate[];
  getFolderConfig: (folderPath: string) => FolderSyncConfig;
  onSelectNote: (noteId: string) => void;
  onSelectFolder: (folder: string) => void;
  onCreateNote: () => void;
  onApplyTemplate: (templateId: string) => void;
  onOpenTemplateGallery: () => void;
  onOpenQuickOpen: () => void;
  onOpenQuickCapture: () => void;
  onOpenWebClipper: () => void;
  onUpdateStatus: (noteId: string, status: NoteStatus) => void;
}

const STATUS_STYLE: Record<NoteStatus, React.CSSProperties> = {
  대기: {
    backgroundColor: 'var(--status-wait-bg)',
    color: 'var(--status-wait-fg)',
    borderColor: 'var(--status-wait-border)',
  },
  진행중: {
    backgroundColor: 'var(--status-prog-bg)',
    color: 'var(--status-prog-fg)',
    borderColor: 'var(--status-prog-border)',
  },
  완료: {
    backgroundColor: 'var(--status-done-bg)',
    color: 'var(--status-done-fg)',
    borderColor: 'var(--status-done-border)',
  },
};

function getGreeting(date: Date): string {
  const hour = date.getHours();
  if (hour < 6) return '고요한 새벽이에요';
  if (hour < 12) return '좋은 아침이에요';
  if (hour < 18) return '좋은 오후예요';
  return '평안한 저녁이에요';
}

function stripFrontmatterPreview(content: string): string {
  const stripped = content.replace(/^---[\s\S]*?---\s*/, '');
  const clean = stripped
    .replace(/^#+\s+/gm, '')
    .replace(/\[\[([^[\]]+)\]\]/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/[*_`>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, 72) || '내용 없음';
}

export function HomeView({
  notes,
  metadataRecords,
  folders,
  templates,
  getFolderConfig,
  onSelectNote,
  onSelectFolder,
  onCreateNote,
  onApplyTemplate,
  onOpenTemplateGallery,
  onOpenQuickOpen,
  onOpenQuickCapture,
  onOpenWebClipper,
  onUpdateStatus,
}: HomeViewProps) {
  const now = new Date();
  const greeting = getGreeting(now);
  const dateLabel = `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일`;

  const metaById = useMemo(
    () => new Map(metadataRecords.map((m) => [m.noteId, m])),
    [metadataRecords]
  );

  const recentNotes = useMemo(() => {
    return [...notes]
      .sort(
        (a, b) =>
          b.updatedAt - a.updatedAt ||
          a.title.localeCompare(b.title, 'ko') ||
          a.id.localeCompare(b.id)
      )
      .slice(0, 6);
  }, [notes]);

  const inProgressTasks = useMemo(() => {
    return metadataRecords.filter((m) => m.status === '진행중').slice(0, 6);
  }, [metadataRecords]);

  const upcomingEvents = useMemo(() => {
    return metadataRecords
      .filter((m) => Boolean(m.dueDate))
      .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''))
      .slice(0, 6);
  }, [metadataRecords]);

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) {
      const fp = deriveFolderPath(n.filePath);
      if (fp) map.set(fp, (map.get(fp) ?? 0) + 1);
    }
    return map;
  }, [notes]);

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="mx-auto w-full max-w-[920px] px-10 py-10">
        {/* Greeting Header */}
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-[var(--text-muted)]">{dateLabel}</p>
            <h1 className="mt-1 text-[28px] font-bold tracking-[-0.025em] text-[var(--text-primary)]">
              {greeting}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenQuickOpen}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>검색</span>
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1 font-mono text-[10px] text-[var(--text-muted)]">
                ⌘K
              </kbd>
            </button>
            <button
              type="button"
              onClick={onOpenQuickCapture}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <Zap className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>빠른 메모</span>
            </button>
            <button
              type="button"
              onClick={onOpenWebClipper}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <Globe className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>웹 클리퍼</span>
            </button>
            <button
              type="button"
              onClick={onCreateNote}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>새 노트</span>
            </button>
          </div>
        </header>

        {/* Recently Visited Notes */}
        <section className="mb-9">
          <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
            <Clock className="h-3.5 w-3.5" />
            <span>최근 노트</span>
          </div>
          {recentNotes.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-6 text-center text-xs text-[var(--text-secondary)]">
              아직 작성된 노트가 없습니다. 우측 상단의 <strong>새 노트</strong>로 첫 문서를 만들어 보세요.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {recentNotes.map((note) => {
                const meta = metaById.get(note.id);
                const folder = deriveFolderPath(note.filePath);
                return (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => onSelectNote(note.id)}
                    className="group flex flex-col justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-sidebar)]/50"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                        {meta && (
                          <span
                            style={STATUS_STYLE[meta.status]}
                            className="rounded border px-1.5 py-0.5 text-[10px] font-medium"
                          >
                            {meta.status}
                          </span>
                        )}
                      </div>
                      <div className="mt-2.5 truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {note.title}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {stripFrontmatterPreview(note.content)}
                      </p>
                    </div>
                    <div className="mt-3 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                      <span className="truncate">{folder || '(루트)'}</span>
                      {meta?.dueDate && <span className="shrink-0 font-mono">{meta.dueDate}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Two-Column Activity: In Progress & Upcoming */}
        <section className="mb-9 grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* In Progress */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>진행 중인 작업</span>
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">{inProgressTasks.length}건</span>
            </div>
            {inProgressTasks.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-muted)]">
                진행 중인 작업이 없습니다.
              </p>
            ) : (
              <div className="space-y-1.5">
                {inProgressTasks.map((item) => (
                  <div
                    key={item.noteId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectNote(item.noteId)}
                      className="min-w-0 flex-1 truncate text-left text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      {item.title}
                    </button>
                    <div className="flex shrink-0 items-center gap-2">
                      {item.assignee && (
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {item.assignee}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onUpdateStatus(item.noteId, '완료')}
                        className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--status-done-bg)] hover:text-[var(--status-done-fg)]"
                      >
                        완료 처리
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Upcoming Schedule */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Calendar className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>다가오는 일정</span>
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">{upcomingEvents.length}건</span>
            </div>
            {upcomingEvents.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-muted)]">
                마감일이 지정된 노트가 없습니다.
              </p>
            ) : (
              <div className="space-y-1.5">
                {upcomingEvents.map((item) => (
                  <button
                    key={item.noteId}
                    type="button"
                    onClick={() => onSelectNote(item.noteId)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)]"
                  >
                    <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                      {item.title}
                    </span>
                    <span className="shrink-0 rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)]">
                      {item.dueDate}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Bottom Row: Folders & Templates */}
        <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
              <Folder className="h-3.5 w-3.5" />
              <span>폴더 바로가기</span>
            </div>
            <div className="space-y-1">
              {folders.map((folder) => {
                const cfg = getFolderConfig(folder);
                const isShared = cfg.syncMode === 'cloud_shared';
                const isExcluded = cfg.excluded === true;
                const FolderIcon = isShared ? Users : isExcluded ? Lock : Folder;
                return (
                  <button
                    key={folder}
                    type="button"
                    onClick={() => onSelectFolder(folder)}
                    className="flex w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-sidebar)]"
                  >
                    <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                      <FolderIcon
                        className={`h-3.5 w-3.5 ${
                          isShared ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                        }`}
                      />
                      <span>{folder}</span>
                      {isShared && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                          팀 공유
                        </span>
                      )}
                      {isExcluded && (
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                          이 기기만
                        </span>
                      )}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {folderCounts.get(folder) ?? 0}개 노트
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                <LayoutTemplate className="h-3.5 w-3.5" />
                <span>템플릿으로 시작</span>
              </span>
              <button
                type="button"
                onClick={onOpenTemplateGallery}
                className="text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                갤러리 전체 보기 ({templates.length}) →
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {templates.slice(0, 6).map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onApplyTemplate(tpl.id)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-sidebar)]"
                >
                  <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                    {tpl.name}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                    {tpl.description}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
