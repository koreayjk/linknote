import { Node, mergeAttributes } from '@tiptap/core';

/**
 * Issue 09 Fix: Registers an inline `image` node with TipTap + `tiptap-markdown`
 * so Markdown image syntax (`![alt](src)` and `![alt](src "title")`) parses and
 * serializes losslessly instead of being stripped on note load.
 */
export const MarkdownImageExtension = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  draggable: true,
  atom: true,

  addAttributes() {
    return {
      src: {
        default: null,
      },
      alt: {
        default: null,
      },
      title: {
        default: null,
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        class: 'my-2 inline-block max-w-full rounded-lg border border-zinc-800',
      }),
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(
          state: { write: (text: string) => void },
          node: { attrs: { src?: string | null; alt?: string | null; title?: string | null } }
        ) {
          const src = String(node.attrs.src ?? '');
          const alt = String(node.attrs.alt ?? '').replace(/([[\]])/g, '\\$1');
          const title = node.attrs.title
            ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"`
            : '';
          state.write(`![${alt}](${src}${title})`);
        },
        parse: {
          // Handled directly by markdown-it's <img> parser into parseHTML().
        },
      },
    };
  },
});
