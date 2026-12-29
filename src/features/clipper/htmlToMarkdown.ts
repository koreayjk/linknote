export interface ClippedArticle {
  title: string;
  markdown: string;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function extractArticleFromHtml(
  rawHtml: string,
  sourceUrl?: string
): ClippedArticle {
  // Remove non-content blocks first
  let cleaned = rawHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const titleMatch = cleaned.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = cleaned.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const title =
    stripTags(h1Match?.[1] ?? '') ||
    stripTags(titleMatch?.[1] ?? '') ||
    '웹 클립 노트';

  const articleMatch = cleaned.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (articleMatch) {
    cleaned = articleMatch[2];
  } else {
    const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) cleaned = bodyMatch[1];
  }

  // Convert structural HTML tags into Markdown syntax
  let md = cleaned
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const text = stripTags(label);
      return text ? `[${text}](${href})` : href;
    })
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_, inner) => `\n\n# ${stripTags(inner)}\n\n`)
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_, inner) => `\n\n## ${stripTags(inner)}\n\n`)
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, (_, inner) => `\n\n### ${stripTags(inner)}\n\n`)
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => `\n\n> ${stripTags(inner)}\n\n`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${stripTags(inner)}`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  md = decodeHtmlEntities(md)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const headerLines = [`# ${title}`];
  if (sourceUrl?.trim()) {
    headerLines.push(`> 출처: ${sourceUrl.trim()}`);
  }
  const body = md.startsWith(`# ${title}`) ? md.slice(`# ${title}`.length).trim() : md;

  return {
    title,
    markdown: `${headerLines.join('\n\n')}\n\n${body}`.trim(),
  };
}
