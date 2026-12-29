import { describe, expect, it } from 'vitest';
import { renderTemplate } from './templateEngine';

describe('templateEngine', () => {
  it('replaces date, time, title, and author without mutating original template', () => {
    const source = '# {{title}}\n작성: {{date}} {{time}} by {{author}}';
    const fixedDate = new Date(2026, 11, 15, 9, 5);

    const rendered = renderTemplate(source, {
      title: '선교회 기도제목',
      author: '이주환',
      now: fixedDate,
    });

    expect(rendered).toBe('# 선교회 기도제목\n작성: 2026-12-15 09:05 by 이주환');
    expect(source).toContain('{{title}}');
    expect(source).toContain('{{date}}');
  });
});
