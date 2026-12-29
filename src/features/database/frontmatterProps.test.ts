import { describe, expect, it } from 'vitest';
import {
  applyFrontmatterProps,
  deriveFolderPath,
  parseFrontmatterProps,
} from './frontmatterProps';

describe('frontmatterProps', () => {
  it('parses and updates frontmatter properties while preserving body and unknown fields', () => {
    const raw = `---
linknote_id: "abc-123"
custom_key: keep
status: "진행중"
due_date: "2026-12-20"
assignee: "김간사"
tags: ["선교", "회의"]
---
# 제목

본문 내용`;

    const props = parseFrontmatterProps(raw);
    expect(props).toEqual({
      status: '진행중',
      dueDate: '2026-12-20',
      assignee: '김간사',
      tags: ['선교', '회의'],
    });

    const updated = applyFrontmatterProps(raw, {
      status: '완료',
      assignee: '이팀장',
      tags: ['완료'],
    });
    expect(updated).toContain('custom_key: keep');
    expect(updated).toContain('linknote_id: "abc-123"');
    expect(updated).toContain('status: "완료"');
    expect(updated).toContain('assignee: "이팀장"');
    expect(updated).toContain('tags: ["완료"]');
    expect(updated).toContain('# 제목\n\n본문 내용');
  });

  it('derives folder paths cleanly', () => {
    expect(deriveFolderPath('회의록/주간.md')).toBe('회의록');
    expect(deriveFolderPath('루트노트.md')).toBe('');
  });
});
