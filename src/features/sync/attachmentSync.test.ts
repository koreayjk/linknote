import { describe, expect, it } from 'vitest';
import { extractReferencedAssets, planAttachmentSync } from './attachmentSync';
import type { AttachmentRecord, FolderSyncConfig } from '../../types';

function makeAsset(relPath: string, sha256: string): AttachmentRecord {
  const fileName = relPath.split('/').pop() ?? relPath;
  return {
    id: sha256.slice(0, 8),
    noteId: 'n1',
    relPath,
    markdownLink: `assets/${fileName}`,
    folderPath: relPath.includes('/assets/') ? relPath.split('/assets/')[0] : '',
    sha256,
    mimeType: 'image/png',
    sizeBytes: 100,
    ocrStatus: 'done',
    ocrText: '',
    updatedAt: 1,
  };
}

describe('attachmentSync', () => {
  it('excludes local_only folders and selects only referenced deduplicated hashes for shared folders', () => {
    const notes = [
      {
        filePath: '선교회/회의.md',
        content: '포스터: ![포스터](assets/poster-11111111.png)\n자료: ![[assets/guide-22222222.pdf]]',
      },
      {
        filePath: '선교회/중복.md',
        content: '같은 포스터 재참조: ![포스터](assets/poster-11111111.png)',
      },
    ];
    notes.push({ filePath: '선교회/자료/일정.md', content: '![예시](assets/example.png "제목")' });
    const assets = [
      makeAsset('선교회/자료/assets/example.png', '6'.repeat(64)),
      makeAsset('선교회/assets/poster-11111111.png', '1'.repeat(64)),
      makeAsset('선교회/assets/guide-22222222.pdf', '2'.repeat(64)),
      makeAsset('선교회/assets/orphan-33333333.png', '3'.repeat(64)),
      makeAsset('개인/assets/secret-44444444.png', '4'.repeat(64)),
      makeAsset('개인/assets/poster-11111111.png', '5'.repeat(64)),
    ];

    const localOnly: FolderSyncConfig = {
      folderPath: '선교회',
      syncMode: 'local_only',
      spaceId: null,
      updatedAt: 1,
    };
    expect(planAttachmentSync(localOnly, notes, assets)).toEqual([]);

    const shared: FolderSyncConfig = {
      folderPath: '선교회',
      syncMode: 'cloud_shared',
      spaceId: 'space-1',
      updatedAt: 1,
    };
    const planned = planAttachmentSync(shared, notes, assets);
    expect(planned.map((a) => a.sha256)).toEqual(['6'.repeat(64), '1'.repeat(64), '2'.repeat(64)]);
    expect(extractReferencedAssets(notes[0].content)).toEqual([
      'assets/poster-11111111.png',
      'assets/guide-22222222.pdf',
    ]);
  });
});
