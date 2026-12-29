import { completeSignup, signInWithGoogle, type LoginSession, type PendingSignup } from './googleLogin';
import { create } from 'zustand';
import { vaultAdapter } from '../../lib/vaultAdapter';
import type { FolderSyncConfig, FolderSyncMode } from '../../types';
import { ensureRemoteFolderOnServer, type ManifestFolderPolicy } from './spaceManifest';

const LEGACY_SYNC_CONFIG_KEY = 'linknote_folder_sync_v1';
const SYNC_CONFIG_KEY = 'linknote_folder_sync_v2';
const CURRENT_SCHEMA_VERSION = 3;
const KEYCHAIN_ACCOUNT_PREFIX = 'sync-token:';

export const DEFAULT_SYNC_SERVER_URL =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SYNC_SERVER_URL) ||
  'http://127.0.0.1:8787';

export type SyncStatus = 'offline' | 'connecting' | 'synced' | 'conflict';

export interface SyncConflictRecord {
  noteId: string;
  filePath: string;
  conflictFilePath: string;
  diskContent: string;
  detectedAt: number;
}

export interface SyncGroup {
  id: string;
  name: string;
  createdAt: number;
}

export interface InviteLinkRecord {
  code: string;
  spaceId: string;
  groupId: string | null;
  groupName: string | null;
  role: 'reader' | 'editor' | 'admin';
  url: string;
  createdAt: number;
}

export interface PendingVaultSyncPrompt {
  vaultId: string;
  vaultPath: string;
}

interface PersistedSyncState {
  schemaVersion: number;
  serverUrl: string;
  defaultSpaceId: string;
  userName: string;
  userEmail: string | null;
  personalSpaceId: string | null;
  /** Composite key: `${vaultId}::${relativeFolderPath}` */
  folders: Record<string, FolderSyncConfig>;
  /** Composite key: `${vaultId}::${noteId}` -> true when a single note is excluded from sync */
  excludedNoteIds: Record<string, true>;
  groups: SyncGroup[];
  invites: InviteLinkRecord[];
  /** Composite key `${vaultId}::${folderPath}` -> { [groupId]: role } */
  folderGroupRoles: Record<string, Record<string, 'reader' | 'editor' | 'admin' | 'none'>>;
  /** Per-vault auto-sync toggle (defaults to true for primary vault; secondary vaults can opt out). */
  vaultAutoSync: Record<string, boolean>;
  /** First vault that synced on this device, used to detect switching to a second local vault. */
  primarySyncedVaultId: string | null;
  /** Last synced email per vaultId, used to detect cross-account switches on the same vault. */
  lastSyncedEmailByVault: Record<string, string>;
}

const DEFAULT_GROUPS: SyncGroup[] = [
  { id: 'grp-all', name: '전체 멤버', createdAt: 1 },
  { id: 'grp-leaders', name: '관리자·리더', createdAt: 2 },
  { id: 'grp-ops', name: '운영·디자인팀', createdAt: 3 },
];

const DEFAULT_PERSISTED: PersistedSyncState = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  serverUrl: DEFAULT_SYNC_SERVER_URL,
  defaultSpaceId: 'team-space',
  userName: '사용자',
  userEmail: null,
  personalSpaceId: null,
  folders: {},
  excludedNoteIds: {},
  groups: DEFAULT_GROUPS,
  invites: [],
  folderGroupRoles: {},
  vaultAutoSync: {},
  primarySyncedVaultId: null,
  lastSyncedEmailByVault: {},
};

let hydrateInFlight: Promise<void> | null = null;
const logoutCleanupListeners = new Set<() => void>();
const accountChangeListeners = new Set<(email: string | null) => void>();

export class EmailVerificationRequiredError extends Error {
  constructor(message = '이메일 인증 코드가 필요합니다.') {
    super(message);
    this.name = 'EmailVerificationRequiredError';
  }
}

export function registerLogoutCleanup(listener: () => void): () => void {
  logoutCleanupListeners.add(listener);
  return () => {
    logoutCleanupListeners.delete(listener);
  };
}

export function registerAccountChangeListener(
  listener: (email: string | null) => void
): () => void {
  accountChangeListeners.add(listener);
  return () => {
    accountChangeListeners.delete(listener);
  };
}

function notifyAccountChange(email: string | null): void {
  for (const listener of accountChangeListeners) {
    try {
      listener(email);
    } catch {
      // ignore listener errors
    }
  }
}

export function normalizeFolderPath(folderPath: string): string {
  return folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export function folderSyncStorageKey(vaultId: string, folderPath: string): string {
  return `${vaultId}::${normalizeFolderPath(folderPath)}`;
}

function findExcludedAncestor(
  vaultId: string,
  folderPath: string,
  folders: Record<string, FolderSyncConfig>
): string | null {
  const norm = normalizeFolderPath(folderPath);
  if (!norm) {
    // Root ('') never inherits exclusion and never propagates exclusion to named folders.
    return null;
  }
  const parts = norm.split('/').filter(Boolean);
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const ancestor = parts.slice(0, i).join('/');
    const cfg = folders[folderSyncStorageKey(vaultId, ancestor)];
    if (cfg?.excluded === true) {
      return ancestor;
    }
  }
  return null;
}

function keychainAccountFor(serverUrl: string): string {
  const normalized = serverUrl.trim().replace(/\/+$/, '').toLowerCase() || 'default';
  return `${KEYCHAIN_ACCOUNT_PREFIX}${normalized}`;
}

function scrubLegacyPlaintextToken(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (localStorage.getItem(LEGACY_SYNC_CONFIG_KEY)) {
      localStorage.removeItem(LEGACY_SYNC_CONFIG_KEY);
    }
  } catch {
    // ignore
  }
}

function simpleHashHex(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function migrateFoldersToV3(
  rawFolders: Record<string, FolderSyncConfig>
): Record<string, FolderSyncConfig> {
  const next: Record<string, FolderSyncConfig> = {};
  for (const [key, cfg] of Object.entries(rawFolders)) {
    if (!cfg || typeof cfg !== 'object') continue;
    // Drop legacy v2 default/manual local_only entries that were not explicitly excluded.
    if (cfg.syncMode === 'local_only' && cfg.excluded !== true) {
      continue;
    }
    next[key] = { ...cfg };
  }
  return next;
}

function createFreshDefault(): PersistedSyncState {
  return {
    ...DEFAULT_PERSISTED,
    folders: {},
    excludedNoteIds: {},
    groups: [...DEFAULT_GROUPS],
    invites: [],
    folderGroupRoles: {},
    vaultAutoSync: {},
    lastSyncedEmailByVault: {},
  };
}

function loadPersisted(): PersistedSyncState {
  scrubLegacyPlaintextToken();
  if (typeof localStorage === 'undefined') {
    return createFreshDefault();
  }
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    if (!raw) {
      return createFreshDefault();
    }
    const parsed = JSON.parse(raw) as Partial<PersistedSyncState> & { authToken?: unknown };
    const prevVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 2;
    const rawFolders =
      parsed.folders && typeof parsed.folders === 'object' ? { ...parsed.folders } : {};
    const migratedFolders =
      prevVersion < CURRENT_SCHEMA_VERSION ? migrateFoldersToV3(rawFolders) : rawFolders;

    const result: PersistedSyncState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : DEFAULT_PERSISTED.serverUrl,
      defaultSpaceId:
        typeof parsed.defaultSpaceId === 'string'
          ? parsed.defaultSpaceId
          : DEFAULT_PERSISTED.defaultSpaceId,
      userName:
        typeof parsed.userName === 'string' && parsed.userName !== '선교회 멤버'
          ? parsed.userName
          : DEFAULT_PERSISTED.userName,
      userEmail: typeof parsed.userEmail === 'string' ? parsed.userEmail : null,
      personalSpaceId:
        typeof parsed.personalSpaceId === 'string' ? parsed.personalSpaceId : null,
      folders: migratedFolders,
      excludedNoteIds:
        parsed.excludedNoteIds && typeof parsed.excludedNoteIds === 'object'
          ? { ...parsed.excludedNoteIds }
          : {},
      groups:
        Array.isArray(parsed.groups) && parsed.groups.length > 0
          ? parsed.groups.map((g) =>
              g.name === '미디어·찬양팀' ? { ...g, name: '운영·디자인팀' } : g
            )
          : [...DEFAULT_GROUPS],
      invites: Array.isArray(parsed.invites) ? parsed.invites : [],
      folderGroupRoles:
        parsed.folderGroupRoles && typeof parsed.folderGroupRoles === 'object'
          ? { ...parsed.folderGroupRoles }
          : {},
      vaultAutoSync:
        parsed.vaultAutoSync && typeof parsed.vaultAutoSync === 'object'
          ? { ...parsed.vaultAutoSync }
          : {},
      primarySyncedVaultId:
        typeof parsed.primarySyncedVaultId === 'string' ? parsed.primarySyncedVaultId : null,
      lastSyncedEmailByVault:
        parsed.lastSyncedEmailByVault && typeof parsed.lastSyncedEmailByVault === 'object'
          ? { ...parsed.lastSyncedEmailByVault }
          : {},
    };

    if (prevVersion < CURRENT_SCHEMA_VERSION) {
      savePersisted(result);
    }
    return result;
  } catch {
    return createFreshDefault();
  }
}

function savePersisted(state: PersistedSyncState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    // Explicitly whitelist non-secret fields; NEVER write authToken to localStorage.
    const sanitized: PersistedSyncState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      serverUrl: state.serverUrl,
      defaultSpaceId: state.defaultSpaceId,
      userName: state.userName,
      userEmail: state.userEmail,
      personalSpaceId: state.personalSpaceId,
      folders: state.folders,
      excludedNoteIds: state.excludedNoteIds,
      groups: state.groups,
      invites: state.invites,
      folderGroupRoles: state.folderGroupRoles,
      vaultAutoSync: state.vaultAutoSync,
      primarySyncedVaultId: state.primarySyncedVaultId,
      lastSyncedEmailByVault: state.lastSyncedEmailByVault,
    };
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(sanitized));
  } catch {
    // ignore storage quota errors
  }
}

function defaultLocalOnlyConfig(folderPath: string): FolderSyncConfig {
  const norm = normalizeFolderPath(folderPath);
  return {
    folderPath: norm,
    syncMode: 'local_only',
    spaceId: null,
    folderId: norm || 'root',
    role: 'editor',
    excluded: false,
    excludedByAncestor: null,
    updatedAt: 0,
  };
}

interface FolderSyncStore extends PersistedSyncState {
  activeVaultId: string | null;
  /** In-memory only (hydrated from OS Keychain in Tauri, never written to localStorage). */
  authToken: string;
  syncStatus: SyncStatus;
  conflicts: SyncConflictRecord[];
  activeSyncFolderModal: string | null;
  pendingVaultSyncPrompt: PendingVaultSyncPrompt | null;

  setActiveVaultId: (vaultId: string | null) => void;
  setPendingVaultSyncPrompt: (prompt: PendingVaultSyncPrompt | null) => void;
  setVaultAutoSync: (vaultId: string, enabled: boolean) => void;
  isVaultAutoSyncEnabled: (vaultId?: string | null) => boolean;
  hydrateAuthToken: (serverUrl?: string) => Promise<void>;
  setAuthToken: (token: string) => Promise<void>;
  googleLogin: (signup?: { pending: PendingSignup; code: string }) => Promise<PendingSignup | void>;
  driveSession: { token: string; email: string; expiresAt: number } | null;
  requestLoginCode: (
    email: string
  ) => Promise<{ challengeToken: string; expiresAt: number; devCode?: string }>;
  verifyLoginCode: (params: {
    email: string;
    code: string;
    challengeToken: string;
    displayName?: string;
  }) => Promise<{
    personalSpaceId: string;
    ownedTeamSpaceId: string;
    previousVaultEmail: string | null;
  }>;
  quickLogin: (
    email: string,
    displayName?: string
  ) => Promise<{
    personalSpaceId: string;
    mode: 'server' | 'offline';
    previousVaultEmail: string | null;
  }>;
  logout: () => Promise<void>;
  createGroup: (name: string) => Promise<SyncGroup>;
  createInviteLink: (params: {
    groupId: string | null;
    role: 'reader' | 'editor' | 'admin';
  }) => Promise<InviteLinkRecord>;
  joinInviteCode: (
    codeOrUrl: string
  ) => Promise<{ spaceId: string; role: 'reader' | 'editor' | 'admin' }>;
  setFolderGroupRole: (
    folderPath: string,
    groupId: string,
    role: 'reader' | 'editor' | 'admin' | 'none'
  ) => void;
  getFolderGroupRoles: (
    folderPath: string,
    vaultId?: string | null
  ) => Record<string, 'reader' | 'editor' | 'admin' | 'none'>;
  getFolderConfig: (folderPath: string, vaultId?: string | null) => FolderSyncConfig;
  isFolderSynced: (folderPath: string, vaultId?: string | null) => boolean;
  isNoteExcluded: (noteId: string, vaultId?: string | null) => boolean;
  isNoteSynced: (noteId: string, folderPath: string, vaultId?: string | null) => boolean;
  setNoteExcluded: (noteId: string, excluded: boolean, vaultId?: string | null) => void;
  getExcludedNoteCount: (vaultId?: string | null) => number;
  isFolderExcludedByAncestor: (folderPath: string, vaultId?: string | null) => string | null;
  getExcludedFolderPaths: (vaultId?: string | null) => string[];
  setFolderExcluded: (folderPath: string, excluded: boolean, vaultId?: string | null) => void;
  applyRemoteSharedPolicies: (vaultId: string, policies: ManifestFolderPolicy[]) => boolean;
  setFolderSyncMode: (
    folderPath: string,
    syncMode: FolderSyncMode,
    options?: {
      vaultId?: string | null;
      spaceId?: string | null;
      role?: 'reader' | 'editor' | 'admin';
    }
  ) => void;
  setAllFoldersSyncMode: (
    folderPaths: string[],
    syncMode: FolderSyncMode,
    options?: {
      vaultId?: string | null;
      spaceId?: string | null;
      role?: 'reader' | 'editor' | 'admin';
    }
  ) => void;
  setConnectionSettings: (patch: {
    serverUrl?: string;
    authToken?: string;
    defaultSpaceId?: string;
    userName?: string;
  }) => void;
  setSyncStatus: (status: SyncStatus) => void;
  addConflict: (conflict: SyncConflictRecord) => void;
  resolveConflict: (conflictFilePath: string) => void;
  openSyncModal: (folderPath: string | null) => void;
}

export const useFolderSyncStore = create<FolderSyncStore>((set, get) => {
  const initial = loadPersisted();

  const persistFrom = (next: Partial<PersistedSyncState>) => {
    const cur = get();
    savePersisted({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      serverUrl: next.serverUrl ?? cur.serverUrl,
      defaultSpaceId: next.defaultSpaceId ?? cur.defaultSpaceId,
      userName: next.userName ?? cur.userName,
      userEmail: next.userEmail !== undefined ? next.userEmail : cur.userEmail,
      personalSpaceId:
        next.personalSpaceId !== undefined ? next.personalSpaceId : cur.personalSpaceId,
      folders: next.folders ?? cur.folders,
      excludedNoteIds: next.excludedNoteIds ?? cur.excludedNoteIds,
      groups: next.groups ?? cur.groups,
      invites: next.invites ?? cur.invites,
      folderGroupRoles: next.folderGroupRoles ?? cur.folderGroupRoles,
      vaultAutoSync: next.vaultAutoSync ?? cur.vaultAutoSync,
      primarySyncedVaultId:
        next.primarySyncedVaultId !== undefined
          ? next.primarySyncedVaultId
          : cur.primarySyncedVaultId,
      lastSyncedEmailByVault: next.lastSyncedEmailByVault ?? cur.lastSyncedEmailByVault,
    });
  };

  const finishLogin = async (data: LoginSession) => {
    const { userEmail: prevUserEmail, activeVaultId } = get();
    const email = data.email;
    const previousVaultEmail = activeVaultId ? get().lastSyncedEmailByVault[activeVaultId] ?? null : null;
    if (prevUserEmail && prevUserEmail !== email) await get().logout();
    await get().setAuthToken(data.token);
    set({ driveSession: data.drive ? {
      email, token: data.drive.accessToken, expiresAt: Date.now() + data.drive.expiresIn * 1000,
    } : null });

    const nextVaultAutoSync = { ...get().vaultAutoSync };
    const nextLastEmails = { ...get().lastSyncedEmailByVault };
    let nextPrimary = get().primarySyncedVaultId;
    if (activeVaultId) {
      nextVaultAutoSync[activeVaultId] = true;
      nextLastEmails[activeVaultId] = email;
      if (!nextPrimary) nextPrimary = activeVaultId;
    }

    const ownedTeam = data.ownedTeamSpaceId || `team-${data.personalSpaceId.replace(/^personal-/, '')}`;
    const curDefaultSpace = get().defaultSpaceId;
    const nextDefaultSpace =
      !curDefaultSpace ||
      curDefaultSpace === 'team-space' ||
      (prevUserEmail && prevUserEmail !== email && curDefaultSpace.startsWith('team-'))
        ? ownedTeam
        : curDefaultSpace;

    const patch = {
      userEmail: email,
      userName: data.displayName || email.split('@')[0],
      personalSpaceId: data.personalSpaceId,
      defaultSpaceId: nextDefaultSpace,
      vaultAutoSync: nextVaultAutoSync,
      lastSyncedEmailByVault: nextLastEmails,
      primarySyncedVaultId: nextPrimary,
    };
    persistFrom(patch);
    set({ ...patch, syncStatus: 'synced', pendingVaultSyncPrompt: null });
    notifyAccountChange(email);

    return {
      personalSpaceId: data.personalSpaceId,
      ownedTeamSpaceId: ownedTeam,
      previousVaultEmail,
    };
  };

  return {
    ...initial,
    driveSession: null,
    activeVaultId: null,
    authToken: '',
    syncStatus: 'offline',
    conflicts: [],
    activeSyncFolderModal: null,
    pendingVaultSyncPrompt: null,

    setActiveVaultId: (activeVaultId) => set({ activeVaultId }),

    setPendingVaultSyncPrompt: (pendingVaultSyncPrompt) => set({ pendingVaultSyncPrompt }),

    setVaultAutoSync: (vaultId, enabled) => {
      const vaultAutoSync = { ...get().vaultAutoSync, [vaultId]: enabled };
      const primarySyncedVaultId =
        enabled && !get().primarySyncedVaultId ? vaultId : get().primarySyncedVaultId;
      const patch = { vaultAutoSync, primarySyncedVaultId };
      persistFrom(patch);
      set({
        ...patch,
        pendingVaultSyncPrompt:
          get().pendingVaultSyncPrompt?.vaultId === vaultId
            ? null
            : get().pendingVaultSyncPrompt,
      });
    },

    isVaultAutoSyncEnabled: (vaultIdOverride) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return false;
      return get().vaultAutoSync[vaultId] !== false;
    },

    hydrateAuthToken: async (serverUrlOverride) => {
      if (hydrateInFlight) {
        return hydrateInFlight;
      }
      const run = (async () => {
        const targetUrl = serverUrlOverride ?? get().serverUrl;
        try {
          const stored = await vaultAdapter.loadAuthToken(keychainAccountFor(targetUrl));
          if (stored && get().serverUrl === targetUrl && !get().authToken) {
            set({ authToken: stored });
            return;
          }
        } catch {
          // Keep current in-memory token if keychain is unavailable
        }
      })();
      hydrateInFlight = run;
      try {
        await run;
      } finally {
        if (hydrateInFlight === run) {
          hydrateInFlight = null;
        }
      }
    },

    setAuthToken: async (token: string) => {
      const trimmed = token.trim();
      set({ authToken: trimmed, driveSession: null });
      const account = keychainAccountFor(get().serverUrl);
      try {
        if (trimmed) {
          await vaultAdapter.storeAuthToken(account, trimmed);
        } else {
          await vaultAdapter.deleteAuthToken(account);
        }
      } catch {
        // Avoid logging credentials on error
      }
    },

    requestLoginCode: async (rawEmail) => {
      const email = rawEmail.trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('올바른 이메일 주소를 입력해 주세요.');
      }
      const base = get().serverUrl.trim().replace(/\/+$/, '');
      const res = await fetch(`${base}/auth/request-code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        let msg = `인증 코드 요청 실패 (HTTP ${res.status})`;
        try {
          const errData = (await res.json()) as { error?: string };
          if (errData?.error) msg = errData.error;
        } catch {
          // ignore parse error
        }
        throw new Error(msg);
      }
      return (await res.json()) as {
        challengeToken: string;
        expiresAt: number;
        devCode?: string;
      };
    },

    verifyLoginCode: async ({ email: rawEmail, code, challengeToken, displayName }) => {
      const email = rawEmail.trim().toLowerCase();
      const trimmedCode = code.trim();
      if (!email || !trimmedCode || !challengeToken) {
        throw new Error('이메일과 6자리 인증 코드를 입력해 주세요.');
      }

      const name = displayName?.trim() || email.split('@')[0];
      const base = get().serverUrl.trim().replace(/\/+$/, '');
      const res = await fetch(`${base}/auth/verify-code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          code: trimmedCode,
          challengeToken,
          displayName: name,
        }),
      });
      if (!res.ok) {
        let msg = `인증 코드 확인 실패 (HTTP ${res.status})`;
        try {
          const errData = (await res.json()) as { error?: string };
          if (errData?.error) msg = errData.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      const data = await res.json() as LoginSession;
      return finishLogin({ ...data, email });
    },

    googleLogin: async (signup) => {
      const { serverUrl, activeVaultId, userEmail, authToken } = get();
      if (signup && (userEmail || authToken)) throw new Error('먼저 기존 계정에서 로그아웃해 주세요.');
      const data = signup
        ? await completeSignup(serverUrl, signup.pending, signup.code)
        : await signInWithGoogle(serverUrl, userEmail);
      const current = get();
      if (current.serverUrl !== serverUrl || current.activeVaultId !== activeVaultId ||
          current.userEmail !== userEmail || current.authToken !== authToken) {
        throw new Error('로그인 중 계정 또는 보관함이 변경되었습니다.');
      }
      if ('signupToken' in data) return data;
      if (userEmail && authToken) {
        if (!data.drive) throw new Error('백업하려면 Google Drive 접근에 동의해 주세요.');
        set({ driveSession: { email: userEmail, token: data.drive.accessToken,
          expiresAt: Date.now() + data.drive.expiresIn * 1000 } });
      } else {
        await finishLogin(data);
      }
    },

    quickLogin: async (rawEmail, displayName) => {
      const email = rawEmail.trim().toLowerCase();
      if (!email || !email.includes('@')) {
        throw new Error('올바른 이메일 주소를 입력해 주세요.');
      }
      const name = displayName?.trim() || email.split('@')[0];
      const base = get().serverUrl.trim().replace(/\/+$/, '');

      // M-08 & H-09 Fix: Cleanly clear previous account's credentials/sessions before switching accounts
      const prevUserEmail = get().userEmail;
      if (prevUserEmail && prevUserEmail !== email) {
        await get().logout();
      }

      const activeVaultId = get().activeVaultId;
      const previousVaultEmail = activeVaultId
        ? get().lastSyncedEmailByVault[activeVaultId] ?? null
        : null;

      const buildVaultTrackingPatch = (ownedTeamSpaceId?: string) => {
        const nextVaultAutoSync = { ...get().vaultAutoSync };
        const nextLastEmails = { ...get().lastSyncedEmailByVault };
        let nextPrimary = get().primarySyncedVaultId;
        if (activeVaultId) {
          nextVaultAutoSync[activeVaultId] = true;
          nextLastEmails[activeVaultId] = email;
          if (!nextPrimary) nextPrimary = activeVaultId;
        }
        const curDefaultSpace = get().defaultSpaceId;
        const nextDefaultSpace =
          ownedTeamSpaceId &&
          (!curDefaultSpace ||
            curDefaultSpace === 'team-space' ||
            (prevUserEmail && prevUserEmail !== email && curDefaultSpace.startsWith('team-')))
            ? ownedTeamSpaceId
            : curDefaultSpace;
        return {
          defaultSpaceId: nextDefaultSpace,
          vaultAutoSync: nextVaultAutoSync,
          lastSyncedEmailByVault: nextLastEmails,
          primarySyncedVaultId: nextPrimary,
        };
      };

      let res: Response;
      try {
        res = await fetch(`${base}/auth/quick-login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, displayName: name }),
        });
      } catch {
        // Genuine network error (offline / local server unreachable): clear any stale token
        // and create a local-only offline profile.
        await get().setAuthToken('');
        const personalSpaceId = `personal-${simpleHashHex(email)}`;
        const patch = {
          userEmail: email,
          userName: name,
          personalSpaceId,
          ...buildVaultTrackingPatch(`team-${simpleHashHex(email)}`),
        };
        persistFrom(patch);
        set({ ...patch, syncStatus: 'offline', pendingVaultSyncPrompt: null });
        notifyAccountChange(email);
        return { personalSpaceId, mode: 'offline', previousVaultEmail };
      }

      // M-08 Fix: NEVER treat an HTTP server rejection (400/401/403/500) as a valid offline login!
      if (!res.ok) {
        let errCode: string | undefined;
        let errMsg = `로그인 실패 (HTTP ${res.status})`;
        try {
          const errBody = (await res.json()) as { error?: string; code?: string };
          errCode = errBody?.code;
          if (errBody?.error) errMsg = errBody.error;
        } catch {
          // ignore
        }
        if (res.status === 403 && errCode === 'EMAIL_VERIFICATION_REQUIRED') {
          throw new EmailVerificationRequiredError(
            '운영 서버에서는 이메일 6자리 인증 코드가 필요합니다.'
          );
        }
        throw new Error(errMsg);
      }

      const data = (await res.json()) as {
        personalSpaceId: string;
        ownedTeamSpaceId?: string;
        token: string;
        displayName: string;
      };
      await get().setAuthToken(data.token);
      const patch = {
        userEmail: email,
        userName: data.displayName || name,
        personalSpaceId: data.personalSpaceId,
        ...buildVaultTrackingPatch(data.ownedTeamSpaceId),
      };
      persistFrom(patch);
      set({ ...patch, syncStatus: 'synced', pendingVaultSyncPrompt: null });
      notifyAccountChange(email);
      return {
        personalSpaceId: data.personalSpaceId,
        mode: 'server',
        previousVaultEmail,
      };
    },

    logout: async () => {
      await get().setAuthToken('');
      const patch = { userEmail: null, personalSpaceId: null };
      persistFrom(patch);
      set({ ...patch, syncStatus: 'offline', pendingVaultSyncPrompt: null });
      notifyAccountChange(null);
      for (const listener of logoutCleanupListeners) {
        try {
          listener();
        } catch {
          // ignore cleanup listener errors
        }
      }
    },

    createGroup: async (rawName) => {
      const name = rawName.trim();
      if (!name) throw new Error('그룹 이름을 입력해 주세요.');
      let created: SyncGroup = {
        id: `grp-${crypto.randomUUID().slice(0, 8)}`,
        name,
        createdAt: Date.now(),
      };
      const { serverUrl, defaultSpaceId, authToken } = get();
      if (authToken) {
        try {
          const base = serverUrl.trim().replace(/\/+$/, '');
          const res = await fetch(`${base}/spaces/${encodeURIComponent(defaultSpaceId)}/groups`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ name }),
          });
          if (res.ok) {
            const data = (await res.json()) as { group: { id: string; name: string } };
            created = { id: data.group.id, name: data.group.name, createdAt: Date.now() };
          }
        } catch {
          // Local fallback
        }
      }
      const groups = [...get().groups, created];
      persistFrom({ groups });
      set({ groups });
      return created;
    },

    createInviteLink: async ({ groupId, role }) => {
      const { serverUrl, defaultSpaceId, authToken, groups } = get();
      const groupName = groupId ? groups.find((g) => g.id === groupId)?.name ?? null : null;
      if (!authToken) throw new Error('초대를 만들려면 먼저 로그인해 주세요.');
      const base = serverUrl.trim().replace(/\/+$/, '');
      let response: Response;
      try {
        response = await fetch(`${base}/spaces/${encodeURIComponent(defaultSpaceId)}/invites`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${authToken}` },
          body: JSON.stringify({ groupId, role }),
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new Error('서버에 연결하지 못해 초대를 만들 수 없습니다.');
      }
      if (!response.ok) {
        throw new Error(response.status === 403 ? '이 공간의 초대를 발급할 권한이 없습니다.' : '서버가 초대 발급을 거절했습니다.');
      }
      const { code, url } = await response.json() as { code?: string; url?: string };
      if (!code) throw new Error('서버에서 초대 코드를 받지 못했습니다.');
      if (get().serverUrl !== serverUrl || get().authToken !== authToken) {
        throw new Error('계정 연결이 변경되었습니다. 초대를 다시 확인해 주세요.');
      }
      const webLink = typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && !vaultAdapter.isTauri()
        ? `${location.origin}/?invite=${encodeURIComponent(code)}`
        : code;
      const record: InviteLinkRecord = {
        code,
        spaceId: defaultSpaceId,
        groupId,
        groupName,
        role,
        url: url || webLink,
        createdAt: Date.now(),
      };
      const invites = [record, ...get().invites].slice(0, 20);
      persistFrom({ invites });
      set({ invites });
      return record;
    },

    joinInviteCode: async (codeOrUrl) => {
      const trimmed = codeOrUrl.trim();
      const match = trimmed.match(/invite=([a-zA-Z0-9_-]+)/);
      const code = match ? match[1] : trimmed;
      if (!code) throw new Error('초대 코드 또는 링크를 입력해 주세요.');

      const { serverUrl, authToken } = get();
      if (!authToken) throw new Error('공동 공간에 합류하려면 먼저 로그인해 주세요.');
      let response: Response;
      try {
        response = await fetch(`${serverUrl.trim().replace(/\/+$/, '')}/invites/${encodeURIComponent(code)}/join`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}` },
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new Error('서버에 연결하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
      }
      if (!response.ok) {
        if (response.status === 404) throw new Error('공동 공간 초대를 찾을 수 없습니다.');
        if (response.status === 410) throw new Error('공동 공간 초대가 만료되었습니다.');
        if (response.status === 401) throw new Error('다시 로그인한 뒤 초대를 확인해 주세요.');
        if (response.status === 403) throw new Error('이 계정으로 공동 공간에 합류할 수 없습니다.');
        throw new Error('서버에서 초대를 확인하지 못했습니다. 다시 시도해 주세요.');
      }
      const data = await response.json() as { spaceId?: string; role?: 'reader' | 'editor' | 'admin' };
      if (!data.spaceId || !data.role || !(['reader', 'editor', 'admin'] as const).includes(data.role)) {
        throw new Error('서버에서 유효한 공동 공간 정보를 받지 못했습니다.');
      }
      if (get().serverUrl !== serverUrl || get().authToken !== authToken) {
        throw new Error('계정 연결이 변경되었습니다. 초대를 다시 확인해 주세요.');
      }
      persistFrom({ defaultSpaceId: data.spaceId });
      set({ defaultSpaceId: data.spaceId, syncStatus: 'synced' });
      return { spaceId: data.spaceId, role: data.role };
    },

    setFolderGroupRole: (folderPath, groupId, role) => {
      const vaultId = get().activeVaultId;
      if (!vaultId) return;
      const norm = normalizeFolderPath(folderPath);
      const key = folderSyncStorageKey(vaultId, norm);
      const prevMap = get().folderGroupRoles[key] ?? {};
      const nextMap = { ...prevMap, [groupId]: role };
      const folderGroupRoles = { ...get().folderGroupRoles, [key]: nextMap };
      persistFrom({ folderGroupRoles });
      set({ folderGroupRoles });

      // Sync folder group permission to sync-server D1 when authenticated
      const { serverUrl, authToken, defaultSpaceId } = get();
      const cfg = get().getFolderConfig(norm, vaultId);
      const spaceId = cfg.syncMode === 'cloud_shared' && cfg.spaceId ? cfg.spaceId : defaultSpaceId;
      if (authToken && spaceId) {
        const folderId = cfg.folderId ?? (norm || 'root');
        const base = serverUrl.trim().replace(/\/+$/, '');
        void (async () => {
          try {
            await ensureRemoteFolderOnServer({
              serverUrl,
              spaceId,
              folderPath: folderId,
              authToken,
            });
            await fetch(
              `${base}/spaces/${encodeURIComponent(spaceId)}/folders/${encodeURIComponent(
                folderId
              )}/permissions`,
              {
                method: 'PUT',
                headers: {
                  'content-type': 'application/json',
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ groupId, role }),
              }
            );
          } catch {
            // Offline — local state stays authoritative until next online update
          }
        })();
      }
    },

    getFolderGroupRoles: (folderPath, vaultIdOverride) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return {};
      const key = folderSyncStorageKey(vaultId, folderPath);
      return get().folderGroupRoles[key] ?? {};
    },

    isFolderExcludedByAncestor: (folderPath, vaultIdOverride) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return null;
      return findExcludedAncestor(vaultId, folderPath, get().folders);
    },

    getExcludedFolderPaths: (vaultIdOverride) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return [];
      const prefix = `${vaultId}::`;
      const out: string[] = [];
      for (const [key, cfg] of Object.entries(get().folders)) {
        if (key.startsWith(prefix) && cfg.excluded === true) {
          out.push(normalizeFolderPath(cfg.folderPath));
        }
      }
      return out.sort();
    },

    getFolderConfig: (folderPath: string, vaultIdOverride?: string | null) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      const normPath = normalizeFolderPath(folderPath);
      if (!vaultId) {
        return defaultLocalOnlyConfig(normPath);
      }

      const state = get();
      const key = folderSyncStorageKey(vaultId, normPath);
      const existing = state.folders[key];

      // 1. Explicit exclusion on this folder always wins (device-local privacy invariant)
      if (existing?.excluded === true) {
        return {
          ...existing,
          folderPath: normPath,
          syncMode: 'local_only',
          spaceId: null,
          excluded: true,
          excludedByAncestor: null,
        };
      }

      // 2. Inherit exclusion from any excluded ancestor folder (root '' never propagates)
      const excludedAncestor = findExcludedAncestor(vaultId, normPath, state.folders);
      if (excludedAncestor !== null) {
        return {
          folderPath: normPath,
          syncMode: 'local_only',
          spaceId: null,
          folderId: normPath || 'root',
          role: 'editor',
          excluded: true,
          excludedByAncestor: excludedAncestor,
          updatedAt: 0,
        };
      }

      // 3. Explicit stored non-local config (e.g. cloud_shared, or explicit cloud_private in tests/self-hosted)
      if (existing && existing.syncMode !== 'local_only') {
        return {
          ...existing,
          folderPath: normPath,
          excluded: false,
          excludedByAncestor: null,
        };
      }

      // 4. Signed-in auto-sync default (unless this secondary vault opted out of auto-sync)
      if (state.userEmail && state.personalSpaceId && state.vaultAutoSync[vaultId] !== false) {
        return {
          folderPath: normPath,
          syncMode: 'cloud_private',
          spaceId: state.personalSpaceId,
          folderId: normPath || 'root',
          role: 'admin',
          excluded: false,
          excludedByAncestor: null,
          updatedAt: 0,
        };
      }

      // 5. Logged-out or local-only secondary vault -> complete offline local_only
      return defaultLocalOnlyConfig(normPath);
    },

    isFolderSynced: (folderPath: string, vaultIdOverride?: string | null) => {
      return get().getFolderConfig(folderPath, vaultIdOverride).syncMode !== 'local_only';
    },

    isNoteExcluded: (noteId: string, vaultIdOverride?: string | null) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId || !noteId) return false;
      return get().excludedNoteIds[`${vaultId}::${noteId}`] === true;
    },

    isNoteSynced: (noteId: string, folderPath: string, vaultIdOverride?: string | null) => {
      if (get().isNoteExcluded(noteId, vaultIdOverride)) return false;
      return get().isFolderSynced(folderPath, vaultIdOverride);
    },

    setNoteExcluded: (noteId: string, excluded: boolean, vaultIdOverride?: string | null) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId || !noteId) return;
      const key = `${vaultId}::${noteId}`;
      const next = { ...get().excludedNoteIds };
      if (excluded) {
        next[key] = true;
      } else {
        delete next[key];
      }
      persistFrom({ excludedNoteIds: next });
      set({ excludedNoteIds: next });
    },

    getExcludedNoteCount: (vaultIdOverride?: string | null) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return 0;
      const prefix = `${vaultId}::`;
      let count = 0;
      for (const [key, val] of Object.entries(get().excludedNoteIds)) {
        if (val === true && key.startsWith(prefix)) count += 1;
      }
      return count;
    },

    setFolderExcluded: (folderPath, excluded, vaultIdOverride) => {
      const vaultId = vaultIdOverride !== undefined ? vaultIdOverride : get().activeVaultId;
      if (!vaultId) return;
      const norm = normalizeFolderPath(folderPath);
      const key = folderSyncStorageKey(vaultId, norm);
      const folders = { ...get().folders };

      if (excluded) {
        // H-08 Fix: Capture previous remote spaceId BEFORE flipping to local_only so
        // deferred "클라우드 사본 제거" still knows which remote space to tombstone!
        const priorCfg = get().getFolderConfig(norm, vaultId);
        const priorSpaceId =
          priorCfg.spaceId ??
          get().folders[key]?.previousSpaceId ??
          get().personalSpaceId ??
          null;
        folders[key] = {
          folderPath: norm,
          syncMode: 'local_only',
          spaceId: null,
          previousSpaceId: priorSpaceId,
          folderId: norm || 'root',
          role: 'editor',
          excluded: true,
          excludedByAncestor: null,
          updatedAt: Date.now(),
        };
      } else {
        delete folders[key];
      }

      persistFrom({ folders });
      set({ folders });
    },

    applyRemoteSharedPolicies: (vaultId, policies) => {
      if (!vaultId || policies.length === 0) return false;
      const folders = { ...get().folders };
      let changed = false;

      for (const policy of policies) {
        const norm = normalizeFolderPath(policy.folderPath);
        const key = folderSyncStorageKey(vaultId, norm);
        const existing = folders[key];

        // Privacy invariant: never override a local explicit exclusion
        if (existing?.excluded === true) continue;
        if (findExcludedAncestor(vaultId, norm, folders) !== null) continue;

        if (existing && existing.updatedAt >= policy.updatedAt) {
          continue;
        }

        if (policy.syncMode === 'cloud_shared' && policy.spaceId) {
          if (
            existing?.syncMode !== 'cloud_shared' ||
            existing.spaceId !== policy.spaceId
          ) {
            folders[key] = {
              folderPath: norm,
              syncMode: 'cloud_shared',
              spaceId: policy.spaceId,
              folderId: existing?.folderId ?? (norm || 'root'),
              role: existing?.role ?? 'editor',
              excluded: false,
              excludedByAncestor: null,
              updatedAt: policy.updatedAt,
            };
            changed = true;
          }
        } else if (policy.syncMode === 'cloud_private') {
          if (existing?.syncMode === 'cloud_shared') {
            delete folders[key];
            changed = true;
          }
        }
      }

      if (changed) {
        persistFrom({ folders });
        set({ folders });
      }
      return changed;
    },

    setFolderSyncMode: (folderPath, syncMode, options) => {
      const vaultId = options?.vaultId !== undefined ? options.vaultId : get().activeVaultId;
      if (!vaultId) return;

      const norm = normalizeFolderPath(folderPath);
      const prev = get().getFolderConfig(norm, vaultId);
      const autoPersonal = get().personalSpaceId ?? `personal-${vaultId.slice(0, 8)}`;
      const spaceId =
        syncMode === 'local_only'
          ? null
          : syncMode === 'cloud_private'
          ? options?.spaceId ?? autoPersonal
          : options?.spaceId ?? prev.spaceId ?? get().defaultSpaceId;
      const nextConfig: FolderSyncConfig = {
        folderPath: norm,
        syncMode,
        spaceId,
        folderId: prev.folderId ?? (norm || 'root'),
        role: options?.role ?? prev.role ?? 'editor',
        excluded: syncMode === 'local_only',
        excludedByAncestor: null,
        updatedAt: Date.now(),
      };
      const key = folderSyncStorageKey(vaultId, norm);
      const folders = { ...get().folders, [key]: nextConfig };
      persistFrom({ folders });
      set({ folders });
    },

    setAllFoldersSyncMode: (folderPaths, syncMode, options) => {
      const vaultId = options?.vaultId !== undefined ? options.vaultId : get().activeVaultId;
      if (!vaultId) return;
      const uniqueFolders = Array.from(new Set(['', ...folderPaths.map(normalizeFolderPath)]));
      const nextFolders = { ...get().folders };
      const autoPersonal = get().personalSpaceId ?? `personal-${vaultId.slice(0, 8)}`;

      for (const fp of uniqueFolders) {
        const prev = get().getFolderConfig(fp, vaultId);
        const spaceId =
          syncMode === 'local_only'
            ? null
            : syncMode === 'cloud_private'
            ? options?.spaceId ?? autoPersonal
            : options?.spaceId ?? prev.spaceId ?? get().defaultSpaceId;
        const key = folderSyncStorageKey(vaultId, fp);
        nextFolders[key] = {
          folderPath: fp,
          syncMode,
          spaceId,
          folderId: prev.folderId ?? (fp || 'root'),
          role: options?.role ?? prev.role ?? 'editor',
          excluded: syncMode === 'local_only',
          excludedByAncestor: null,
          updatedAt: Date.now(),
        };
      }

      persistFrom({ folders: nextFolders });
      set({ folders: nextFolders });
    },

    setConnectionSettings: (patch) => {
      const { authToken, ...nonSecretPatch } = patch;
      if (Object.keys(nonSecretPatch).length > 0) {
        persistFrom(nonSecretPatch);
        if (patch.serverUrl !== undefined && patch.serverUrl !== get().serverUrl) {
          set({ authToken: '', driveSession: null });
        }
        set(nonSecretPatch);
        if (nonSecretPatch.serverUrl !== undefined && authToken === undefined) {
          void get().hydrateAuthToken(nonSecretPatch.serverUrl);
        }
      }
      if (authToken !== undefined) {
        void get().setAuthToken(authToken);
      }
    },

    setSyncStatus: (syncStatus) => set({ syncStatus }),

    addConflict: (conflict) =>
      set((s) => ({
        syncStatus: 'conflict',
        conflicts: [
          conflict,
          ...s.conflicts.filter((c) => c.conflictFilePath !== conflict.conflictFilePath),
        ],
      })),

    resolveConflict: (conflictFilePath) =>
      set((s) => {
        const remaining = s.conflicts.filter(
          (c) => c.conflictFilePath !== conflictFilePath
        );
        return {
          conflicts: remaining,
          syncStatus: remaining.length > 0 ? 'conflict' : 'synced',
        };
      }),

    openSyncModal: (activeSyncFolderModal) => set({ activeSyncFolderModal }),
  };
});
