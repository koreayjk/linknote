import { expect, it } from 'vitest';
import { splitLeadingTitleHeading, joinLeadingTitleHeading, replaceLeadingTitleHeading } from './leadingTitleHeading';

it('round-trips a matching leading title and leaves unrelated headings and fenced code intact', () => {
  const original = '\n# 메모\r\n\r\n내용\n\n# 보존할 제목';
  const parts = splitLeadingTitleHeading(original, '메모');
  expect(parts.body).toBe('내용\n\n# 보존할 제목');
  expect(joinLeadingTitleHeading(parts.prefix, parts.body)).toBe(original);
  expect(replaceLeadingTitleHeading(original, '메모', '회의록')).toBe(original.replace('# 메모', '# 회의록'));
  for (const body of ['# 다른 제목\n\n내용', '```md\n# 메모\n```', '먼저 본문\n\n# 메모']) {
    expect(splitLeadingTitleHeading(body, '메모')).toEqual({ prefix: '', body });
    expect(replaceLeadingTitleHeading(body, '메모', '변경')).toBe(body);
  }
  expect(joinLeadingTitleHeading('# 메모', '새 본문')).toBe('# 메모\n\n새 본문');
});
