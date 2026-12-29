export type TemplateCategory = 'work' | 'project' | 'study' | 'daily' | 'custom';

export const TEMPLATE_CATEGORY_LABELS: Record<TemplateCategory, string> = {
  work: '업무 · 회의',
  project: '프로젝트 · 기획',
  study: '학습 · 독서',
  daily: '일상 · 회고',
  custom: '내 템플릿',
};

export interface NoteTemplate {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory;
  content: string;
  defaultFolder?: string | null;
  defaultTags?: string[];
  isCustom?: boolean;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface TemplateContext {
  title: string;
  author?: string;
  now?: Date;
}

const KOREAN_WEEKDAYS = [
  '일요일',
  '월요일',
  '화요일',
  '수요일',
  '목요일',
  '금요일',
  '토요일',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Replaces {{date}}, {{time}}, {{title}}, {{author}}, {{weekday}}, {{year}}, {{month}}
 * once at insertion time without mutating the source template.
 */
export function renderTemplate(
  templateContent: string,
  ctx: TemplateContext
): string {
  const now = ctx.now ?? new Date();
  const replacements: Record<string, string> = {
    date: formatLocalDate(now),
    time: formatLocalTime(now),
    title: ctx.title || '제목 없음',
    author: ctx.author || '작성자',
    weekday: KOREAN_WEEKDAYS[now.getDay()] ?? '',
    year: String(now.getFullYear()),
    month: pad2(now.getMonth() + 1),
  };

  return templateContent.replace(
    /\{\{\s*(date|time|title|author|weekday|year|month)\s*\}\}/g,
    (_, key: string) => replacements[key] ?? ''
  );
}

export const TEMPLATE_VARIABLES: Array<{ token: string; label: string }> = [
  { token: '{{title}}', label: '제목' },
  { token: '{{date}}', label: '오늘 날짜' },
  { token: '{{time}}', label: '현재 시각' },
  { token: '{{weekday}}', label: '요일' },
  { token: '{{author}}', label: '작성자' },
];

export interface ExportedTemplatesBundle {
  format: 'linknote-templates-v1';
  exportedAt: number;
  templates: NoteTemplate[];
}

export function exportTemplatesAsJson(templates: NoteTemplate[]): string {
  const bundle: ExportedTemplatesBundle = {
    format: 'linknote-templates-v1',
    exportedAt: Date.now(),
    templates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      category: t.category,
      content: t.content,
      defaultFolder: t.defaultFolder ?? null,
      defaultTags: t.defaultTags ?? [],
      isCustom: true,
      updatedAt: t.updatedAt ?? Date.now(),
      deletedAt: null,
    })),
  };
  return JSON.stringify(bundle, null, 2);
}

export function exportTemplateAsMarkdown(template: NoteTemplate): string {
  const safeName = template.name.replace(/"/g, '\\"');
  const safeDesc = template.description.replace(/"/g, '\\"');
  return [
    '---',
    `template_name: "${safeName}"`,
    `template_description: "${safeDesc}"`,
    `template_category: "${template.category}"`,
    '---',
    template.content,
  ].join('\n');
}

function isValidCategory(value: unknown): value is TemplateCategory {
  return (
    value === 'work' ||
    value === 'project' ||
    value === 'study' ||
    value === 'daily' ||
    value === 'custom'
  );
}

/**
 * Parses imported `.json` (single template, array, or linknote-templates-v1 bundle)
 * or `.md` (with optional YAML frontmatter) into clean custom NoteTemplate entries.
 */
export function parseImportedTemplates(
  rawText: string,
  fileName = 'imported.md'
): NoteTemplate[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const now = Date.now();
  const makeId = () => `tpl-${crypto.randomUUID().slice(0, 8)}`;

  if (fileName.toLowerCase().endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { templates?: unknown }).templates)
        ? ((parsed as { templates: unknown[] }).templates)
        : parsed && typeof parsed === 'object'
        ? [parsed]
        : [];

      const out: NoteTemplate[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Partial<NoteTemplate>;
        const name = typeof obj.name === 'string' ? obj.name.trim() : '';
        const content = typeof obj.content === 'string' ? obj.content : '';
        if (!name || !content.trim()) continue;
        out.push({
          id: makeId(),
          name,
          description:
            typeof obj.description === 'string' && obj.description.trim()
              ? obj.description.trim()
              : '가져온 템플릿',
          category: isValidCategory(obj.category) ? obj.category : 'custom',
          content,
          defaultFolder: typeof obj.defaultFolder === 'string' ? obj.defaultFolder : null,
          defaultTags: Array.isArray(obj.defaultTags)
            ? obj.defaultTags.filter((x): x is string => typeof x === 'string')
            : [],
          isCustom: true,
          updatedAt: now,
          deletedAt: null,
        });
      }
      if (out.length > 0) return out;
    } catch {
      // Fall through to Markdown parsing if not valid JSON
    }
  }

  // Markdown (.md) import with optional template_* YAML frontmatter
  let name = fileName.replace(/\.(md|markdown|txt)$/i, '').trim() || '가져온 템플릿';
  let description = '마크다운 파일에서 가져온 템플릿';
  let category: TemplateCategory = 'custom';
  let body = trimmed;

  const fmMatch = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmLines = fmMatch[1].split(/\r?\n/);
    const remainingFm: string[] = [];
    for (const line of fmLines) {
      const nameM = line.match(/^template_name:\s*["']?(.*?)["']?\s*$/);
      const descM = line.match(/^template_description:\s*["']?(.*?)["']?\s*$/);
      const catM = line.match(/^template_category:\s*["']?(.*?)["']?\s*$/);
      if (nameM && nameM[1].trim()) {
        name = nameM[1].trim();
      } else if (descM && descM[1].trim()) {
        description = descM[1].trim();
      } else if (catM && isValidCategory(catM[1].trim())) {
        category = catM[1].trim() as TemplateCategory;
      } else {
        remainingFm.push(line);
      }
    }
    const cleanBody = fmMatch[2].trimStart();
    body =
      remainingFm.length > 0
        ? `---\n${remainingFm.join('\n')}\n---\n${cleanBody}`
        : cleanBody;
  } else {
    const h1 = trimmed.match(/^#\s+(.+)$/m);
    if (h1 && h1[1].trim() && !h1[1].includes('{{')) {
      name = h1[1].trim();
    }
  }

  return [
    {
      id: makeId(),
      name,
      description,
      category,
      content: body,
      isCustom: true,
      updatedAt: now,
      deletedAt: null,
    },
  ];
}
