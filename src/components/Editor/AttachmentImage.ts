import { MarkdownImageExtension } from './MarkdownImageExtension';
import { useNoteStore } from '../../stores/noteStore';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { deriveFolderPath } from '../../features/database/frontmatterProps';

export async function readEditorAsset(link: string) {
  const state = useNoteStore.getState();
  const note = state.notes.find(n => n.id === state.activeNoteId);
  if (!note || !state.vaultId) throw new Error('활성 노트가 없습니다.');
  const folder = deriveFolderPath(note.filePath);
  const path = (folder ? folder + '/' : '') + decodeURI(link.replace(/^\.\//, ''));
  return vaultAdapter.readAttachmentBytes(path, state.vaultId);
}

// Keep the durable relative URL in the document. Only the rendered node owns a blob URL.
export const AttachmentImage = MarkdownImageExtension.extend({
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('img');
      dom.alt = node.attrs.alt ?? '';
      dom.title = node.attrs.title ?? '';
      dom.className = 'my-2 inline-block max-w-full rounded-lg border border-zinc-800';
      const src = String(node.attrs.src ?? '');
      if (!/^(?:\.\/)?assets\//.test(src)) {
        dom.src = src;
        return { dom };
      }
      let url: string | undefined;
      let disposed = false;
      const load = async () => {
        if (url || disposed) return;
        try {
          const bytes = await readEditorAsset(src);
          if (disposed || url) return;
          url = URL.createObjectURL(new Blob([bytes.slice()]));
          dom.src = url;
        } catch {
          dom.alt = node.attrs.alt || '첨부파일을 불러올 수 없습니다.';
        }
      };
      void load();
      window.addEventListener('linknote-attachment', load);
      return {
        dom,
        destroy() {
          disposed = true;
          window.removeEventListener('linknote-attachment', load);
          if (url) URL.revokeObjectURL(url);
        },
      };
    };
  },
});
