import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { NOTE_STATUSES, type FrontmatterProps, type NoteMetadataRecord } from '../../features/database/frontmatterProps';
import { ActionPanel, PanelAction } from '../Modals/ActionPanel';
import { NoteDatePicker } from './NoteDatePicker';

const labels = { status: '상태', dueDate: '마감일', assignee: '담당자', tags: '태그' } as const;
const fields = Object.keys(labels) as (keyof typeof labels)[];
type Panel = keyof typeof labels | 'all';

export function NoteProperties({ meta, readOnly, mobile, onChange }: {
  meta: NoteMetadataRecord;
  readOnly: boolean;
  mobile: boolean;
  onChange: (patch: Partial<FrontmatterProps>) => Promise<void>;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const lastTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!panel || mobile) return;
    const dismiss = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setPanel(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [panel, mobile]);

  function open(field: Panel, trigger?: HTMLElement) {
    if (readOnly || saving) return;
    if (trigger) lastTrigger.current = trigger;
    setText(field === 'assignee' ? meta.assignee ?? '' : '');
    setError('');
    setPanel(field);
  }

  function close() {
    if (saving) return;
    setPanel(null);
    lastTrigger.current?.focus();
  }

  async function save(patch: Partial<FrontmatterProps>, keepOpen = false) {
    if (saving || readOnly) return;
    setSaving(true);
    setError('');
    try {
      await onChange(patch);
      if (!keepOpen) {
        setPanel(null);
        requestAnimationFrame(() => lastTrigger.current?.focus());
      } else setText('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '속성을 저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  }

  const values = {
    status: meta.status === '대기' ? '' : meta.status,
    dueDate: meta.dueDate ?? '',
    assignee: meta.assignee ?? '',
    tags: meta.tags.map(tag => '#' + tag).join(' · '),
  };
  const selection = panel === 'all' ? (
    fields.map(field => <PanelAction key={field} onClick={() => open(field)}>{labels[field]}</PanelAction>)
  ) : panel === 'status' ? (
    NOTE_STATUSES.map(status => <PanelAction key={status} disabled={saving} onClick={() => void save({ status })}>
      {status}{meta.status === status && ' ✓'}
    </PanelAction>)
  ) : panel === 'dueDate' ? (
    <fieldset disabled={saving}><NoteDatePicker value={meta.dueDate} onChange={dueDate => void save({ dueDate })} /></fieldset>
  ) : panel ? (
    <>
      {panel === 'tags' && meta.tags.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {meta.tags.map(tag => <button key={tag} type="button" disabled={saving} aria-label={`${tag} 태그 삭제`}
            onClick={() => void save({ tags: meta.tags.filter(item => item !== tag) }, true)}
            className="flex min-h-10 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 text-xs">#{tag}<X aria-hidden="true" className="size-3" /></button>)}
        </div>
      )}
      <form onSubmit={event => {
        event.preventDefault();
        if (panel === 'assignee') void save({ assignee: text.trim() || null });
        else {
          const tag = text.trim().replace(/^#/, '').normalize('NFC');
          if (tag && !meta.tags.includes(tag)) void save({ tags: [...meta.tags, tag] }, true);
        }
      }} className="flex gap-2">
        <input value={text} aria-label={labels[panel]} onChange={event => setText(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}
          className="min-h-11 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] px-2 text-base" />
        <button type="submit" disabled={saving} className="min-h-11 rounded-md bg-[var(--accent)] px-3 text-xs text-white">
          {panel === 'tags' ? '추가' : '저장'}
        </button>
      </form>
    </>
  ) : null;

  const content = <>{selection}{error && <p role="alert" className="mt-2 text-xs text-[var(--danger-fg)]">{error}</p>}</>;
  const heading = panel === 'all' ? '속성 추가' : panel ? labels[panel] : '';
  return (
    <div ref={wrapper} className="relative mb-5 mt-2" onKeyDown={event => {
      if (panel && event.key === 'Escape') { event.stopPropagation(); close(); }
    }}>
      <div className="flex flex-wrap items-center gap-1.5">
        {fields.filter(field => values[field]).map(field => (
          <button key={field} type="button" disabled={readOnly} onClick={event => open(field, event.currentTarget)}
            className="min-h-10 max-w-full break-all rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 text-xs disabled:opacity-80">
            <span className="text-[var(--text-secondary)]">{labels[field]} </span>{values[field]}
          </button>
        ))}
        {!readOnly && <button type="button" onClick={event => open('all', event.currentTarget)}
          className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs text-[var(--accent)] hover:bg-[var(--accent-soft)]">
          <Plus aria-hidden="true" className="size-3.5" /> 속성 추가
        </button>}
      </div>
      {panel && !readOnly && (mobile
        ? <ActionPanel title={heading} onClose={close}>{content}</ActionPanel>
        : <div role="dialog" aria-label={heading} className="absolute left-0 top-full z-20 mt-1 w-[min(22rem,100%)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 shadow-xl">
          <div className="flex items-center justify-between"><h2 className="text-xs font-semibold">{heading}</h2>
            <button type="button" aria-label="속성 편집 닫기" onClick={close} className="touch-target rounded-md hover:bg-[var(--bg-subtle)]"><X aria-hidden="true" className="size-4" /></button>
          </div>{content}
        </div>)}
    </div>
  );
}
