// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from 'tiptap-markdown';
import { MarkdownImageExtension } from './MarkdownImageExtension';

describe('MarkdownImageExtension & emitUpdate: false [High 09]', () => {
  it('preserves Markdown image syntax losslessly and emits no update on setContent({ emitUpdate: false })', () => {
    let updateCalls = 0;
    const editor = new Editor({
      extensions: [
        StarterKit,
        Markdown.configure({ html: true }),
        MarkdownImageExtension,
      ],
      content: 'docA',
      onUpdate: () => {
        updateCalls += 1;
      },
    });

    try {
      const input = 'docB\n\n![photo](assets/photo.png)';
      editor.commands.setContent(input, { emitUpdate: false });
      expect(updateCalls).toBe(0);

      const storage = editor.storage as unknown as {
        markdown: { getMarkdown: () => string };
      };
      expect(storage.markdown.getMarkdown().trim()).toBe(input);
    } finally {
      editor.destroy();
    }
  });
});
