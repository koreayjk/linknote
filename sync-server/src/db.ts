import { isRole, type Role } from "./permissions";

export interface FolderRow {
  id: string;
  space_id: string;
  path: string;
  created_at: number;
}

export interface DocumentRow {
  space_id: string;
  folder_id: string | null;
  doc_id: string;
  created_at: number;
  updated_at: number;
}

export async function getSpaceRole(
  db: D1Database,
  spaceId: string,
  userId: string,
): Promise<Role | null> {
  const row = await db
    .prepare("SELECT role FROM space_members WHERE space_id = ? AND user_id = ?")
    .bind(spaceId, userId)
    .first<{ role: string }>();
  if (!row || !isRole(row.role)) return null;
  return row.role;
}

export async function resolveFolderId(
  db: D1Database,
  spaceId: string,
  folderIdOrPath: string,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT id FROM folders WHERE (id = ? OR path = ?) AND space_id = ?")
    .bind(folderIdOrPath, folderIdOrPath, spaceId)
    .first<{ id: string }>();
  return row ? row.id : null;
}

export async function folderBelongsToSpace(
  db: D1Database,
  spaceId: string,
  folderId: string,
): Promise<boolean> {
  return (await resolveFolderId(db, spaceId, folderId)) !== null;
}

export async function listFolders(
  db: D1Database,
  spaceId: string,
): Promise<Array<{ id: string; path: string; createdAt: number }>> {
  const result = await db
    .prepare("SELECT id, path, created_at FROM folders WHERE space_id = ? ORDER BY path")
    .bind(spaceId)
    .all<{ id: string; path: string; created_at: number }>();
  return result.results.map((row) => ({
    id: row.id,
    path: row.path,
    createdAt: row.created_at,
  }));
}

export async function createFolder(
  db: D1Database,
  spaceId: string,
  folderId: string,
  path: string,
  createdAt: number,
): Promise<void> {
  await db
    .prepare("INSERT INTO folders (id, space_id, path, created_at) VALUES (?, ?, ?, ?)")
    .bind(folderId, spaceId, path, createdAt)
    .run();
}

export async function registerDocument(
  db: D1Database,
  spaceId: string,
  folderId: string | null,
  docId: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO documents (space_id, folder_id, doc_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(space_id, doc_id) DO UPDATE SET updated_at = excluded.updated_at, folder_id = COALESCE(excluded.folder_id, documents.folder_id)",
    )
    .bind(spaceId, folderId, docId, now, now)
    .run();
}

export interface PublishedPageRow {
  slug: string;
  space_id: string;
  doc_id: string;
  title: string;
  markdown: string;
  published_by: string;
  published_at: number;
}

export async function upsertPublishedPage(
  db: D1Database,
  page: PublishedPageRow,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO published_pages (slug, space_id, doc_id, title, markdown, published_by, published_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET title = excluded.title, markdown = excluded.markdown, published_by = excluded.published_by, published_at = excluded.published_at",
    )
    .bind(
      page.slug,
      page.space_id,
      page.doc_id,
      page.title,
      page.markdown,
      page.published_by,
      page.published_at,
    )
    .run();
}

export async function getPublishedPage(
  db: D1Database,
  slug: string,
): Promise<PublishedPageRow | null> {
  return db
    .prepare(
      "SELECT slug, space_id, doc_id, title, markdown, published_by, published_at FROM published_pages WHERE slug = ?",
    )
    .bind(slug)
    .first<PublishedPageRow>();
}

export interface GroupRow {
  id: string;
  space_id: string;
  name: string;
  created_at: number;
}

export interface InviteLinkRow {
  code: string;
  space_id: string;
  group_id: string | null;
  role: Role;
  created_by: string;
  expires_at: number | null;
  created_at: number;
}

export interface FolderGroupPermissionRow {
  space_id: string;
  folder_id: string;
  group_id: string;
  role: Role;
}

export async function ensureSpace(
  db: D1Database,
  spaceId: string,
  name: string,
  createdAt: number,
): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO spaces (id, name, created_at) VALUES (?, ?, ?)")
    .bind(spaceId, name, createdAt)
    .run();
}

export async function ensureFolder(
  db: D1Database,
  spaceId: string,
  _folderId: string,
  path: string,
  createdAt: number,
): Promise<void> {
  const scopedId = `${spaceId}::${path}`;
  await db
    .prepare("INSERT OR IGNORE INTO folders (id, space_id, path, created_at) VALUES (?, ?, ?, ?)")
    .bind(scopedId, spaceId, path, createdAt)
    .run();
}

export async function upsertSpaceMember(
  db: D1Database,
  spaceId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await ensureSpace(db, spaceId, spaceId, Date.now());
  await db
    .prepare(
      "INSERT INTO space_members (space_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(space_id, user_id) DO UPDATE SET role = excluded.role",
    )
    .bind(spaceId, userId, role)
    .run();
}

export async function joinSpaceMember(db: D1Database, spaceId: string, userId: string, role: Role) {
  await db.prepare(`
    INSERT INTO space_members (space_id, user_id, role) VALUES (?, ?, ?)
    ON CONFLICT(space_id, user_id) DO NOTHING
  `).bind(spaceId, userId, role).run();
}

export async function listGroups(
  db: D1Database,
  spaceId: string,
): Promise<GroupRow[]> {
  const res = await db
    .prepare("SELECT id, space_id, name, created_at FROM groups WHERE space_id = ? ORDER BY name")
    .bind(spaceId)
    .all<GroupRow>();
  return res.results ?? [];
}

export async function createGroup(
  db: D1Database,
  id: string,
  spaceId: string,
  name: string,
  createdAt: number,
): Promise<void> {
  await db
    .prepare("INSERT INTO groups (id, space_id, name, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, spaceId, name, createdAt)
    .run();
}

export async function addGroupMember(
  db: D1Database,
  groupId: string,
  userId: string,
): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)")
    .bind(groupId, userId)
    .run();
}

export async function createInviteLink(
  db: D1Database,
  invite: InviteLinkRow,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO invite_links (code, space_id, group_id, role, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      invite.code,
      invite.space_id,
      invite.group_id,
      invite.role,
      invite.created_by,
      invite.expires_at,
      invite.created_at,
    )
    .run();
}

export async function getInviteLink(
  db: D1Database,
  code: string,
): Promise<InviteLinkRow | null> {
  return db
    .prepare(
      "SELECT code, space_id, group_id, role, created_by, expires_at, created_at FROM invite_links WHERE code = ?",
    )
    .bind(code)
    .first<InviteLinkRow>();
}

export async function listFolderGroupPermissions(
  db: D1Database,
  spaceId: string,
  folderId: string,
): Promise<FolderGroupPermissionRow[]> {
  const res = await db
    .prepare(
      "SELECT space_id, folder_id, group_id, role FROM folder_group_permissions WHERE space_id = ? AND folder_id = ?",
    )
    .bind(spaceId, folderId)
    .all<FolderGroupPermissionRow>();
  return res.results ?? [];
}

export async function setFolderGroupPermission(
  db: D1Database,
  spaceId: string,
  folderId: string,
  groupId: string,
  role: Role | "none",
): Promise<void> {
  if (role === "none") {
    await db
      .prepare(
        "DELETE FROM folder_group_permissions WHERE space_id = ? AND folder_id = ? AND group_id = ?",
      )
      .bind(spaceId, folderId, groupId)
      .run();
    return;
  }
  await db
    .prepare(
      "INSERT INTO folder_group_permissions (space_id, folder_id, group_id, role) VALUES (?, ?, ?, ?) ON CONFLICT(space_id, folder_id, group_id) DO UPDATE SET role = excluded.role",
    )
    .bind(spaceId, folderId, groupId, role)
    .run();
}
