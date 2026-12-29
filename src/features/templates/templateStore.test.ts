import { useFolderSyncStore } from '../sync/folderSyncStore';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATES } from './defaultTemplates';
import {
  exportTemplateAsMarkdown,
  exportTemplatesAsJson,
  parseImportedTemplates,
  renderTemplate,
} from './templateEngine';
import { useTemplateStore } from './templateStore';

describe('Template gallery, custom CRUD, import/export, and remote sync', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    useTemplateStore.setState({ customTemplates: [] });
  });

  it('provides 12 categorized default templates and renders extended variables', () => {
    expect(DEFAULT_TEMPLATES.length).toBe(12);
    const categories = new Set(DEFAULT_TEMPLATES.map((t) => t.category));
    expect(categories).toEqual(new Set(['work', 'project', 'study', 'daily']));

    const rendered = renderTemplate(
      '# {{title}} — {{year}}.{{month}} ({{weekday}}) {{date}} {{time}} by {{author}}',
      {
        title: '테스트',
        author: '이대표',
        now: new Date(2026, 11, 18, 9, 5), // 2026-12-18 (Friday)
      }
    );
    expect(rendered).toBe('# 테스트 — 2026.12 (금요일) 2026-12-18 09:05 by 이대표');
  });

  it('supports custom template create, update, duplicate, and tombstone delete', () => {
    const store = useTemplateStore.getState();
    const created = store.createCustomTemplate({
      name: '내 일일 점검',
      description: '매일 아침 5분 정리',
      category: 'daily',
      content: '# {{date}} 점검\n- [ ] 핵심 1',
    });
    expect(useTemplateStore.getState().getActiveCustomTemplates().length).toBe(1);
    expect(useTemplateStore.getState().getAllTemplates().length).toBe(13);

    const updated = useTemplateStore.getState().updateCustomTemplate(created.id, {
      name: '내 아침 점검',
    });
    expect(updated?.name).toBe('내 아침 점검');

    const dup = useTemplateStore.getState().duplicateAsCustom(DEFAULT_TEMPLATES[0]);
    expect(dup.isCustom).toBe(true);
    expect(dup.name).toContain('내 버전');

    useTemplateStore.getState().deleteCustomTemplate(created.id);
    const activeIds = useTemplateStore.getState().getActiveCustomTemplates().map((t) => t.id);
    expect(activeIds).not.toContain(created.id);
    expect(activeIds).toContain(dup.id);
  });

  it('round-trips templates cleanly via JSON and Markdown export/import', () => {
    const created = useTemplateStore.getState().createCustomTemplate({
      name: '클라이언트 미팅',
      description: '외부 미팅 정리용',
      category: 'work',
      content: '# {{title}}\n\n## 요청사항\n- [ ] ',
    });

    const jsonStr = exportTemplatesAsJson([created]);
    const fromJson = parseImportedTemplates(jsonStr, 'shared.json');
    expect(fromJson.length).toBe(1);
    expect(fromJson[0].name).toBe('클라이언트 미팅');
    expect(fromJson[0].category).toBe('work');
    expect(fromJson[0].content).toContain('요청사항');

    const mdStr = exportTemplateAsMarkdown(created);
    const fromMd = parseImportedTemplates(mdStr, 'client-meeting.md');
    expect(fromMd.length).toBe(1);
    expect(fromMd[0].name).toBe('클라이언트 미팅');
    expect(fromMd[0].description).toBe('외부 미팅 정리용');
    expect(fromMd[0].content).toContain('# {{title}}');
  });

  it('reconciles remote custom templates via LWW timestamp including deletions', () => {
    useFolderSyncStore.setState({ userEmail: 'owner@example.com' });
    useTemplateStore.getState().switchAccount('owner@example.com');
    const t1 = useTemplateStore.getState().createCustomTemplate({
      name: '로컬 초안',
      content: '# 로컬',
    });

    // Newer remote update wins
    useTemplateStore.getState().reconcileRemoteTemplates([
      {
        ...t1,
        name: '원격 수정본',
        updatedAt: (t1.updatedAt ?? 0) + 5000,
      },
      {
        id: 'tpl-remote-new',
        name: '다른 기기 템플릿',
        description: '아이패드에서 생성',
        category: 'custom',
        content: '# 원격 생성',
        isCustom: true,
        updatedAt: Date.now() + 1000,
        deletedAt: null,
      },
    ]);

    const active = useTemplateStore.getState().getActiveCustomTemplates();
    expect(active.find((t) => t.id === t1.id)?.name).toBe('원격 수정본');
    expect(active.find((t) => t.id === 'tpl-remote-new')?.name).toBe('다른 기기 템플릿');

    // Remote deletion tombstone removes from active list
    useTemplateStore.getState().reconcileRemoteTemplates([
      {
        ...t1,
        name: '원격 수정본',
        deletedAt: (t1.updatedAt ?? 0) + 10_000,
        updatedAt: (t1.updatedAt ?? 0) + 10_000,
      },
    ]);
    expect(useTemplateStore.getState().getActiveCustomTemplates().some((t) => t.id === t1.id)).toBe(
      false
    );
  });
});
