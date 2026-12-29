import { Node, mergeAttributes, InputRule } from '@tiptap/core';

export interface WikiLinkOptions {
  onClickLink?: (target: string) => void;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wikiLink: {
      insertWikiLink: (target: string, label?: string) => ReturnType;
    };
  }
}

export const WikiLinkExtension = Node.create<WikiLinkOptions>({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,

  addOptions() {
    return {
      onClickLink: undefined,
    };
  },

  addAttributes() {
    return {
      target: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-target') || '',
        renderHTML: (attrs) => ({ 'data-target': attrs.target }),
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label'),
        renderHTML: (attrs) => (attrs.label ? { 'data-label': attrs.label } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wiki-link="true"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = node.attrs.label || node.attrs.target;
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-wiki-link': 'true',
        class:
          'inline-flex items-center rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.94em] font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 cursor-pointer hover:bg-[var(--accent-soft-hover)] transition-colors',
      }),
      `[[${label}]]`,
    ];
  },

  addCommands() {
    return {
      insertWikiLink:
        (target: string, label?: string) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: { target, label: label ?? null },
          });
        },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: /\[\[([^[\]\n]+?)\]\]$/,
        handler: ({ state, range, match }) => {
          const inner = match[1].trim();
          if (!inner) return;
          const pipeIdx = inner.indexOf('|');
          const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
          const label = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : null;
          const node = this.type.create({ target, label });
          state.tr.replaceWith(range.from, range.to, node);
        },
      }),
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: { write: (text: string) => void }, node: { attrs: { target: string; label?: string | null } }) {
          const { target, label } = node.attrs;
          state.write(label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`);
        },
        parse: {
          // Handled during markdown pre-processing in NoteEditor
        },
      },
    };
  },
});

/**
 * Converts raw [[target]] or [[target|label]] tokens in Markdown into inline HTML spans
 * so TipTap parses them directly into wikiLink nodes on document load.
 */
export function preprocessWikiLinksForEditor(markdown: string): string {
  return markdown.replace(/\[\[([^[\]\n]+?)\]\]/g, (_, inner: string) => {
    const trimmed = inner.trim();
    const pipeIdx = trimmed.indexOf('|');
    const target = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
    const label = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1).trim() : '';
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<span data-wiki-link="true" data-target="${esc(target)}"${
      label ? ` data-label="${esc(label)}"` : ''
    }>[[${esc(label || target)}]]</span>`;
  });
}
