import type { NoteDocument } from '../../types';

export interface ParsedWikiLink {
  raw: string;
  targetText: string;
  displayText: string;
  position: number;
}

export interface BacklinkWithContext {
  sourceNoteId: string;
  sourceTitle: string;
  sourceFilePath: string;
  targetText: string;
  position: number;
  snippet: string;
}

const WIKILINK_REGEX = /\[\[([^[\]\n]+?)\]\]/g;

/**
 * Extracts [[Target]] and [[path/Target|Display]] references with exact position.
 * Preserves duplicate references at distinct positions so removing one keeps others intact.
 */
export function extractWikiLinks(markdown: string): ParsedWikiLink[] {
  const results: ParsedWikiLink[] = [];
  WIKILINK_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = WIKILINK_REGEX.exec(markdown)) !== null) {
    const inner = match[1].trim();
    if (!inner) continue;

    const pipeIdx = inner.indexOf('|');
    const targetText = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const displayText = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : inner).trim();

    if (!targetText) continue;

    results.push({
      raw: match[0],
      targetText,
      displayText: displayText || targetText,
      position: match.index,
    });
  }

  return results;
}

export function normalizeTitleKey(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

export interface NoteLookupIndex<T extends Pick<NoteDocument, 'id' | 'title' | 'filePath'>> {
  byTitle: Map<string, T>;
  byPath: Map<string, T>;
  byBasename: Map<string, T>;
}

/**
 * Builds O(1) Map lookup indexes for note titles, relative paths (without .md), and basenames.
 */
export function createNoteLookupIndex<
  T extends Pick<NoteDocument, 'id' | 'title' | 'filePath'>
>(notes: T[]): NoteLookupIndex<T> {
  const byTitle = new Map<string, T>();
  const byPath = new Map<string, T>();
  const byBasename = new Map<string, T>();
  for (const note of notes) {
    const titleKey = normalizeTitleKey(note.title);
    if (!byTitle.has(titleKey)) byTitle.set(titleKey, note);
    const pathNoExt = note.filePath.replace(/\.md$/i, '');
    const pathKey = normalizeTitleKey(pathNoExt);
    if (!byPath.has(pathKey)) byPath.set(pathKey, note);
    const slashIdx = pathNoExt.lastIndexOf('/');
    const baseKey = normalizeTitleKey(slashIdx >= 0 ? pathNoExt.slice(slashIdx + 1) : pathNoExt);
    if (!byBasename.has(baseKey)) byBasename.set(baseKey, note);
  }
  return { byTitle, byPath, byBasename };
}

export function resolveNoteFromIndex<
  T extends Pick<NoteDocument, 'id' | 'title' | 'filePath'>
>(index: NoteLookupIndex<T>, targetText: string): T | undefined {
  const normalizedTarget = normalizeTitleKey(targetText.replace(/\.md$/i, ''));
  return (
    index.byTitle.get(normalizedTarget) ??
    index.byPath.get(normalizedTarget) ??
    index.byBasename.get(normalizedTarget)
  );
}

export function resolveNoteByTarget(
  notes: Pick<NoteDocument, 'id' | 'title' | 'filePath'>[],
  targetText: string
): Pick<NoteDocument, 'id' | 'title' | 'filePath'> | undefined {
  return resolveNoteFromIndex(createNoteLookupIndex(notes), targetText);
}

function buildSnippet(content: string, position: number, length: number): string {
  const start = Math.max(0, position - 36);
  const end = Math.min(content.length, position + length + 44);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < content.length ? '…' : '';
  return `${prefix}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

export function computeBacklinks(
  targetNote: Pick<NoteDocument, 'id' | 'title' | 'filePath'>,
  allNotes: NoteDocument[]
): BacklinkWithContext[] {
  const targetTitleKey = normalizeTitleKey(targetNote.title);
  const targetPathKey = normalizeTitleKey(targetNote.filePath.replace(/\.md$/i, ''));
  const backlinks: BacklinkWithContext[] = [];

  for (const note of allNotes) {
    if (note.id === targetNote.id) continue;
    const links = extractWikiLinks(note.content);
    for (const link of links) {
      const linkKey = normalizeTitleKey(link.targetText);
      if (linkKey === targetTitleKey || linkKey === targetPathKey) {
        backlinks.push({
          sourceNoteId: note.id,
          sourceTitle: note.title,
          sourceFilePath: note.filePath,
          targetText: link.targetText,
          position: link.position,
          snippet: buildSnippet(note.content, link.position, link.raw.length),
        });
      }
    }
  }

  return backlinks;
}

export interface UnlinkedMention {
  sourceNoteId: string;
  sourceTitle: string;
  matchedText: string;
  position: number;
  snippet: string;
}

/**
 * Finds plain-text mentions of `targetNote.title` in other notes that are NOT
 * already wrapped inside [[...]] so users can link them with one click.
 */
export function findUnlinkedMentions(
  targetNote: Pick<NoteDocument, 'id' | 'title'>,
  allNotes: NoteDocument[]
): UnlinkedMention[] {
  const title = targetNote.title.normalize('NFC').trim();
  if (title.length < 2) return [];

  const titleLower = title.toLowerCase();
  const mentions: UnlinkedMention[] = [];

  for (const note of allNotes) {
    if (note.id === targetNote.id) continue;
    const contentNfc = note.content.normalize('NFC');
    const contentLower = contentNfc.toLowerCase();

    // Collect character ranges already inside [[...]]
    const linkedRanges: Array<[number, number]> = [];
    WIKILINK_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WIKILINK_REGEX.exec(contentNfc)) !== null) {
      linkedRanges.push([m.index, m.index + m[0].length]);
    }

    let searchFrom = 0;
    while (searchFrom < contentLower.length) {
      const idx = contentLower.indexOf(titleLower, searchFrom);
      if (idx === -1) break;
      const end = idx + titleLower.length;
      const insideLink = linkedRanges.some(([s, e]) => idx >= s && end <= e);
      if (!insideLink) {
        mentions.push({
          sourceNoteId: note.id,
          sourceTitle: note.title,
          matchedText: contentNfc.slice(idx, end),
          position: idx,
          snippet: buildSnippet(contentNfc, idx, titleLower.length),
        });
        break; // One representative mention per note keeps the list clean
      }
      searchFrom = end;
    }
  }

  return mentions;
}

/**
 * Rewrites [[oldTitle]], [[oldPath]], and aliased [[oldTitle|alias]] links in Markdown
 * when a note is renamed, preserving aliases and other links untouched.
 */
export function rewriteWikiLinks(
  markdown: string,
  oldTitle: string,
  newTitle: string,
  oldPathNoExt?: string,
  newPathNoExt?: string
): { content: string; replacements: number } {
  const oldTitleKey = normalizeTitleKey(oldTitle);
  const oldPathKey = oldPathNoExt ? normalizeTitleKey(oldPathNoExt) : null;
  let replacements = 0;

  const content = markdown.replace(WIKILINK_REGEX, (full, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return full;
    const pipeIdx = trimmed.indexOf('|');
    const target = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
    const alias = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1).trim() : null;
    const targetKey = normalizeTitleKey(target);

    let nextTarget: string | null = null;
    if (targetKey === oldTitleKey) {
      nextTarget = newTitle;
    } else if (oldPathKey && targetKey === oldPathKey) {
      nextTarget = newPathNoExt ?? newTitle;
    }

    if (!nextTarget) return full;
    replacements += 1;
    return alias ? `[[${nextTarget}|${alias}]]` : `[[${nextTarget}]]`;
  });

  return { content, replacements };
}


