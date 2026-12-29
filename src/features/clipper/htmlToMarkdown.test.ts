import { describe, expect, it } from 'vitest';
import { extractArticleFromHtml } from './htmlToMarkdown';

describe('htmlToMarkdown', () => {
  it('extracts clean title, headings, links, and strips scripts/nav/footer', () => {
    const html = `<!doctype html>
<html>
<head><title>페이지 타이틀</title><script>alert(1)</script></head>
<body>
  <nav><a href="/home">메뉴</a></nav>
  <article>
    <h1>2026 선교 보고서</h1>
    <p>함께 <a href="https://example.org/report">사역 자료</a>를 나눕니다.</p>
    <h2>주요 기도제목</h2>
    <ul>
      <li>캠퍼스 전도</li>
      <li>청년 수련회</li>
    </ul>
    <blockquote>서로 사랑하라</blockquote>
  </article>
  <footer>Copyright 2026</footer>
</body>
</html>`;

    const clipped = extractArticleFromHtml(html, 'https://example.org/post');
    expect(clipped.title).toBe('2026 선교 보고서');
    expect(clipped.markdown).toContain('> 출처: https://example.org/post');
    expect(clipped.markdown).toContain('[사역 자료](https://example.org/report)');
    expect(clipped.markdown).toContain('## 주요 기도제목');
    expect(clipped.markdown).toContain('- 캠퍼스 전도');
    expect(clipped.markdown).toContain('> 서로 사랑하라');
    expect(clipped.markdown).not.toContain('alert(1)');
    expect(clipped.markdown).not.toContain('Copyright 2026');
    expect(clipped.markdown).not.toContain('메뉴');
  });
});
