import { isTauriEnv } from './lib/vaultAdapter';
import { Sidebar } from './app/Sidebar';
import { Workspace } from './app/Workspace';
import { ModalHost } from './app/ModalHost';
import { useNavigation } from './app/useNavigation';
import { useVaultLifecycle, AttachmentSync } from './app/useVaultLifecycle';

export default function App() {
  const navigation = useNavigation();
  useVaultLifecycle(navigation.isOnline);
  return (
    <div data-macos-titlebar-overlay={isTauriEnv() && import.meta.env.VITE_MACOS_TITLEBAR_OVERLAY === 'true'}
      className="linknote-shell flex h-dvh w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {navigation.layout === 'tablet' && navigation.leftSidebarOpen && (
        <button type="button" aria-label="사이드바 닫기" onClick={() => navigation.setLeftSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-[var(--scrim)]" />
      )}
      {navigation.leftSidebarOpen && <Sidebar navigation={navigation} />}
      <AttachmentSync online={navigation.isOnline} />
      <div className={`relative min-w-0 flex-1 overflow-hidden ${navigation.layout === 'mobile' && navigation.leftSidebarOpen ? 'hidden' : 'flex'}`}
        inert={navigation.layout === 'tablet' && navigation.leftSidebarOpen}>
        <Workspace navigation={navigation} />
      </div>
      <ModalHost navigation={navigation} />
    </div>
  );
}
