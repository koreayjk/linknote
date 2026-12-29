import { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Lock,
  Moon,
  Server,
  Settings,
  Sun,
  UserCheck,
  X,
} from 'lucide-react';
import { useFolderSyncStore } from '../../features/sync/folderSyncStore';
import { useNoteStore } from '../../stores/noteStore';

interface SettingsModalProps {
  open: boolean;
  theme: 'light' | 'dark';
  vaultPath: string;
  onToggleTheme: () => void;
  onChooseVault: () => void;
  onOpenAccount: () => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  theme,
  vaultPath,
  onToggleTheme,
  onChooseVault,
  onOpenAccount,
  onClose,
}: SettingsModalProps) {
  const {
    activeVaultId,
    serverUrl,
    authToken,
    defaultSpaceId,
    personalSpaceId,
    userEmail,
    userName,
    folders: syncFolders,
    excludedNoteIds,
    getExcludedFolderPaths,
    getExcludedNoteCount,
    setConnectionSettings,
  } = useFolderSyncStore();
  void syncFolders;
  void excludedNoteIds;

  const [showToken, setShowToken] = useState(false);
  const [copiedField, setCopiedField] = useState<'token' | 'space' | null>(null);

  if (!open) return null;

  const excludedFolders = getExcludedFolderPaths(activeVaultId);
  const excludedNoteCount = getExcludedNoteCount(activeVaultId);

  const copyText = async (value: string, field: 'token' | 'space') => {
    if (!value || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setCopiedField(field);
    window.setTimeout(() => setCopiedField(null), 1500);
  };

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="max-h-[88vh] w-full max-w-xl overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">설정</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. General & Appearance */}
        <section className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-3 text-xs font-semibold text-[var(--text-primary)]">
            일반 · 화면 · 저장소
          </div>
          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
              <div>
                <div className="font-medium text-[var(--text-primary)]">화면 테마</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {theme === 'light' ? '라이트 모드 (Clean Canvas)' : '다크 모드 (Warm Charcoal)'}
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleTheme}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              >
                {theme === 'light' ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
                <span>{theme === 'light' ? '다크로 전환' : '라이트로 전환'}</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--text-primary)]">로컬 Vault 폴더</div>
                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {vaultPath}
                </div>
              </div>
              <button
                type="button"
                onClick={onChooseVault}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>변경</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--text-primary)]">계정 · 팀 초대</div>
                <div className="truncate text-[11px] text-[var(--text-muted)]">
                  {userEmail ? `${userName} (${userEmail})` : '로그인되지 않음 (완전 오프라인)'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAccount();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft-hover)]"
              >
                <UserCheck className="h-3.5 w-3.5" />
                <span>{userEmail ? '계정 관리' : '로그인'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* 2. Sync Exclusions Summary */}
        <section className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Lock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>동기화 제외 목록 (이 기기에만 보관)</span>
          </div>
          {excludedFolders.length === 0 && excludedNoteCount === 0 ? (
            <p className="text-[11px] text-[var(--text-muted)]">
              제외된 폴더나 노트가 없습니다. 로그인 상태에서는 모든 노트가 자동 동기화됩니다.
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {excludedFolders.map((fp) => (
                <div
                  key={fp || '__root__'}
                  className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5"
                >
                  <span className="font-medium text-[var(--text-primary)]">
                    폴더 · {fp || '(루트)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void useNoteStore.getState().toggleFolderExcluded(fp, false)}
                    className="rounded px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                  >
                    다시 동기화
                  </button>
                </div>
              ))}
              {excludedNoteCount > 0 && (
                <div className="text-[11px] text-[var(--text-secondary)]">
                  개별 제외된 노트 {excludedNoteCount}개 (각 노트 상단에서 바로 해제할 수 있습니다.)
                </div>
              )}
            </div>
          )}
        </section>

        {/* 3. Server Connection & Auth Key (for self-hosting / debugging) */}
        <section className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Server className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>동기화 서버 · 인증 키 (고급)</span>
          </div>
          <p className="mb-3 text-[11px] text-[var(--text-secondary)]">
            기본적으로 자동 연결됩니다. 인증 키 확인이나 자체 운영 서버 연결 시에만 수정하세요.
          </p>

          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] text-[var(--text-secondary)]">Sync 서버 URL</span>
                <input
                  value={serverUrl}
                  onChange={(e) => setConnectionSettings({ serverUrl: e.target.value })}
                  className="mt-1 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-[11px] text-[var(--text-secondary)]">기본 팀 스페이스 ID</span>
                <input
                  value={defaultSpaceId}
                  onChange={(e) => setConnectionSettings({ defaultSpaceId: e.target.value })}
                  className="mt-1 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </label>
            </div>

            {personalSpaceId && (
              <div>
                <span className="text-[11px] text-[var(--text-secondary)]">내 개인 스페이스 ID</span>
                <div className="mt-1 flex items-center gap-1.5">
                  <input
                    readOnly
                    value={personalSpaceId}
                    className="min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-secondary)]"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText(personalSpaceId, 'space')}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    {copiedField === 'space' ? (
                      <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedField === 'space' ? '복사됨' : '복사'}</span>
                  </button>
                </div>
              </div>
            )}

            <div>
              <span className="text-[11px] text-[var(--text-secondary)]">
                인증 토큰 (OS 키체인 저장 · 세션 키)
              </span>
              <div className="mt-1 flex items-center gap-1.5">
                <input
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  value={authToken}
                  placeholder="로그인 시 자동 발급됨"
                  onChange={(e) => setConnectionSettings({ authToken: e.target.value })}
                  className="min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1.5 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  title={showToken ? '키 숨기기' : '키 보기'}
                >
                  {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  disabled={!authToken}
                  onClick={() => void copyText(authToken, 'token')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  {copiedField === 'token' ? (
                    <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedField === 'token' ? '복사됨' : '복사'}</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            완료
          </button>
        </div>
      </div>
    </div>
  );
}
