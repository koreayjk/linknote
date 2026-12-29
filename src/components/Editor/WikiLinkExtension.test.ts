import { describe, expect, it } from 'vitest';
import { preprocessWikiLinksForEditor } from './WikiLinkExtension';

describe('preprocessWikiLinksForEditor', () => {
  it('converts wiki links into TipTap inline span markers with escaped attributes', () => {
    const input = '참고: [[기도제목]] 및 [[폴더/회의록|회의 요약]]';
    const html = preprocessWikiLinksForEditor(input);

    expect(html).toContain('data-wiki-link="true"');
    expect(html).toContain('data-target="기도제목"');
    expect(html).toContain('data-target="폴더/회의록"');
    expect(html).toContain('data-label="회의 요약"');
    expect(html).toContain('[[회의 요약]]');
  });
});
