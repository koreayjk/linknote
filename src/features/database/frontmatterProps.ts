export type NoteStatus = '대기' | '진행중' | '완료';

export const NOTE_STATUSES: NoteStatus[] = ['대기', '진행중', '완료'];

export interface FrontmatterProps {
  status: NoteStatus;
  dueDate: string | null;
  assignee: string | null;
  tags: string[];
}

export interface NoteMetadataRecord extends FrontmatterProps {
  noteId: string;
  filePath: string;
  folderPath: string;
  title: string;
  updatedAt: number;
  contentHash: string;
}

export function deriveFolderPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(0, idx) : '';
}

function unquote(val: string): string {
  const t = val.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function normalizeStatus(raw?: string): NoteStatus {
  const s = raw?.normalize('NFC').trim();
  if (s === '진행중' || s === '완료' || s === '대기') return s;
  return '대기';
}

export function parseFrontmatterProps(markdown: string): FrontmatterProps {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { status: '대기', dueDate: null, assignee: null, tags: [] };
  }

  const lines = match[1].split(/\r?\n/);
  const map = new Map<string, string>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim();
    map.set(key, val);
  }

  const status = normalizeStatus(map.has('status') ? unquote(map.get('status')!) : undefined);
  const rawDate = map.get('due_date') ?? map.get('date');
  const dueDate = rawDate ? unquote(rawDate).trim() || null : null;
  const rawAssignee = map.get('assignee');
  const assignee = rawAssignee ? unquote(rawAssignee).normalize('NFC').trim() || null : null;

  let tags: string[] = [];
  const rawTags = map.get('tags');
  if (rawTags) {
    const inner = rawTags.trim().replace(/^\[/, '').replace(/\]$/, '');
    tags = inner
      .split(',')
      .map((s) => unquote(s).normalize('NFC').trim())
      .filter(Boolean);
  }

  return { status, dueDate, assignee, tags };
}

export function applyFrontmatterProps(
  markdown: string,
  patch: Partial<FrontmatterProps> & { title?: string }
): string {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const lines = match ? match[1].split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
  const body = match ? match[2] : markdown;

  const setKey = (key: string, value: string | null) => {
    const idx = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*:`).test(l));
    if (value === null || value.trim() === '') {
      if (idx >= 0) lines.splice(idx, 1);
      return;
    }
    const escaped = value.trim().replace(/"/g, '\\"');
    const rendered = `${key}: "${escaped}"`;
    if (idx >= 0) lines[idx] = rendered;
    else lines.push(rendered);
  };

  if (patch.title !== undefined) setKey('title', patch.title);
  if (patch.status !== undefined) setKey('status', patch.status);
  if (patch.dueDate !== undefined) {
    setKey('due_date', patch.dueDate);
    if (patch.dueDate === null || patch.dueDate.trim() === '') {
      setKey('date', null);
    }
  }
  if (patch.assignee !== undefined) setKey('assignee', patch.assignee);
  if (patch.tags !== undefined) {
    const idx = lines.findIndex((l) => /^\s*tags\s*:/.test(l));
    if (patch.tags.length === 0) {
      if (idx >= 0) lines.splice(idx, 1);
    } else {
      const rendered = `tags: [${patch.tags
        .map((t) => `"${t.trim().replace(/"/g, '\\"')}"`)
        .join(', ')}]`;
      if (idx >= 0) lines[idx] = rendered;
      else lines.push(rendered);
    }
  }

  if (lines.length === 0) return body;
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

export function splitFrontmatter(raw: string): {
  hasFrontmatter: boolean;
  frontmatterBlock: string;
  lines: string[];
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*)|$)/);
  if (!match) {
    return {
      hasFrontmatter: false,
      frontmatterBlock: '',
      lines: [],
      body: raw,
    };
  }
  return {
    hasFrontmatter: true,
    frontmatterBlock: match[1],
    lines: match[1].split(/\r?\n/).filter((l) => l.trim().length > 0),
    body: match[2] ?? '',
  };
}

/**
 * Merges an incoming body (and optional frontmatter / title patch) onto an
 * existing raw markdown file on disk WITHOUT deleting existing YAML keys.
 */
export function mergePreservingFrontmatter(
  existingRaw: string,
  incomingContent: string,
  explicitTitle?: string | null
): { raw: string; body: string } {
  const existing = splitFrontmatter(existingRaw);
  const incoming = splitFrontmatter(incomingContent);
  const mergedLines = [...existing.lines];

  const upsertLine = (key: string, rawLine: string) => {
    const idx = mergedLines.findIndex((l) => new RegExp(`^\\s*${key}\\s*:`).test(l));
    if (idx >= 0) mergedLines[idx] = rawLine;
    else mergedLines.push(rawLine);
  };

  if (incoming.hasFrontmatter) {
    for (const line of incoming.lines) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const key = line.slice(0, colon).trim();
      if (key) upsertLine(key, line);
    }
  }

  const body = incoming.body;
  if (explicitTitle && explicitTitle.trim().length > 0) {
    const clean = explicitTitle.trim();
    const hasTitleKey = mergedLines.some((l) => /^\s*title\s*:/.test(l));
    const headingMatch = body.match(/^\s*#\s+(.+)$/m);
    const derivedHeading = headingMatch ? headingMatch[1].trim() : null;
    if (hasTitleKey || derivedHeading !== clean) {
      upsertLine('title', `title: "${clean.replace(/"/g, '\\"')}"`);
    }
  }

  const raw =
    mergedLines.length > 0
      ? `---\n${mergedLines.join('\n')}\n---\n${body}`
      : body;
  return { raw, body };
}

