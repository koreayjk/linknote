import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FilePlus2,
  LayoutTemplate,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  TEMPLATE_CATEGORY_LABELS,
  TEMPLATE_VARIABLES,
  exportTemplateAsMarkdown,
  exportTemplatesAsJson,
  parseImportedTemplates,
  renderTemplate,
  type NoteTemplate,
  type TemplateCategory,
} from '../../features/templates/templateEngine';
import { useTemplateStore } from '../../features/templates/templateStore';

export interface TemplateInitialDraft {
  name: string;
  description?: string;
  content: string;
}

interface TemplateGalleryModalProps {
  open: boolean;
  authorName: string;
  initialDraft?: TemplateInitialDraft | null;
  onUseTemplate: (templateId: string) => void;
  onClose: () => void;
}

type FilterCategory = 'all' | TemplateCategory;

const FILTER_TABS: Array<{ id: FilterCategory; label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'custom', label: '내 템플릿' },
  { id: 'work', label: '업무 · 회의' },
  { id: 'project', label: '프로젝트' },
  { id: 'study', label: '학습 · 독서' },
  { id: 'daily', label: '일상 · 회고' },
];

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Clean editorial specimen renderer for template Markdown preview (no raw code wall).
 */
function TemplateSpecimenPreview({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/^---[\s\S]*?---\s*/, '').split(/\r?\n/);

  return (
    <div className="space-y-2 text-[13.5px] leading-[1.7] text-[var(--text-primary)]">
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) {
          return <div key={idx} className="h-1.5" />;
        }
        if (line.startsWith('# ')) {
          return (
            <h3
              key={idx}
              className="text-[19px] font-bold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              {line.slice(2)}
            </h3>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <h4
              key={idx}
              className="pt-2 text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
            >
              {line.slice(3)}
            </h4>
          );
        }
        if (line.startsWith('### ')) {
          return (
            <h5 key={idx} className="pt-1 text-[13.5px] font-semibold text-[var(--text-secondary)]">
              {line.slice(4)}
            </h5>
          );
        }
        if (line.startsWith('> ')) {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-[var(--accent)] pl-3 text-[13px] text-[var(--text-secondary)]"
            >
              {line.slice(2)}
            </blockquote>
          );
        }
        if (line.startsWith('- [x] ') || line.startsWith('- [X] ')) {
          return (
            <div key={idx} className="flex items-start gap-2 text-[13px] text-[var(--text-secondary)]">
              <span className="mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-[var(--accent)] bg-[var(--accent)] text-[9px] text-white">
                ✓
              </span>
              <span className="line-through">{line.slice(6)}</span>
            </div>
          );
        }
        if (line.startsWith('- [ ] ')) {
          return (
            <div key={idx} className="flex items-start gap-2 text-[13px] text-[var(--text-primary)]">
              <span className="mt-1 inline-block h-3.5 w-3.5 shrink-0 rounded border border-[var(--border-strong)]" />
              <span>{line.slice(6) || '할 일 항목'}</span>
            </div>
          );
        }
        if (line.startsWith('- ')) {
          const text = line.slice(2).replace(/\*\*(.*?)\*\*/g, '$1');
          return (
            <div key={idx} className="flex items-start gap-2 text-[13px] text-[var(--text-secondary)]">
              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" />
              <span>{text}</span>
            </div>
          );
        }
        return (
          <p key={idx} className="text-[13px] text-[var(--text-secondary)]">
            {line.replace(/\*\*(.*?)\*\*/g, '$1')}
          </p>
        );
      })}
    </div>
  );
}

export function TemplateGalleryModal({
  open,
  authorName,
  initialDraft,
  onUseTemplate,
  onClose,
}: TemplateGalleryModalProps) {
  const {
    customTemplates,
    getAllTemplates,
    getActiveCustomTemplates,
    createCustomTemplate,
    updateCustomTemplate,
    deleteCustomTemplate,
    duplicateAsCustom,
    importTemplates,
  } = useTemplateStore();
  void customTemplates;

  const allTemplates = getAllTemplates();
  const activeCustomTemplates = getActiveCustomTemplates();

  const [category, setCategory] = useState<FilterCategory>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(allTemplates[0]?.id ?? '');
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftCategory, setDraftCategory] = useState<TemplateCategory>('custom');
  const [draftContent, setDraftContent] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2600);
  };

  useEffect(() => {
    if (!open) return;
    if (initialDraft) {
      setMode('edit');
      setEditingId(null);
      setDraftName(initialDraft.name || '새 템플릿');
      setDraftDescription(initialDraft.description || '현재 노트에서 만든 내 템플릿');
      setDraftCategory('custom');
      setDraftContent(initialDraft.content || '# {{title}}\n\n');
    } else {
      setMode('preview');
      setEditingId(null);
      if (!allTemplates.some((t) => t.id === selectedId)) {
        setSelectedId(allTemplates[0]?.id ?? '');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDraft]);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allTemplates.filter((t) => {
      if (category === 'custom' && !t.isCustom) return false;
      if (category !== 'all' && category !== 'custom' && t.category !== category) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.content.toLowerCase().includes(q)
      );
    });
  }, [allTemplates, category, query]);

  const selectedTemplate =
    filteredTemplates.find((t) => t.id === selectedId) ??
    allTemplates.find((t) => t.id === selectedId) ??
    filteredTemplates[0] ??
    null;

  if (!open) return null;

  const startCreateNew = () => {
    setMode('edit');
    setEditingId(null);
    setDraftName('');
    setDraftDescription('');
    setDraftCategory('custom');
    setDraftContent('# {{title}}\n\n- **작성일**: {{date}} ({{weekday}})\n- **작성자**: {{author}}\n\n## 핵심 내용\n- \n\n## 실행 항목\n- [ ] ');
  };

  const startEditTemplate = (tpl: NoteTemplate) => {
    setMode('edit');
    setEditingId(tpl.id);
    setDraftName(tpl.name);
    setDraftDescription(tpl.description);
    setDraftCategory(tpl.category);
    setDraftContent(tpl.content);
  };

  const handleSaveDraft = () => {
    const cleanName = draftName.trim();
    if (!cleanName || !draftContent.trim()) {
      showNotice('템플릿 이름과 내용을 입력해 주세요.');
      return;
    }
    if (editingId) {
      const updated = updateCustomTemplate(editingId, {
        name: cleanName,
        description: draftDescription.trim() || '사용자 정의 템플릿',
        category: draftCategory,
        content: draftContent,
      });
      if (updated) {
        setSelectedId(updated.id);
        setMode('preview');
        showNotice(`'${updated.name}' 템플릿을 저장했습니다.`);
      }
    } else {
      const created = createCustomTemplate({
        name: cleanName,
        description: draftDescription.trim() || '사용자 정의 템플릿',
        category: draftCategory,
        content: draftContent,
      });
      setSelectedId(created.id);
      setCategory('all');
      setMode('preview');
      showNotice(`'${created.name}' 템플릿을 만들었습니다.`);
    }
  };

  const insertVariableAtCursor = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraftContent((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? draftContent.length;
    const end = el.selectionEnd ?? draftContent.length;
    const next = draftContent.slice(0, start) + token + draftContent.slice(end);
    setDraftContent(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseImportedTemplates(text, file.name);
      if (parsed.length === 0) {
        showNotice('가져올 수 있는 템플릿을 찾지 못했습니다.');
        return;
      }
      const added = importTemplates(parsed);
      setSelectedId(added[0].id);
      setCategory('custom');
      setMode('preview');
      showNotice(`${added.length}개 템플릿을 가져왔습니다.`);
    } catch {
      showNotice('파일을 읽는 중 오류가 발생했습니다.');
    }
  };

  const renderedPreview = selectedTemplate
    ? renderTemplate(selectedTemplate.content, {
        title: selectedTemplate.name,
        author: authorName || '사용자',
      })
    : '';

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-5">
          <div className="flex items-center gap-2">
            <LayoutTemplate className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">템플릿 갤러리</h2>
            <span className="text-[11px] text-[var(--text-muted)]">
              {allTemplates.length}개
            </span>
          </div>

          <div className="flex items-center gap-2">
            {notice && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--accent)]">
                <Check className="h-3 w-3" />
                <span>{notice}</span>
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.md,.markdown,.txt"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
                e.currentTarget.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              title="다른 사람이 공유한 .json 또는 .md 템플릿 파일 가져오기"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>가져오기</span>
            </button>
            {activeCustomTemplates.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const json = exportTemplatesAsJson(activeCustomTemplates);
                  triggerDownload(
                    `linknote-templates-${new Date().toISOString().slice(0, 10)}.json`,
                    json,
                    'application/json;charset=utf-8'
                  );
                  showNotice(`내 템플릿 ${activeCustomTemplates.length}개를 JSON으로 내보냈습니다.`);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                title="내 커스텀 템플릿 전체를 파일로 백업·공유"
              >
                <Download className="h-3.5 w-3.5" />
                <span>전체 내보내기</span>
              </button>
            )}
            <button
              type="button"
              onClick={startCreateNew}
              className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>새 템플릿</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              aria-label="닫기"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Two-Pane Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Rail: Search + Category Filter + Compact List */}
          <aside className="flex w-[288px] shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]">
            <div className="border-b border-[var(--border-hairline)] p-3">
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="템플릿 검색..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
                />
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1">
                {FILTER_TABS.map((tab) => {
                  const active = category === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategory(tab.id)}
                      className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                        active
                          ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {tab.label}
                      {tab.id === 'custom' && activeCustomTemplates.length > 0
                        ? ` ${activeCustomTemplates.length}`
                        : ''}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2">
              {filteredTemplates.length === 0 ? (
                <div className="px-3 py-10 text-center text-xs text-[var(--text-muted)]">
                  {category === 'custom'
                    ? '아직 만든 템플릿이 없습니다. 상단 "새 템플릿"으로 만들어 보세요.'
                    : '일치하는 템플릿이 없습니다.'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredTemplates.map((tpl) => {
                    const isSelected = mode === 'preview' && selectedTemplate?.id === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(tpl.id);
                          setMode('preview');
                        }}
                        className={`w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            {tpl.name}
                          </span>
                          {tpl.isCustom && (
                            <span className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                              내 템플릿
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                          {tpl.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          {/* Right Stage: Editorial Specimen Preview OR Custom Template Editor */}
          <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
            {mode === 'edit' ? (
              <>
                <div className="flex-1 overflow-y-auto px-7 py-6">
                  <div className="mb-4 text-xs font-semibold text-[var(--text-muted)]">
                    {editingId ? '내 템플릿 수정' : '새 템플릿 만들기'}
                  </div>

                  <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block sm:col-span-2">
                      <span className="text-[11px] text-[var(--text-secondary)]">템플릿 이름</span>
                      <input
                        autoFocus
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="예: 주간 프로젝트 점검"
                        className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-[var(--text-secondary)]">카테고리</span>
                      <select
                        value={draftCategory}
                        onChange={(e) => setDraftCategory(e.target.value as TemplateCategory)}
                        className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="custom">내 템플릿</option>
                        <option value="work">업무 · 회의</option>
                        <option value="project">프로젝트 · 기획</option>
                        <option value="study">학습 · 독서</option>
                        <option value="daily">일상 · 회고</option>
                      </select>
                    </label>
                  </div>

                  <label className="mb-3 block">
                    <span className="text-[11px] text-[var(--text-secondary)]">한 줄 설명</span>
                    <input
                      value={draftDescription}
                      onChange={(e) => setDraftDescription(e.target.value)}
                      placeholder="언제 쓰는 템플릿인지 짧게 적어두세요"
                      className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>

                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      마크다운 본문 (클릭해서 자동 변수 삽입)
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {TEMPLATE_VARIABLES.map((v) => (
                        <button
                          key={v.token}
                          type="button"
                          onClick={() => insertVariableAtCursor(v.token)}
                          className="rounded border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                          title={`${v.label} 자동 삽입`}
                        >
                          {v.token}
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    ref={textareaRef}
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    rows={14}
                    placeholder="# {{title}}&#10;&#10;## 핵심 내용&#10;- "
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-3.5 font-mono text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)] focus:outline-none"
                  />
                </div>

                <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-6 py-3">
                  <button
                    type="button"
                    onClick={() => setMode('preview')}
                    className="rounded-lg border border-[var(--border-hairline)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveDraft}
                    className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    템플릿 저장
                  </button>
                </footer>
              </>
            ) : selectedTemplate ? (
              <>
                <div className="flex-1 overflow-y-auto px-8 py-6">
                  <div className="mb-5 border-b border-[var(--border-hairline)] pb-4">
                    <div className="text-[11px] font-medium text-[var(--text-muted)]">
                      {TEMPLATE_CATEGORY_LABELS[selectedTemplate.category]}
                      {selectedTemplate.isCustom ? ' · 내 커스텀 템플릿' : ' · 기본 제공'}
                    </div>
                    <h3 className="mt-1 text-[20px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                      {selectedTemplate.name}
                    </h3>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">
                      {selectedTemplate.description}
                    </p>
                  </div>

                  <div className="max-w-[620px]">
                    <TemplateSpecimenPreview markdown={renderedPreview} />
                  </div>
                </div>

                <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-6 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedTemplate.isCustom ? (
                      <>
                        <button
                          type="button"
                          onClick={() => startEditTemplate(selectedTemplate)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>수정</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const md = exportTemplateAsMarkdown(selectedTemplate);
                            triggerDownload(
                              `${selectedTemplate.name.replace(/[\\/:*?"<>|]/g, '-')}.md`,
                              md,
                              'text/markdown;charset=utf-8'
                            );
                            showNotice('마크다운 템플릿 파일(.md)로 내보냈습니다.');
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                          title="다른 사람과 공유할 수 있는 .md 파일로 내보내기"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>공유(.md)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const deletingId = selectedTemplate.id;
                            deleteCustomTemplate(deletingId);
                            const remaining = getAllTemplates().filter((t) => t.id !== deletingId);
                            setSelectedId(remaining[0]?.id ?? '');
                            showNotice('템플릿을 삭제했습니다.');
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:border-[var(--danger-border)] hover:text-[var(--danger-fg)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>삭제</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const copy = duplicateAsCustom(selectedTemplate);
                          setSelectedId(copy.id);
                          startEditTemplate(copy);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>복제하여 내 템플릿으로 편집</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onUseTemplate(selectedTemplate.id);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>이 템플릿으로 새 노트</span>
                  </button>
                </footer>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
                왼쪽에서 템플릿을 선택하거나 새 템플릿을 만들어 보세요.
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
