import { deriveFolderPath } from '../../features/database/frontmatterProps';
import { useFolderSyncStore } from '../../features/sync/folderSyncStore';
import { useRef, useState } from 'react';
import { Cloud, Download, HardDrive, Upload, X } from 'lucide-react';
import {
  buildVaultBackupBundle,
  downloadBackupBundleFile,
  loadBackupConfig,
  parseBackupBundleJson,
  saveBackupConfig,
  uploadBundleToGoogleDrive,
  type GoogleDriveBackupConfig,
  type VaultBackupBundle,
} from '../../features/backup/googleDriveBackup';
import { flushPendingEditorSave, useNoteStore } from '../../stores/noteStore';
import type { NoteDocument } from '../../types';

interface GoogleDriveBackupModalProps {
  open: boolean;
  vaultPath: string;
  vaultId: string | null;
  notes: NoteDocument[];
  onClose: () => void;
  onRestoreBundle: (bundle: VaultBackupBundle) => Promise<number>;
}

export function GoogleDriveBackupModal({
  open,
  vaultPath,
  vaultId,
  notes,
  onClose,
  onRestoreBundle,
}: GoogleDriveBackupModalProps) {
  const [config, setConfig] = useState<GoogleDriveBackupConfig>(() => loadBackupConfig());
  const { userEmail, authToken, driveSession, googleLogin } = useFolderSyncStore();
  const driveReady = !!authToken && driveSession && driveSession.email === userEmail &&
    driveSession.expiresAt > Date.now() + 30000;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const updateConfig = (patch: Partial<GoogleDriveBackupConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    saveBackupConfig(next);
  };

  const connectDrive = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await googleLogin();
      void useNoteStore.getState().syncActiveManifests();
      setStatus(useFolderSyncStore.getState().driveSession
        ? 'Drive 연결 완료. 아래에서 백업을 시작하세요.'
        : 'Google Drive 권한이 필요합니다.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Google 로그인 실패');
    } finally {
      setBusy(false);
    }
  };

  const handleBackup = async (drive: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      await flushPendingEditorSave();
      const snapshot = useNoteStore.getState();
      if (!vaultId || vaultId !== snapshot.vaultId) throw new Error('백업 대상 Vault를 확인해 주세요.');
      const sync = useFolderSyncStore.getState();
      const selected = drive ? snapshot.notes.filter(note => {
        const folder = deriveFolderPath(note.filePath);
        const cfg = sync.getFolderConfig(folder, vaultId);
        if (cfg.syncMode !== 'cloud_private' || cfg.spaceId !== sync.personalSpaceId ||
            sync.isNoteExcluded(note.id, vaultId)) return false;
        const parts = folder.split('/');
        return !parts.some((_, index) =>
          sync.getFolderConfig(parts.slice(0, index + 1).join('/'), vaultId).syncMode === 'cloud_shared'
        );
      }) : snapshot.notes;
      if (drive && !selected.length) throw new Error('백업할 개인 노트가 없습니다.');
      const bundle = await buildVaultBackupBundle(vaultPath, selected, config.includeAttachments, vaultId);
      if (useNoteStore.getState().vaultId !== vaultId) throw new Error('백업 대상 Vault가 변경되었습니다.');
      const details = bundle.version === 2 && bundle.includeAttachments
        ? `첨부 원본 ${bundle.attachments.length}건` : '첨부 링크만 포함';
      if (drive) {
        if (!driveSession || driveSession !== useFolderSyncStore.getState().driveSession ||
            driveSession.expiresAt <= Date.now() + 30000) {
          throw new Error('Google 계정을 다시 연결해 주세요.');
        }
        const uploaded = await uploadBundleToGoogleDrive(driveSession.token, bundle);
        setStatus(`Google Drive에 ${uploaded.name} 저장 완료 · ${details}`);
      } else {
        downloadBackupBundleFile(bundle);
        setStatus(`노트 ${bundle.noteCount}건 다운로드 시작 · ${details}`);
      }
      updateConfig({ lastBackupAt: Date.now(), lastBackupNoteCount: bundle.noteCount });
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '백업에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreFile = async (file: File) => {
    setBusy(true);
    setStatus(null);
    try {
      const text = await file.text();
      const bundle = parseBackupBundleJson(text);
      const restoredCount = await onRestoreBundle(bundle);
      const originals = bundle.version === 2 ? bundle.attachments.length : 0;
      setStatus(`노트 ${restoredCount}건 복원 · 중복 ${bundle.noteCount - restoredCount}건 건너뜀 · 첨부 원본 ${originals}건`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '복원에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={busy ? undefined : onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-lg rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              구글 드라이브 & 전체 백업 · 복원
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-[var(--text-secondary)]">
          백업은 암호화되지 않은 JSON 파일입니다. 복원할 때 같은 폴더에 제목과 내용이 같은 노트는 건너뛰고, 내용이 다르면 새 노트로 저장합니다.
        </p>

        <label className="mb-3 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            disabled={busy}
            checked={config.includeAttachments}
            onChange={(e) => updateConfig({ includeAttachments: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          파일 및 Drive 백업에 연결된 첨부 원본 포함 (해제 시 링크만 저장)
        </label>

        {/* Option 1: Instant File Backup & Restore */}
        <div className="mb-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-3.5">
          <div className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
            1. 즉시 전체 백업 / 복원 (구글 드라이브·iCloud 폴더에 저장 가능)
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleBackup(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>전체 백업 저장 ({notes.length}건)</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>백업 파일에서 복원</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleRestoreFile(file);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>

        {/* Option 2: Direct Google Drive API Upload */}
        <div className="mb-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>2. 개인 Google Drive 백업</span>
            </span>

          </div>
          <p className="mb-2 text-xs text-[var(--text-secondary)]">
            {authToken && userEmail ? userEmail : '계정 메뉴에서 먼저 로그인하세요.'}
            <br />개인 공간에 동기화하는 노트만 저장합니다. 공유 폴더와 동기화 제외 노트는 건너뜁니다.
          </p>
          <div className="flex flex-wrap gap-2">
            {userEmail && authToken && (
              <button type="button" disabled={busy} onClick={() => void connectDrive()}
                className="rounded-lg border border-[var(--border-hairline)] px-3 py-2 text-xs text-[var(--text-primary)]">
                {driveReady ? 'Google 다시 연결' : 'Google Drive 연결'}
              </button>
            )}
            {driveReady && (
              <button type="button" disabled={busy} onClick={() => void handleBackup(true)}
                className="rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-medium text-white">
                {busy ? '처리 중…' : '내 Drive에 백업'}
              </button>
            )}
          </div>
          {config.lastBackupAt && (
            <div className="mt-2 text-[11px] text-[var(--text-muted)]">
              마지막 백업: {new Date(config.lastBackupAt).toLocaleString('ko-KR')} (
              {config.lastBackupNoteCount}건)
            </div>
          )}
        </div>

        {status && (
          <div role="status" className="mb-3 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent)]">
            {status}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg border border-[var(--border-hairline)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
