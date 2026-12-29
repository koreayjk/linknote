import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushPendingEditorSave, registerTitleFlusher } from '../../stores/noteSaveQueue';
import { useNoteStore } from '../../stores/noteStore';

export function InlineNoteTitle({ noteId, title, readOnly }: { noteId: string; title: string; readOnly: boolean }) {
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<string | null>(null);
  const composing = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (pending.current === null && !composing.current) setDraft(title);
  }, [title]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const resize = () => {
      field.style.height = '0px';
      field.style.height = `${field.scrollHeight}px`;
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [draft]);

  const flushTitle = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    if (pending.current === null) return Promise.resolve();
    if (composing.current) return Promise.reject(new Error('제목 입력을 먼저 마쳐 주세요.'));

    const save = async () => {
      setSaving(true);
      try {
        while (pending.current !== null) {
          const value = pending.current;
          const current = useNoteStore.getState().notes.find(note => note.id === noteId);
          if (!current) throw new Error('현재 노트가 변경되었습니다.');
          const next = value.trim().normalize('NFC') || current.title;
          if (next !== current.title) await useNoteStore.getState().renameActiveNote(next, noteId);
          if (pending.current === value) {
            pending.current = null;
            setDraft(next);
          }
        }
        setError('');
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : '제목을 저장하지 못했습니다.');
        throw failure;
      } finally {
        setSaving(false);
        inFlight.current = null;
      }
    };
    // Defer execution until the in-flight promise is registered, including no-op saves.
    inFlight.current = Promise.resolve().then(save);
    return inFlight.current;
  }, [noteId]);

  useEffect(() => {
    registerTitleFlusher(flushTitle);
    return () => registerTitleFlusher(null);
  }, [flushTitle]);

  function commit() {
    if (readOnly || composing.current || pending.current === null) return;
    void flushPendingEditorSave().catch(failure => {
      setError(failure instanceof Error ? failure.message : '제목을 저장하지 못했습니다.');
    });
  }

  const update = (value: string) => {
    const line = value.replace(/[\r\n]+/g, ' ');
    pending.current = line;
    setDraft(line);
    setError('');
  };

  return (
    <>
      <h1 className="text-[clamp(1.65rem,4vw,2.35rem)] font-bold leading-tight tracking-tight">
        {readOnly ? <span className="break-words">{title}</span> : (
          <textarea ref={input} aria-label="노트 제목" rows={1} value={draft} spellCheck={false}
            placeholder="제목 없는 노트" onChange={event => update(event.currentTarget.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={event => { composing.current = false; update(event.currentTarget.value); }}
            onBlur={commit}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || composing.current) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === 'Escape' && !saving) {
                pending.current = null;
                setDraft(title);
                setError('');
                event.currentTarget.blur();
              }
            }}
            className="block min-h-11 w-full resize-none overflow-hidden rounded-sm bg-transparent leading-tight text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus-visible:ring-1 focus-visible:ring-[var(--accent)]" />
        )}
      </h1>
      {saving && <p role="status" className="mt-1 text-xs text-[var(--text-muted)]">제목 저장 중…</p>}
      {error && <p role="alert" className="mt-1 break-words text-xs text-[var(--danger-fg)]">{error}</p>}
    </>
  );
}
