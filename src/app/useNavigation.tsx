import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { type TemplateInitialDraft } from '../components/Modals/TemplateGalleryModal';
import { useTheme } from '../lib/theme';
import { useOnlineStatus } from '../lib/useOnlineStatus';
import { isTauriEnv } from '../lib/vaultAdapter';
import { flushPendingEditorSave, useNoteStore } from '../stores/noteStore';
import { useScreenLayout } from './useScreenLayout';
export type ViewMode = 'home' | 'editor' | 'table' | 'kanban' | 'calendar' | 'graph';
export function useNavigation() {
  const { selectNote, createNote, setQuickOpenVisible } = useNoteStore(
    useShallow((s) => ({
      selectNote: s.selectNote,
      createNote: s.createNote,
      setQuickOpenVisible: s.setQuickOpenVisible,
    })),
  );
  const { theme, toggleTheme } = useTheme();
  const isOnline = useOnlineStatus();
  const layout = useScreenLayout();
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(true);
  const leftSidebarOpen = layout === 'desktop' ? desktopSidebarOpen : layout === 'tablet' ? drawerOpen : mobileListOpen;
  const setLeftSidebarOpen = layout === 'desktop' ? setDesktopSidebarOpen : layout === 'tablet' ? setDrawerOpen : setMobileListOpen;
  const [desktopRightOpen, setDesktopRightOpen] = useState(true);
  const [compactRightOpen, setCompactRightOpen] = useState(false);
  const rightPanelOpen = layout === 'desktop' ? desktopRightOpen : compactRightOpen;
  const setRightPanelOpen = layout === 'desktop' ? setDesktopRightOpen : setCompactRightOpen;
  const openWorkspace = useCallback(() => {
    setMobileListOpen(false);
    setDrawerOpen(false);
    setCompactRightOpen(false);
  }, []);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<TemplateInitialDraft | null>(null);
  const [viewMode, updateViewMode] = useState<ViewMode>('editor');
  const setViewMode = useCallback((mode: ViewMode) => {
    updateViewMode(mode);
    openWorkspace();
  }, [openWorkspace]);
  const [webClipperOpen, setWebClipperOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(() => window.location.hash.startsWith('#signup=') || new URLSearchParams(location.search).has('invite'));
  useEffect(() => {
    const openSignup = () => {
      if (window.location.hash.startsWith('#signup=')) setAccountOpen(true);
    };
    window.addEventListener('hashchange', openSignup);
    return () => window.removeEventListener('hashchange', openSignup);
  }, []);
  const [trashOpen, setTrashOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // H-05 Fix: Abort view/note transitions if flushing pending editor draft fails
  const flushBeforeTransition = useCallback(async (): Promise<boolean> => {
    try {
      await flushPendingEditorSave();
      return true;
    } catch {
      return false;
    }
  }, []);

  const switchViewMode = useCallback(
    async (nextMode: ViewMode) => {
      if (!(await flushBeforeTransition())) return;
      setViewMode(nextMode);
    },
    [flushBeforeTransition, setViewMode],
  );

  const handleSelectNote = useCallback(
    async (noteId: string, openEditor = false) => {
      if (!(await flushBeforeTransition())) return;

      await selectNote(noteId);
      if (openEditor && useNoteStore.getState().activeNoteId === noteId) setViewMode('editor');
    },
    [flushBeforeTransition, selectNote, setViewMode],
  );
  const showNoteList = async () => {
    if (await flushBeforeTransition()) setLeftSidebarOpen(true);
  };

  useEffect(() => {
    const isDesktopApp = isTauriEnv();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const key = e.key.toLowerCase();

      // Safe cross-platform shortcuts that do not override macOS Safari system shortcuts
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && key === 'k') {
        e.preventDefault();
        setQuickOpenVisible(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '\\') {
        e.preventDefault();
        setLeftSidebarOpen((v) => !v);
        return;
      }

      // In web browsers (Safari/Chrome), NEVER hijack Cmd+N / Cmd+Shift+N / Cmd+G.
      // Use Option/Alt (⌥) or Ctrl+Shift instead; reserve Cmd+N/G for the native Tauri app.
      if (isDesktopApp) {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'n') {
          e.preventDefault();
          setQuickCaptureOpen(true);
        } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === 'n') {
          e.preventDefault();
          void (async () => {
            if (!(await flushBeforeTransition())) return;
            setViewMode('editor');
            await createNote('새 노트');
          })();
        } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === 'g') {
          e.preventDefault();
          void switchViewMode(viewMode === 'graph' ? 'editor' : 'graph');
        }
      } else {
        if (e.altKey && e.shiftKey && !e.metaKey && key === 'n') {
          e.preventDefault();
          setQuickCaptureOpen(true);
        } else if (e.altKey && !e.shiftKey && !e.metaKey && key === 'n') {
          e.preventDefault();
          void (async () => {
            if (!(await flushBeforeTransition())) return;
            setViewMode('editor');
            await createNote('새 노트');
          })();
        } else if (e.altKey && !e.shiftKey && !e.metaKey && key === 'g') {
          e.preventDefault();
          void switchViewMode(viewMode === 'graph' ? 'editor' : 'graph');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createNote, flushBeforeTransition, setQuickOpenVisible, switchViewMode, viewMode, setLeftSidebarOpen, setViewMode]);
  return {
    layout,
    showNoteList,
    theme,
    toggleTheme,
    isOnline,
    handleSelectNote,
    flushBeforeTransition,
    switchViewMode,
    leftSidebarOpen,
    setLeftSidebarOpen,
    rightPanelOpen,
    setRightPanelOpen,
    templateGalleryOpen,
    setTemplateGalleryOpen,
    templateDraft,
    setTemplateDraft,
    viewMode,
    setViewMode,
    webClipperOpen,
    setWebClipperOpen,
    quickCaptureOpen,
    setQuickCaptureOpen,
    shareOpen,
    setShareOpen,
    accountOpen,
    setAccountOpen,
    trashOpen,
    setTrashOpen,
    historyOpen,
    setHistoryOpen,
    exportOpen,
    setExportOpen,
    backupOpen,
    setBackupOpen,
    settingsOpen,
    setSettingsOpen,
  };
}
export type Navigation = ReturnType<typeof useNavigation>;
