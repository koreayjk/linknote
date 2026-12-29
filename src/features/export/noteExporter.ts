import { toJpeg, toPng } from 'html-to-image';
import PptxGenJS from 'pptxgenjs';
import type { NoteDocument } from '../../types';

function sanitizeFileName(name: string): string {
  return (name.trim() || 'linknote').replace(/[\\/:*?"<>|]/g, '-');
}

function triggerDownload(url: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function markdownToSimpleHtml(markdown: string): string {
  const body = markdown.replace(/^---[\s\S]*?---\s*/, '');
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line.startsWith('### ')) {
      closeList();
      out.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      closeList();
      out.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    } else if (line.startsWith('# ')) {
      closeList();
      out.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${escapeHtml(line.replace(/^[-*]\s+/, ''))}</li>`);
    } else if (line.startsWith('> ')) {
      closeList();
      out.push(`<blockquote>${escapeHtml(line.slice(2))}</blockquote>`);
    } else {
      closeList();
      const formatted = escapeHtml(line)
        .replace(/\[\[([^[\]]+)\]\]/g, '<span class="wl">[[$1]]</span>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out.push(`<p>${formatted}</p>`);
    }
  }
  closeList();
  return out.join('\n');
}

export function exportNoteAsMarkdown(note: NoteDocument): void {
  const blob = new Blob([note.content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, `${sanitizeFileName(note.title)}.md`);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportNoteAsPdf(note: NoteDocument): void {
  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(note.title)}</title>
  <style>
    @page { margin: 22mm 20mm; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif; color: #191919; line-height: 1.75; max-width: 720px; margin: 0 auto; }
    h1.doc-title { font-size: 28px; font-weight: 700; margin: 0 0 6px; letter-spacing: -0.02em; }
    .meta { font-size: 12px; color: #737373; margin-bottom: 24px; padding-bottom: 12px; border-bottom: 1px solid #e5e5e1; }
    h1 { font-size: 22px; margin-top: 24px; }
    h2 { font-size: 18px; margin-top: 20px; }
    h3 { font-size: 15px; margin-top: 16px; }
    p, li { font-size: 14px; }
    ul { padding-left: 20px; }
    blockquote { border-left: 3px solid #2383e2; padding-left: 12px; color: #5f5e5b; margin: 14px 0; }
    .wl { color: #2383e2; background: rgba(35,131,226,0.1); padding: 1px 4px; border-radius: 4px; }
  </style>
</head>
<body>
  <h1 class="doc-title">${escapeHtml(note.title)}</h1>
  <div class="meta">${escapeHtml(note.filePath)} · LinkNote</div>
  ${markdownToSimpleHtml(note.content)}
</body>
</html>`;

  const win = window.open('', '_blank', 'width=860,height=920');
  if (!win) {
    throw new Error('팝업이 차단되었습니다. 브라우저 팝업 허용 후 다시 시도해 주세요.');
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  window.setTimeout(() => {
    win.print();
  }, 250);
}

export async function exportNoteAsImage(
  note: NoteDocument,
  format: 'png' | 'jpeg'
): Promise<void> {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-99999px';
  container.style.top = '0';
  container.style.width = '780px';
  container.style.padding = '48px 52px';
  container.style.background = '#ffffff';
  container.style.color = '#191919';
  container.style.fontFamily =
    'Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif';
  container.style.lineHeight = '1.75';
  container.innerHTML = `
    <div style="font-size:11px;color:#8f8e8a;margin-bottom:8px;">${escapeHtml(note.filePath)}</div>
    <div style="font-size:30px;font-weight:700;letter-spacing:-0.025em;margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid #eaeae6;">${escapeHtml(note.title)}</div>
    <div style="font-size:15px;">${markdownToSimpleHtml(note.content)}</div>
    <div style="margin-top:28px;padding-top:12px;border-top:1px solid #eaeae6;font-size:11px;color:#8f8e8a;display:flex;justify-content:space-between;">
      <span>LinkNote</span>
      <span>${new Date().toLocaleDateString('ko-KR')}</span>
    </div>
  `;
  document.body.appendChild(container);
  try {
    const dataUrl =
      format === 'png'
        ? await toPng(container, { pixelRatio: 2, backgroundColor: '#ffffff' })
        : await toJpeg(container, {
            pixelRatio: 2,
            quality: 0.94,
            backgroundColor: '#ffffff',
          });
    triggerDownload(dataUrl, `${sanitizeFileName(note.title)}.${format === 'png' ? 'png' : 'jpg'}`);
  } finally {
    document.body.removeChild(container);
  }
}

export interface SlideSection {
  title: string;
  bullets: string[];
}

export function parseMarkdownToSlides(note: NoteDocument): SlideSection[] {
  const body = note.content.replace(/^---[\s\S]*?---\s*/, '');
  const lines = body.split(/\r?\n/);
  const slides: SlideSection[] = [];
  let current: SlideSection | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ') || line.startsWith('# ')) {
      const heading = line.replace(/^#+\s+/, '').trim();
      if (heading === note.title && slides.length === 0 && !current) {
        continue;
      }
      if (current) slides.push(current);
      current = { title: heading, bullets: [] };
    } else {
      if (!current) {
        current = { title: note.title, bullets: [] };
      }
      const clean = line
        .replace(/^[-*]\s+\[[ xX]\]\s+/, '• ')
        .replace(/^[-*]\s+/, '')
        .replace(/\[\[([^[\]]+)\]\]/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1');
      if (clean) current.bullets.push(clean);
    }
  }
  if (current) slides.push(current);
  return slides;
}

export async function exportNoteAsPptx(note: NoteDocument): Promise<void> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'LinkNote';
  pptx.title = note.title;

  // Title slide
  const cover = pptx.addSlide();
  cover.background = { color: 'FFFFFF' };
  cover.addShape(pptx.ShapeType.rect, {
    x: 0.8,
    y: 1.8,
    w: 0.9,
    h: 0.08,
    fill: { color: '2383E2' },
    line: { color: '2383E2' },
  });
  cover.addText(note.title, {
    x: 0.8,
    y: 2.1,
    w: 11.5,
    h: 1.4,
    fontSize: 36,
    bold: true,
    color: '191919',
    fontFace: 'Apple SD Gothic Neo',
  });
  cover.addText(`${note.filePath} · LinkNote`, {
    x: 0.8,
    y: 3.7,
    w: 11.5,
    h: 0.5,
    fontSize: 14,
    color: '5F5E5B',
    fontFace: 'Apple SD Gothic Neo',
  });

  // Content slides
  const sections = parseMarkdownToSlides(note);
  for (const sec of sections) {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    slide.addText(sec.title, {
      x: 0.8,
      y: 0.6,
      w: 11.5,
      h: 0.8,
      fontSize: 26,
      bold: true,
      color: '191919',
      fontFace: 'Apple SD Gothic Neo',
    });
    slide.addShape(pptx.ShapeType.line, {
      x: 0.8,
      y: 1.45,
      w: 11.5,
      h: 0,
      line: { color: 'EAEAE6', width: 1 },
    });

    const bullets = sec.bullets.slice(0, 8);
    if (bullets.length > 0) {
      slide.addText(
        bullets.map((text) => ({
          text,
          options: { bullet: true, breakLine: true, paraSpaceAfter: 10 },
        })),
        {
          x: 0.9,
          y: 1.75,
          w: 11.2,
          h: 4.9,
          fontSize: 18,
          color: '191919',
          valign: 'top',
          fontFace: 'Apple SD Gothic Neo',
        }
      );
    }
  }

  await pptx.writeFile({ fileName: `${sanitizeFileName(note.title)}.pptx` });
}
