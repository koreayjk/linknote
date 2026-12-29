import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { isTauriEnv } from '../lib/vaultAdapter';
import { useNoteStore, scheduleNoteAttachments } from '../stores/noteStore';
export function useVaultLifecycle(isOnline: boolean) {
  const { initVault, refreshIndexState, refreshChangedPaths } = useNoteStore(
    useShallow((s) => ({
      initVault: s.initVault,
      refreshIndexState: s.refreshIndexState,
      refreshChangedPaths: s.refreshChangedPaths,
    })),
  );
  const userEmail = useFolderSyncStore(s => s.userEmail);
  // Reconnect active note WS when returning to this browser tab (Safari suspends background WS)
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && userEmail) {
        void useNoteStore.getState().reconnectSyncNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [userEmail]);

  const wasOnlineRef = useRef(isOnline);
  useEffect(() => {
    if (!wasOnlineRef.current && isOnline && userEmail) {
      void useNoteStore.getState().reconnectSyncNow();
    }
    wasOnlineRef.current = isOnline;
  }, [isOnline, userEmail]);
  useEffect(() => {
    initVault();
  }, [initVault]);

  // Sync across tabs in the same browser profile when localStorage changes
  useEffect(() => {
    if (isTauriEnv()) return;
    const onStorage = (e: StorageEvent) => {
      if (!e.key) return;
      if (e.key.startsWith('linknote_demo_vault_v3:')) {
        void refreshIndexState();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [refreshIndexState]);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ paths?: string[] } | null>('vault:changed', (event) => {
      const paths = event.payload?.paths ?? [];
      void refreshChangedPaths(paths);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        if (!disposed)
          useNoteStore.setState({ conflictMessage: 'Vault 변경 감시를 시작하지 못했습니다.' });
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshChangedPaths]);
}

// Keep frequent editor updates out of the app shell.
export function AttachmentSync({ online }: { online: boolean }) {
  const { vaultId, notes } = useNoteStore(
    useShallow((s) => ({ vaultId: s.vaultId, notes: s.notes })),
  );
  const policy = useFolderSyncStore(
    useShallow((s) => [
      s.authToken,
      s.folders,
      s.excludedNoteIds,
      s.vaultAutoSync,
      s.personalSpaceId,
      s.serverUrl,
    ]),
  );
  useEffect(() => {
    if (!vaultId || !online) return;
    const timer = window.setTimeout(() => scheduleNoteAttachments(vaultId, notes), 250);
    return () => window.clearTimeout(timer);
  }, [online, vaultId, notes, policy]);
  return null;
}
