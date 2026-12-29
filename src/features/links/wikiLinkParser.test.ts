import { describe, expect, it } from 'vitest';
import {
  computeBacklinks,
  createNoteLookupIndex,
  extractWikiLinks,
  findUnlinkedMentions,
  resolveNoteByTarget,
  resolveNoteFromIndex,
  rewriteWikiLinks,
} from './wikiLinkParser';
import type { NoteDocument } from '../../types';

describe('wikiLinkParser', () => {
  it('extracts simple and aliased wiki links with positions', () => {
    const md = '오늘 [[2026 기도제목]]과 [[사역/전도팀 사역 계획|전도 계획]]을 나눴다.';
    const links = extractWikiLinks(md);

    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      targetText: '2026 기도제목',
      displayText: '2026 기도제목',
    });
    expect(links[1]).toMatchObject({
      targetText: '사역/전도팀 사역 계획',
      displayText: '전도 계획',
    });
  });

  it('keeps remaining reference when one of two duplicate references is removed', () => {
    const withTwo = '첫째 [[기도제목]] 그리고 둘째 [[기도제목]]';
    const linksTwo = extractWikiLinks(withTwo);
    expect(linksTwo).toHaveLength(2);
    expect(linksTwo[0].position).not.toBe(linksTwo[1].position);

    const withOneRemoved = '첫째 그리고 둘째 [[기도제목]]';
    const linksOne = extractWikiLinks(withOneRemoved);
    expect(linksOne).toHaveLength(1);
    expect(linksOne[0].targetText).toBe('기도제목');
  });

  it('computes backlinks with snippets and resolves path-based targets', () => {
    const notes: NoteDocument[] = [
      {
        id: 'n1',
        filePath: '회의록/주간.md',
        title: '주간 회의록',
        content: '이번 주 [[전도팀 사역 계획]]을 논의함.',
        contentHash: 'a',
        updatedAt: 1,
      },
      {
        id: 'n2',
        filePath: '사역/전도팀 사역 계획.md',
        title: '전도팀 사역 계획',
        content: '캠퍼스 전도 일정',
        contentHash: 'b',
        updatedAt: 2,
      },
    ];

    const backlinks = computeBacklinks(notes[1], notes);
    expect(backlinks).toHaveLength(1);
    expect(backlinks[0].sourceNoteId).toBe('n1');
    expect(backlinks[0].snippet).toContain('[[전도팀 사역 계획]]');

    const resolved = resolveNoteByTarget(notes, '사역/전도팀 사역 계획');
    expect(resolved?.id).toBe('n2');
  });

  it('finds unlinked plain-text mentions while ignoring already linked ones', () => {
    const notes: NoteDocument[] = [
      {
        id: 'n1',
        filePath: '회의록.md',
        title: '주간 회의록',
        content: '오늘 기도제목 나눴음. [[이미 연결된 기도제목]]은 제외.',
        contentHash: 'a',
        updatedAt: 1,
      },
      {
        id: 'n2',
        filePath: '기도제목.md',
        title: '기도제목',
        content: '내용',
        contentHash: 'b',
        updatedAt: 2,
      },
    ];

    const mentions = findUnlinkedMentions(notes[1], notes);
    expect(mentions).toHaveLength(1);
    expect(mentions[0].sourceNoteId).toBe('n1');
    expect(mentions[0].matchedText).toBe('기도제목');
  });

  it('rewrites wiki links and preserves aliases on note rename', () => {
    const md = '참고 [[구 회의록]] 그리고 [[구 회의록|요약본]] 그리고 [[다른 노트]]';
    const res = rewriteWikiLinks(md, '구 회의록', '새 회의록');
    expect(res.replacements).toBe(2);
    expect(res.content).toBe(
      '참고 [[새 회의록]] 그리고 [[새 회의록|요약본]] 그리고 [[다른 노트]]'
    );
  });

  it('[Medium 16] resolves targets in O(1) via Map lookup index by title, path, and basename', () => {
    const notes: NoteDocument[] = [
      {
        id: 'n1',
        filePath: '사역/전도팀 사역 계획.md',
        title: '전도팀 사역 계획',
        content: '본문',
        contentHash: 'a',
        updatedAt: 1,
      },
      {
        id: 'n2',
        filePath: '기도/Weekly Prayer.md',
        title: '주간 기도제목',
        content: '본문',
        contentHash: 'b',
        updatedAt: 2,
      },
    ];

    const index = createNoteLookupIndex(notes);
    expect(resolveNoteFromIndex(index, '전도팀 사역 계획')?.id).toBe('n1');
    expect(resolveNoteFromIndex(index, '사역/전도팀 사역 계획')?.id).toBe('n1');
    expect(resolveNoteFromIndex(index, '사역/전도팀 사역 계획.md')?.id).toBe('n1');
    expect(resolveNoteFromIndex(index, 'weekly prayer')?.id).toBe('n2');
    expect(resolveNoteFromIndex(index, '존재하지 않는 노트')).toBeUndefined();
  });
});
