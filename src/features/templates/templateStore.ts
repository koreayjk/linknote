import { create } from 'zustand';
import {
  registerAccountChangeListener,
  useFolderSyncStore,
} from '../sync/folderSyncStore';
import { spaceManifestManager } from '../sync/spaceManifest';
import { DEFAULT_TEMPLATES } from './defaultTemplates';
import type { NoteTemplate, TemplateCategory } from './templateEngine';

const LEGACY_CUSTOM_TEMPLATES_KEY = 'linknote_custom_templates_v1';
const SCOPED_CUSTOM_TEMPLATES_PREFIX = 'linknote_custom_templates_v2:';

export function templateAccountScopeKey(email: string | null | undefined): string {
  const normalized = email?.trim().toLowerCase();
  return normalized ? `acct:${normalized}` : 'local:anonymous';
}

function storageKeyForEmail(email: string | null | undefined): string {
  return `${SCOPED_CUSTOM_TEMPLATES_PREFIX}${templateAccountScopeKey(email)}`;
}

function parseTemplateList(raw: string | null): NoteTemplate[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is NoteTemplate =>
        Boolean(t) &&
        typeof t === 'object' &&
        typeof (t as NoteTemplate).id === 'string' &&
        typeof (t as NoteTemplate).name === 'string' &&
        typeof (t as NoteTemplate).content === 'string'
    );
  } catch {
    return [];
  }
}

function loadScopedTemplates(email: string | null | undefined): NoteTemplate[] {
  if (typeof localStorage === 'undefined') return [];
  const key = storageKeyForEmail(email);
  try {
    const existing = localStorage.getItem(key);
    if (existing !== null) {
      return parseTemplateList(existing);
    }
    // One-time safe migration of v1 legacy templates into anonymous scope ONLY
    // (never auto-attach unscoped legacy templates to an arbitrary logged-in account).
    const legacy = localStorage.getItem(LEGACY_CUSTOM_TEMPLATES_KEY);
    if (legacy !== null) {
      const migrated = parseTemplateList(legacy);
      const anonKey = storageKeyForEmail(null);
      if (localStorage.getItem(anonKey) === null) {
        localStorage.setItem(anonKey, JSON.stringify(migrated));
        localStorage.removeItem(LEGACY_CUSTOM_TEMPLATES_KEY);
      }
      return !email ? migrated : [];
    }
    return [];
  } catch {
    return [];
  }
}

function saveScopedTemplates(
  email: string | null | undefined,
  templates: NoteTemplate[]
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKeyForEmail(email), JSON.stringify(templates));
  } catch {
    // ignore storage quota errors
  }
}

function publishTemplateToPersonalSpace(
  accountEmail: string | null,
  template: NoteTemplate
): void {
  const { userEmail, personalSpaceId } = useFolderSyncStore.getState();
  if (!userEmail || !personalSpaceId) return;
  // H-09 Invariant: Only publish when the template store's active account matches the signed-in user.
  if (accountEmail?.trim().toLowerCase() !== userEmail.trim().toLowerCase()) {
    return;
  }
  spaceManifestManager.getOrCreateSession(personalSpaceId).upsertTemplate(template);
}

export interface CreateTemplateInput {
  name: string;
  description?: string;
  category?: TemplateCategory;
  content: string;
  defaultFolder?: string | null;
  defaultTags?: string[];
}

interface TemplateStore {
  activeAccountEmail: string | null;
  /** Includes tombstones (`deletedAt !== null`) for multi-device deletion sync within this account scope. */
  customTemplates: NoteTemplate[];
  switchAccount: (email: string | null) => void;
  getAnonymousTemplateCount: () => number;
  adoptAnonymousTemplatesIntoActiveAccount: () => number;
  getActiveCustomTemplates: () => NoteTemplate[];
  getAllTemplates: () => NoteTemplate[];
  createCustomTemplate: (input: CreateTemplateInput) => NoteTemplate;
  updateCustomTemplate: (
    id: string,
    patch: Partial<Omit<NoteTemplate, 'id' | 'isCustom'>>
  ) => NoteTemplate | null;
  deleteCustomTemplate: (id: string) => void;
  duplicateAsCustom: (source: NoteTemplate) => NoteTemplate;
  importTemplates: (imported: NoteTemplate[]) => NoteTemplate[];
  reconcileRemoteTemplates: (remote: NoteTemplate[]) => void;
  pushAllLocalTemplatesToSpace: (spaceId: string) => void;
}

const initialEmail = useFolderSyncStore.getState().userEmail ?? null;

export const useTemplateStore = create<TemplateStore>((set, get) => ({
  activeAccountEmail: initialEmail,
  customTemplates: loadScopedTemplates(initialEmail),

  switchAccount: (email) => {
    const normalized = email?.trim().toLowerCase() || null;
    const loaded = loadScopedTemplates(normalized);
    set({
      activeAccountEmail: normalized,
      customTemplates: loaded,
    });
  },

  getAnonymousTemplateCount: () => {
    return loadScopedTemplates(null).filter((t) => !t.deletedAt).length;
  },

  adoptAnonymousTemplatesIntoActiveAccount: () => {
    const currentEmail = get().activeAccountEmail;
    if (!currentEmail) return 0;
    const anonActive = loadScopedTemplates(null).filter((t) => !t.deletedAt);
    if (anonActive.length === 0) return 0;
    const adopted = get().importTemplates(
      anonActive.map((t) => ({
        ...t,
        id: `tpl-${crypto.randomUUID().slice(0, 8)}`,
      }))
    );
    saveScopedTemplates(null, []);
    return adopted.length;
  },

  getActiveCustomTemplates: () => {
    return get()
      .customTemplates.filter((t) => !t.deletedAt)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  },

  getAllTemplates: () => {
    const activeCustom = get().getActiveCustomTemplates();
    return [...activeCustom, ...DEFAULT_TEMPLATES];
  },

  createCustomTemplate: (input) => {
    const now = Date.now();
    const accountEmail = get().activeAccountEmail;
    const created: NoteTemplate = {
      id: `tpl-${crypto.randomUUID().slice(0, 8)}`,
      name: input.name.trim() || '새 템플릿',
      description: input.description?.trim() || '사용자 정의 템플릿',
      category: input.category ?? 'custom',
      content: input.content,
      defaultFolder: input.defaultFolder ?? null,
      defaultTags: input.defaultTags ?? [],
      isCustom: true,
      updatedAt: now,
      deletedAt: null,
    };
    const next = [created, ...get().customTemplates];
    saveScopedTemplates(accountEmail, next);
    set({ customTemplates: next });
    publishTemplateToPersonalSpace(accountEmail, created);
    return created;
  },

  updateCustomTemplate: (id, patch) => {
    const cur = get().customTemplates;
    const idx = cur.findIndex((t) => t.id === id);
    if (idx < 0) return null;
    const accountEmail = get().activeAccountEmail;
    const existing = cur[idx];
    const updated: NoteTemplate = {
      ...existing,
      ...patch,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : existing.description,
      isCustom: true,
      updatedAt: Math.max(Date.now(), (existing.updatedAt ?? 0) + 1),
      deletedAt: null,
    };
    const next = [...cur];
    next[idx] = updated;
    saveScopedTemplates(accountEmail, next);
    set({ customTemplates: next });
    publishTemplateToPersonalSpace(accountEmail, updated);
    return updated;
  },

  deleteCustomTemplate: (id) => {
    const cur = get().customTemplates;
    const idx = cur.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const accountEmail = get().activeAccountEmail;
    const existing = cur[idx];
    const now = Math.max(Date.now(), (existing.updatedAt ?? 0) + 1);
    const tombstone: NoteTemplate = {
      ...existing,
      deletedAt: now,
      updatedAt: now,
    };
    const next = [...cur];
    next[idx] = tombstone;
    saveScopedTemplates(accountEmail, next);
    set({ customTemplates: next });
    publishTemplateToPersonalSpace(accountEmail, tombstone);
  },

  duplicateAsCustom: (source) => {
    return get().createCustomTemplate({
      name: `${source.name} (내 버전)`,
      description: source.description,
      category: source.category === 'custom' ? 'custom' : source.category,
      content: source.content,
      defaultFolder: source.defaultFolder ?? null,
      defaultTags: source.defaultTags ? [...source.defaultTags] : [],
    });
  },

  importTemplates: (imported) => {
    if (imported.length === 0) return [];
    const accountEmail = get().activeAccountEmail;
    const now = Date.now();
    const normalized: NoteTemplate[] = imported.map((t, idx) => ({
      ...t,
      id: t.id || `tpl-${crypto.randomUUID().slice(0, 8)}`,
      isCustom: true,
      updatedAt: now + idx,
      deletedAt: null,
    }));
    const next = [...normalized, ...get().customTemplates];
    saveScopedTemplates(accountEmail, next);
    set({ customTemplates: next });
    for (const tpl of normalized) {
      publishTemplateToPersonalSpace(accountEmail, tpl);
    }
    return normalized;
  },

  reconcileRemoteTemplates: (remote) => {
    const signedInEmail = useFolderSyncStore.getState().userEmail?.trim().toLowerCase() || null;
    if (!signedInEmail) return;
    if (get().activeAccountEmail !== signedInEmail) {
      get().switchAccount(signedInEmail);
    }
    const byId = new Map<string, NoteTemplate>(
      get().customTemplates.map((t) => [t.id, t])
    );
    let changed = false;

    for (const r of remote) {
      const local = byId.get(r.id);
      if (!local || (r.updatedAt ?? 0) > (local.updatedAt ?? 0)) {
        byId.set(r.id, { ...r, isCustom: true });
        changed = true;
      }
    }

    if (changed) {
      const next = Array.from(byId.values());
      saveScopedTemplates(signedInEmail, next);
      set({ customTemplates: next });
    }
  },

  pushAllLocalTemplatesToSpace: (spaceId) => {
    const { userEmail, personalSpaceId } = useFolderSyncStore.getState();
    const signedInEmail = userEmail?.trim().toLowerCase() || null;
    // H-09 Invariant: Never push templates unless signed in to THIS personal space and account scope matches.
    if (!signedInEmail || personalSpaceId !== spaceId) return;
    if (get().activeAccountEmail !== signedInEmail) {
      get().switchAccount(signedInEmail);
    }
    const session = spaceManifestManager.getSession(spaceId);
    if (!session) return;
    const remoteById = new Map(session.getAllTemplates().map((t) => [t.id, t]));
    for (const local of get().customTemplates) {
      const remote = remoteById.get(local.id);
      if (!remote || (local.updatedAt ?? 0) > (remote.updatedAt ?? 0)) {
        session.upsertTemplate(local);
      }
    }
  },
}));

registerAccountChangeListener((nextEmail) => {
  useTemplateStore.getState().switchAccount(nextEmail);
});
