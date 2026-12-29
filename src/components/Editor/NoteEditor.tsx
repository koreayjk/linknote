import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from 'tiptap-markdown';
import {
  Bold,
  CheckSquare,
  Code,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  LayoutTemplate,
  Link2,
  List,
  Minus,
  Paperclip,
  Quote,
  Search,
  Strikethrough,
  X,
} from 'lucide-react';
import {
  WikiLinkExtension,
  preprocessWikiLinksForEditor,
} from './WikiLinkExtension';
import { AttachmentImage, readEditorAsset } from './AttachmentImage';
import { renderTemplate, type NoteTemplate } from '../../features/templates/templateEngine';
import { splitLeadingTitleHeading, joinLeadingTitleHeading } from '../../features/database/leadingTitleHeading';
import { useVisualViewport } from '../../lib/useVisualViewport';
import { KeyboardToolbar } from './KeyboardToolbar';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { useNoteStore } from '../../stores/noteStore';
import type { NoteDocument } from '../../types';

interface NoteEditorProps {
  note: NoteDocument;
  allNotes: NoteDocument[];
  templates: NoteTemplate[];
  readOnly?: boolean;
  onSaveMarkdown: (markdown: string, noteId: string, originalTitle: string) => Promise<void> | void;
  onClickWikiLink: (targetText: string) => void;
  onRegisterFlush?: (flusher: (() => Promise<void>) | null) => void;
}

interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  keywords: string;
  icon: 'h1' | 'h2' | 'h3' | 'list' | 'todo' | 'quote' | 'code' | 'hr' | 'template' | 'attachment';
  run: () => void;
}

export function NoteEditor({
  note,
  allNotes,
  templates,
  readOnly = false,
  onSaveMarkdown,
  onClickWikiLink,
  onRegisterFlush,
}: NoteEditorProps) {
  const isComposingRef = useRef(false);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const saveTimerRef = useRef<number | null>(null);
  const lastLoadedNoteIdRef = useRef<string | null>(null);
  const titleParts = splitLeadingTitleHeading(note.content, note.title);
  const titlePrefixRef = useRef(titleParts.prefix);
  const lastLocalMarkdownRef = useRef<string>(note.content);
  const [editorFocused, setEditorFocused] = useState(false);
  const [wikiSearchFocused, setWikiSearchFocused] = useState(false);
  const keyboard = useVisualViewport((editorFocused || wikiSearchFocused) && !readOnly);
  const activeNoteIdRef = useRef<string>(note.id);
  const activeTitleRef = useRef(note.title);
  const isHydratingRef = useRef<boolean>(false);
  const pendingSaveRef = useRef<{ noteId: string; markdown: string; originalTitle: string } | null>(null);
  const inFlightSaveRef = useRef<Promise<void>>(Promise.resolve());
  const savingRef = useRef(false);
  const hasDeferredRemoteRef = useRef<boolean>(false);
  const [remoteSyncTick, setRemoteSyncTick] = useState(0);
  const onSaveMarkdownRef = useRef(onSaveMarkdown);
  onSaveMarkdownRef.current = onSaveMarkdown;

  const flushPendingSave = useCallback((): Promise<void> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (!pending) {
      return inFlightSaveRef.current;
    }
    pendingSaveRef.current = null;
    // H-05 Fix: Propagate save failures to callers AND restore pending draft if no
    // newer keystroke replaced it, while keeping the serial queue alive for retries.
    savingRef.current = true;
    const attemptPromise = inFlightSaveRef.current
      .catch(() => undefined)
      .then(() => Promise.resolve(onSaveMarkdownRef.current(pending.markdown, pending.noteId, pending.originalTitle)))
      .catch((err) => {
        if (inFlightSaveRef.current === attemptPromise && pendingSaveRef.current === null) {
          pendingSaveRef.current = pending;
        }
        throw err;
      })
      .finally(() => {
        if (inFlightSaveRef.current !== attemptPromise) return;
        savingRef.current = false;
        if (hasDeferredRemoteRef.current && pendingSaveRef.current === null) {
          hasDeferredRemoteRef.current = false;
          setRemoteSyncTick((t) => t + 1);
        }
      });
    inFlightSaveRef.current = attemptPromise;
    return attemptPromise;
  }, []);

  const [slashMenu, setSlashMenu] = useState<{
    open: boolean;
    query: string;
    from: number;
    to: number;
    selectedIndex: number;
  }>({ open: false, query: '', from: 0, to: 0, selectedIndex: 0 });

  const [wikiMenu, setWikiMenu] = useState<{
    open: boolean;
    query: string;
    from: number;
    to: number;
    selectedIndex: number;
  }>({ open: false, query: '', from: 0, to: 0, selectedIndex: 0 });

  const [selectionBar, setSelectionBar] = useState<{
    visible: boolean;
    top: number;
    left: number;
    selectedText: string;
  }>({ visible: false, top: 0, left: 0, selectedText: '' });

  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Refs for latest menu state inside ProseMirror handleKeyDown
  const menuKeyHandlerRef = useRef<(event: KeyboardEvent) => boolean>(() => false);

  useEffect(() => {
    if (!wikiMenu.open) setWikiSearchFocused(false);
  }, [wikiMenu.open]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: "'/' 로 블록·템플릿 추가, '[[' 로 노트 연결, 텍스트 드래그로 빠른 서식...",
      }),
      Markdown.configure({
        html: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
      AttachmentImage,
      WikiLinkExtension.configure({
        onClickLink: onClickWikiLink,
      }),
    ],
    editable: !readOnly,
    content: preprocessWikiLinksForEditor(titleParts.body),
    onFocus: () => setEditorFocused(true),
    onBlur: () => setEditorFocused(false),
    editorProps: {
      attributes: {
        class:
          'max-w-none focus:outline-none min-h-[52dvh] px-0.5 py-2 text-[var(--text-primary)]',
      },
      handleDOMEvents: {
        compositionstart: () => {
          isComposingRef.current = true;
          return false;
        },
        compositionend: () => {
          isComposingRef.current = false;
          if (pendingSaveRef.current) {
            if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = window.setTimeout(() => {
              saveTimerRef.current = null;
              void flushPendingSave().catch(() => undefined);
            }, 20);
          } else if (hasDeferredRemoteRef.current) {
            hasDeferredRemoteRef.current = false;
            setRemoteSyncTick((t) => t + 1);
          }
          return false;
        },
        blur: () => {
          if (pendingSaveRef.current) {
            void flushPendingSave().catch(() => undefined);
          }
          return false;
        },
        click: (_view, event) => {
          const target = event.target as HTMLElement | null;
          const wikiEl = target?.closest?.('[data-wiki-link="true"]') as HTMLElement | null;
          if (wikiEl) {
            const linkTarget = wikiEl.getAttribute('data-target');
            if (linkTarget) {
              event.preventDefault();
              onClickWikiLink(linkTarget);
              return true;
            }
          }
          return false;
        },
      },
      handleKeyDown: (_view, event) => {
        if (event.isComposing || isComposingRef.current) {
          return false;
        }
        return menuKeyHandlerRef.current(event);
      },
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      if (empty || to - from < 1) {
        setSelectionBar((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const selectedText = ed.state.doc.textBetween(from, to, ' ').trim();
      if (!selectedText) {
        setSelectionBar((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const startCoords = ed.view.coordsAtPos(from);
      const endCoords = ed.view.coordsAtPos(to);
      const centerX = (startCoords.left + endCoords.right) / 2;
      const topY = Math.max(12, Math.min(startCoords.top, endCoords.top) - 46);
      setSelectionBar({
        visible: true,
        top: topY,
        left: centerX,
        selectedText,
      });
    },
    onUpdate: ({ editor: ed }) => {
      // Issue 09 & M-09 Fix: Programmatic hydration or read-only mode must never trigger auto-save.
      if (isHydratingRef.current || readOnlyRef.current) return;

      const { selection } = ed.state;
      const { $from } = selection;
      const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        undefined,
        '\ufffc'
      );

      const wikiMatch = textBefore.match(/\[\[([^[\]\n]*)$/);
      if (wikiMatch) {
        const query = wikiMatch[1];
        const from = selection.from - wikiMatch[0].length;
        setWikiMenu((prev) => ({
          open: true,
          query,
          from,
          to: selection.from,
          selectedIndex: prev.open && prev.query === query ? prev.selectedIndex : 0,
        }));
        setSlashMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
      } else {
        setWikiMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
      }

      const slashMatch = !wikiMatch ? textBefore.match(/(?:^|\s)\/([^\s/]*)$/) : null;
      if (slashMatch) {
        const query = slashMatch[1];
        const slashTokenLen = query.length + 1;
        const from = selection.from - slashTokenLen;
        setSlashMenu((prev) => ({
          open: true,
          query,
          from,
          to: selection.from,
          selectedIndex: prev.open && prev.query === query ? prev.selectedIndex : 0,
        }));
      } else {
        setSlashMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
      }

      // Issue 08 Fix: Capture (noteId, markdown) snapshot at edit time so note/view
      // switches never save into the wrong note or lose the final edit.
      const storage = ed.storage as unknown as {
        markdown?: { getMarkdown: () => string };
      };
      const body = storage.markdown?.getMarkdown() ?? ed.getText();
      const md = joinLeadingTitleHeading(titlePrefixRef.current, body);
      lastLocalMarkdownRef.current = md;
      pendingSaveRef.current = {
        noteId: activeNoteIdRef.current,
        originalTitle: activeTitleRef.current,
        markdown: md,
      };

      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      // Even while Korean IME is composing the last syllable (common in macOS Safari),
      // still flush outbound save after a short debounce so peers see updates immediately.
      // Incoming setContent hydration still guards on !isComposingRef.current to protect IME.
      const delay = isComposingRef.current ? 220 : 80;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushPendingSave().catch(() => undefined);
      }, delay);
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable === readOnly) {
      editor.setEditable(!readOnly);
    }
  }, [editor, readOnly]);

  // Register flush callback with parent (App) and window beforeunload
  useEffect(() => {
    onRegisterFlush?.(async () => {
      let attempt;
      do {
        attempt = flushPendingSave();
        await attempt;
      } while (pendingSaveRef.current || attempt !== inFlightSaveRef.current);
    });
    const handleBeforeUnload = () => {
      void flushPendingSave().catch(() => undefined);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      onRegisterFlush?.(null);
    };
  }, [flushPendingSave, onRegisterFlush]);

  // Sync editor when switching notes or when external action (e.g. unlinked mention click) updates content
  useEffect(() => {
    if (!editor) return;
    const storage = editor.storage as unknown as {
      markdown?: { getMarkdown: () => string };
    };
    const currentMd = storage.markdown?.getMarkdown() ?? '';
    const projected = splitLeadingTitleHeading(note.content, note.title);
    if (lastLoadedNoteIdRef.current !== note.id) {
      // Flush any unsaved snapshot belonging to the previous note before switching
      if (pendingSaveRef.current && pendingSaveRef.current.noteId !== note.id) {
        void flushPendingSave().catch(() => undefined);
      }
      lastLoadedNoteIdRef.current = note.id;
      activeNoteIdRef.current = note.id;
      activeTitleRef.current = note.title;
      titlePrefixRef.current = projected.prefix;
      lastLocalMarkdownRef.current = note.content;
      isHydratingRef.current = true;
      try {
        editor.commands.setContent(preprocessWikiLinksForEditor(projected.body), {
          emitUpdate: false,
        });
      } finally {
        isHydratingRef.current = false;
      }
      setSlashMenu((prev) => ({ ...prev, open: false }));
      setWikiMenu((prev) => ({ ...prev, open: false }));
      setSelectionBar((prev) => ({ ...prev, visible: false }));
    } else if (lastLocalMarkdownRef.current !== note.content || titlePrefixRef.current !== projected.prefix || activeTitleRef.current !== note.title) {
      if (isComposingRef.current || savingRef.current || pendingSaveRef.current !== null) {
        // Defer applying remote update until IME composition / pending local save finishes
        hasDeferredRemoteRef.current = true;
        return;
      }
      hasDeferredRemoteRef.current = false;
      activeTitleRef.current = note.title;
      titlePrefixRef.current = projected.prefix;
      lastLocalMarkdownRef.current = note.content;
      if (currentMd.trim() === projected.body.trim()) return;
      const wasFocused = editor.isFocused;
      const prevFrom = editor.state.selection.from;
      const prevTo = editor.state.selection.to;
      isHydratingRef.current = true;
      try {
        editor.commands.setContent(preprocessWikiLinksForEditor(projected.body), {
          emitUpdate: false,
        });
        if (wasFocused) {
          const maxPos = Math.max(1, editor.state.doc.content.size);
          editor.commands.setTextSelection({
            from: Math.min(prevFrom, maxPos),
            to: Math.min(prevTo, maxPos),
          });
        }
      } finally {
        isHydratingRef.current = false;
      }
    }
  }, [editor, flushPendingSave, note.id, note.title, note.content, remoteSyncTick]);

  // Issue 08 Fix: Flush pending save on unmount (e.g., switching to Graph/Table/Kanban/Calendar)
  useEffect(() => {
    return () => {
      void flushPendingSave().catch(() => undefined);
    };
  }, [flushPendingSave]);

  const slashItems = useMemo<SlashCommandItem[]>(() => {
    if (!editor) return [];
    const range = { from: slashMenu.from, to: slashMenu.to };
    const deleteIfTriggered = () =>
      slashMenu.open
        ? editor.chain().focus().deleteRange(range)
        : editor.chain().focus();

    const base: SlashCommandItem[] = [
      {
        id: 'attachment',
        label: '이미지/PDF 첨부',
        description: '기기에서 첨부파일 선택',
        keywords: 'attach attachment image pdf 파일 이미지 첨부',
        icon: 'attachment',
        run: () => {
          deleteIfTriggered().run();
          fileInputRef.current?.click();
        },
      },
      {
        id: 'h1',
        label: '제목 1',
        description: '큰 섹션 제목',
        keywords: 'h1 heading 제목1',
        icon: 'h1',
        run: () => deleteIfTriggered().setHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        label: '제목 2',
        description: '중간 섹션 제목',
        keywords: 'h2 heading 제목2',
        icon: 'h2',
        run: () => deleteIfTriggered().setHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        label: '제목 3',
        description: '작은 소제목',
        keywords: 'h3 heading 제목3',
        icon: 'h3',
        run: () => deleteIfTriggered().setHeading({ level: 3 }).run(),
      },
      {
        id: 'todo',
        label: '체크리스트',
        description: '할 일 목록 추가',
        keywords: 'todo checklist 체크리스트 할일',
        icon: 'todo',
        run: () => deleteIfTriggered().toggleTaskList().run(),
      },
      {
        id: 'bullet',
        label: '글머리 목록',
        description: '간단한 목록 만들기',
        keywords: 'bullet list 목록',
        icon: 'list',
        run: () => deleteIfTriggered().toggleBulletList().run(),
      },
      {
        id: 'quote',
        label: '인용구',
        description: '말씀 구절이나 핵심 문장 강조',
        keywords: 'quote blockquote 인용',
        icon: 'quote',
        run: () => deleteIfTriggered().toggleBlockquote().run(),
      },
      {
        id: 'code',
        label: '코드 블록',
        description: '고정폭 코드/텍스트 블록',
        keywords: 'code block 코드',
        icon: 'code',
        run: () => deleteIfTriggered().toggleCodeBlock().run(),
      },
      {
        id: 'hr',
        label: '구분선',
        description: '문단 나누기',
        keywords: 'divider hr 구분선',
        icon: 'hr',
        run: () => deleteIfTriggered().setHorizontalRule().run(),
      },
    ];

    const templateItems: SlashCommandItem[] = templates.map((tpl) => ({
      id: `tpl-${tpl.id}`,
      label: `템플릿: ${tpl.name}`,
      description: tpl.description,
      keywords: `템플릿 template ${tpl.name}`,
      icon: 'template',
      run: () => {
        const rendered = renderTemplate(tpl.content, {
          title: note.title,
          author: '사용자',
        });
        deleteIfTriggered()
          .insertContent(preprocessWikiLinksForEditor(rendered))
          .run();
      },
    }));

    const q = slashMenu.query.trim().toLowerCase();
    const all = [...base, ...templateItems];
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [editor, note.title, slashMenu.from, slashMenu.open, slashMenu.query, slashMenu.to, templates]);

  const wikiSearchInputRef = useRef<HTMLInputElement>(null);

  const { wikiSuggestions, wikiTotalMatches } = useMemo(() => {
    const q = wikiMenu.query.normalize('NFC').trim().toLowerCase();
    const currentFolder = note.filePath.includes('/')
      ? note.filePath.slice(0, note.filePath.lastIndexOf('/'))
      : '';

    const scored: Array<{ note: NoteDocument; score: number }> = [];
    for (const n of allNotes) {
      if (n.id === note.id) continue;
      const titleNorm = n.title.normalize('NFC').toLowerCase();
      const pathNorm = n.filePath.normalize('NFC').toLowerCase();
      const folder = n.filePath.includes('/')
        ? n.filePath.slice(0, n.filePath.lastIndexOf('/'))
        : '';
      const sameFolderBonus = currentFolder && folder === currentFolder ? 15 : 0;

      if (!q) {
        scored.push({ note: n, score: sameFolderBonus });
        continue;
      }

      let matchScore = 0;
      if (titleNorm === q) matchScore = 120;
      else if (titleNorm.startsWith(q)) matchScore = 100;
      else if (titleNorm.includes(q)) matchScore = 70;
      else if (pathNorm.includes(q)) matchScore = 45;
      else if (n.content.normalize('NFC').toLowerCase().includes(q)) matchScore = 25;

      if (matchScore > 0) {
        scored.push({ note: n, score: matchScore + sameFolderBonus });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.note.updatedAt - a.note.updatedAt;
    });

    return {
      wikiSuggestions: scored.slice(0, 12).map((s) => s.note),
      wikiTotalMatches: scored.length,
    };
  }, [allNotes, note.filePath, note.id, wikiMenu.query]);

  const wikiOptions = useMemo(() => {
    const list = wikiSuggestions.map((n) => ({
      key: n.id,
      title: n.title,
      subtitle: n.filePath,
      isNew: false,
    }));
    const q = wikiMenu.query.trim();
    const hasExact = wikiSuggestions.some(
      (n) => n.title.normalize('NFC').toLowerCase() === q.normalize('NFC').toLowerCase()
    );
    if (q && !hasExact) {
      list.push({
        key: '__new__',
        title: q,
        subtitle: '새 노트로 연결 만들기',
        isNew: true,
      });
    }
    return list;
  }, [wikiMenu.query, wikiSuggestions]);

  const insertSelectedWikiLink = useCallback(
    (targetTitle: string) => {
      if (!editor || !targetTitle.trim()) return;
      const chain = wikiMenu.open
        ? editor.chain().focus().deleteRange({ from: wikiMenu.from, to: wikiMenu.to })
        : editor.chain().focus();
      chain.insertWikiLink(targetTitle.trim()).insertContent(' ').run();
      setWikiMenu((prev) => ({ ...prev, open: false }));
    },
    [editor, wikiMenu.from, wikiMenu.open, wikiMenu.to]
  );

  // Wire keyboard navigation (ArrowUp / ArrowDown / Enter / Escape) for active popup menu
  useEffect(() => {
    menuKeyHandlerRef.current = (event: KeyboardEvent) => {
      if (wikiMenu.open && wikiOptions.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setWikiMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex + 1) % wikiOptions.length,
          }));
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setWikiMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex - 1 + wikiOptions.length) % wikiOptions.length,
          }));
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault();
          const picked = wikiOptions[wikiMenu.selectedIndex] ?? wikiOptions[0];
          if (picked) insertSelectedWikiLink(picked.title);
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setWikiMenu((prev) => ({ ...prev, open: false }));
          return true;
        }
      }

      if (slashMenu.open && slashItems.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setSlashMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex + 1) % slashItems.length,
          }));
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSlashMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex - 1 + slashItems.length) % slashItems.length,
          }));
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const picked = slashItems[slashMenu.selectedIndex] ?? slashItems[0];
          if (picked) {
            picked.run();
            setSlashMenu((prev) => ({ ...prev, open: false }));
          }
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setSlashMenu((prev) => ({ ...prev, open: false }));
          return true;
        }
      }

      return false;
    };
  }, [
    insertSelectedWikiLink,
    slashItems,
    slashMenu.open,
    slashMenu.selectedIndex,
    wikiMenu.open,
    wikiMenu.selectedIndex,
    wikiOptions,
  ]);

  const convertSelectionToWikiLink = () => {
    if (!editor || !selectionBar.selectedText) return;
    const { from, to } = editor.state.selection;
    editor
      .chain()
      .focus()
      .deleteRange({ from, to })
      .insertWikiLink(selectionBar.selectedText)
      .run();
    setSelectionBar((prev) => ({ ...prev, visible: false }));
  };

  const renderSlashIcon = (icon: SlashCommandItem['icon']) => {
    switch (icon) {
      case 'h1':
        return <Heading1 className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'h2':
        return <Heading2 className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'h3':
        return <Heading3 className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'todo':
        return <CheckSquare className="h-4 w-4 text-[var(--accent)]" />;
      case 'list':
        return <List className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'quote':
        return <Quote className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'code':
        return <Code className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'hr':
        return <Minus className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'attachment':
        return <Paperclip className="h-4 w-4 text-[var(--text-secondary)]" />;
      case 'template':
        return <LayoutTemplate className="h-4 w-4 text-[var(--accent)]" />;
    }
  };

  const handleAttachFiles = useCallback(
    async (files: FileList | File[]) => {
      const vaultId = useNoteStore.getState().vaultId;
      if (!editor || !vaultId || readOnlyRef.current) return;
      for (const file of Array.from(files)) {
        try {
          const saved = await vaultAdapter.saveAttachment(
            note.filePath, file.name, new Uint8Array(await file.arrayBuffer()), vaultId
          );
          const state = useNoteStore.getState();
          if (state.activeNoteId !== note.id || state.vaultId !== vaultId ||
              state.notes.find(n => n.id === note.id)?.filePath !== note.filePath ||
              readOnlyRef.current || editor.isDestroyed) return;
          const alt = file.name.replace(/[\[\]\r\n]/g, '-');
          const content = saved.mimeType.startsWith('image/')
            ? { type: 'image', attrs: { src: saved.markdownLink, alt } }
            : { type: 'text', text: '📎 ' + alt, marks: [{ type: 'link', attrs: { href: saved.markdownLink } }] };
          editor.chain().focus().insertContent([content, { type: 'hardBreak' }]).run();
          setAttachNotice(
            saved.ocrStatus === 'pending'
              ? `${file.name} 첨부됨 · 백그라운드 OCR 색인 중`
              : `${file.name} 첨부됨 (${saved.relPath})`
          );
        } catch (error) {
          setAttachNotice(error instanceof Error ? error.message : '첨부파일 저장 실패');
        }
      }
    },
    [editor, note.id, note.filePath]
  );

  return (
    <div
      data-keyboard-visible={!!keyboard}
      className="relative flex flex-1 flex-col"
      onClickCapture={async (e) => {
        const link = (e.target as Element).closest('a')?.getAttribute('href');
        if (!link || !/^(?:\.\/)?assets\//.test(link)) return;
        e.preventDefault();
        try {
          const data = await readEditorAsset(link);
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([data.slice()]));
          a.download = decodeURI(link.split('/').pop()!);
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch {
          setAttachNotice('첨부파일을 불러올 수 없습니다.');
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          void handleAttachFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,.pdf"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleAttachFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      {attachNotice && <p role="status" className="mb-2 break-words text-xs text-[var(--accent)]">{attachNotice}</p>}
      <EditorContent editor={editor} />
      {keyboard && editorFocused && editor && (
        <>
          <div aria-hidden="true" className="shrink-0" style={{ height: keyboard.bottom + 48 }} />
          <KeyboardToolbar bottom={keyboard.bottom}
            onBlocks={() => {
              const pos = editor.state.selection.from;
              setWikiMenu(menu => ({ ...menu, open: false }));
              setSlashMenu({ open: true, query: '', from: pos, to: pos, selectedIndex: 0 });
            }}
            onLink={() => {
              const pos = editor.state.selection.from;
              setSlashMenu(menu => ({ ...menu, open: false }));
              setWikiMenu({ open: true, query: '', from: pos, to: pos, selectedIndex: 0 });
            }}
            onChecklist={() => editor.chain().focus().toggleTaskList().run()}
            onQuote={() => editor.chain().focus().toggleBlockquote().run()}
            onAttachment={() => fileInputRef.current?.click()}
          />
        </>
      )}

      {/* Clean Canvas Selection Floating Toolbar */}
      {!readOnly && !keyboard && selectionBar.visible && editor && (
        <div
          style={{
            top: selectionBar.top,
            left: selectionBar.left,
            boxShadow: 'var(--shadow-popover)',
          }}
          className="fixed z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1"
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={`rounded p-1.5 transition-colors hover:bg-[var(--bg-subtle)] ${
              editor.isActive('bold')
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)]'
            }`}
            title="굵게"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={`rounded p-1.5 transition-colors hover:bg-[var(--bg-subtle)] ${
              editor.isActive('italic')
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)]'
            }`}
            title="기울임"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={`rounded p-1.5 transition-colors hover:bg-[var(--bg-subtle)] ${
              editor.isActive('strike')
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)]'
            }`}
            title="취소선"
          >
            <Strikethrough className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleCode().run()}
            className={`rounded p-1.5 transition-colors hover:bg-[var(--bg-subtle)] ${
              editor.isActive('code')
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)]'
            }`}
            title="인라인 코드"
          >
            <Code className="h-3.5 w-3.5" />
          </button>
          <div className="mx-1 h-4 w-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            onClick={convertSelectionToWikiLink}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
            title="선택한 텍스트를 [[위키링크]]로 연결"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>노트 연결</span>
          </button>
        </div>
      )}

      {slashMenu.open && slashItems.length > 0 && (
        <div
          style={{ boxShadow: 'var(--shadow-popover)', bottom: keyboard ? keyboard.bottom + 50 : 'max(2rem, env(safe-area-inset-bottom))' }}
          className="fixed left-1/2 z-40 w-80 max-w-[92vw] -translate-x-1/2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5"
        >
          <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
            <span>블록 & 템플릿 삽입</span>
            <span className="font-mono text-[10px]">↑↓ · ↵</span>
          </div>
          <div className="max-h-64 overflow-y-auto" style={keyboard ? { maxHeight: Math.max(80, keyboard.height - 112) } : undefined}>
            {slashItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() =>
                  setSlashMenu((prev) => ({ ...prev, selectedIndex: idx }))
                }
                onMouseDown={(e) => {
                  e.preventDefault();
                  item.run();
                  setSlashMenu((prev) => ({ ...prev, open: false }));
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  idx === slashMenu.selectedIndex
                    ? 'bg-[var(--bg-active)]'
                    : 'hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                  {renderSlashIcon(item.icon)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                    {item.label}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                    {item.description}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {wikiMenu.open && (
        <div
          style={{ boxShadow: 'var(--shadow-popover)', bottom: keyboard ? keyboard.bottom + 50 : 'max(2rem, env(safe-area-inset-bottom))' }}
          className="fixed left-1/2 z-40 w-96 max-w-[92vw] -translate-x-1/2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2"
        >
          <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] font-medium text-[var(--accent)]">
            <span>
              [[ 위키링크 연결 · {wikiTotalMatches}건
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-[var(--text-muted)]">↑↓ · ↵ · ESC</span>
              <button
                type="button"
                onClick={() => setWikiMenu((prev) => ({ ...prev, open: false }))}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Built-in Search Input for 1,000+ notes */}
          <div className="mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              ref={wikiSearchInputRef}
              onFocus={() => setWikiSearchFocused(true)}
              onBlur={() => setWikiSearchFocused(false)}
              value={wikiMenu.query}
              onChange={(e) =>
                setWikiMenu((prev) => ({
                  ...prev,
                  query: e.target.value,
                  selectedIndex: 0,
                }))
              }
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setWikiMenu((prev) => ({
                    ...prev,
                    selectedIndex:
                      wikiOptions.length > 0
                        ? (prev.selectedIndex + 1) % wikiOptions.length
                        : 0,
                  }));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setWikiMenu((prev) => ({
                    ...prev,
                    selectedIndex:
                      wikiOptions.length > 0
                        ? (prev.selectedIndex - 1 + wikiOptions.length) % wikiOptions.length
                        : 0,
                  }));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const picked = wikiOptions[wikiMenu.selectedIndex] ?? wikiOptions[0];
                  if (picked) insertSelectedWikiLink(picked.title);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setWikiMenu((prev) => ({ ...prev, open: false }));
                  editor?.commands.focus();
                }
              }}
              placeholder="제목, 폴더명, 본문 키워드로 검색..."
              className="flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
            />
          </div>

          <div className="max-h-60 overflow-y-auto" style={keyboard ? { maxHeight: Math.max(64, keyboard.height - 160) } : undefined}>
            {wikiOptions.map((opt, idx) => (
              <button
                key={opt.key}
                type="button"
                onMouseEnter={() =>
                  setWikiMenu((prev) => ({ ...prev, selectedIndex: idx }))
                }
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertSelectedWikiLink(opt.title);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  idx === wikiMenu.selectedIndex
                    ? 'bg-[var(--accent-soft)]'
                    : 'hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <FileText
                  className={`h-3.5 w-3.5 shrink-0 ${
                    opt.isNew ? 'text-emerald-600' : 'text-[var(--accent)]'
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                    {opt.isNew ? `+ 새 링크: [[${opt.title}]]` : opt.title}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                    {opt.subtitle}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
