// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import App from '../App';
import { useNoteStore } from '../stores/noteStore';

it('L01 L03 keeps shortcuts, modal focus and sidebar toggling across the split shell', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const original = useNoteStore.getState();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initVault = vi.fn(async () => undefined);
  useNoteStore.setState({ initVault, notes: [], activeNoteId: null });
  const key = (key: string) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true }));
    });
  try {
    await act(async () => root.render(<App />));
    expect(initVault).toHaveBeenCalledTimes(1);
    expect(host.querySelector('aside')).toBeTruthy();
    const share = [...host.querySelectorAll<HTMLButtonElement>('header button')].find(b => b.textContent?.trim() === '공유');
    expect(share).toBeTruthy();
    act(() => share!.click());
    const teamShare = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes('팀 공유'));
    expect(teamShare).toBeTruthy();
    act(() => teamShare!.click());
    const options = [...host.querySelectorAll('[aria-pressed]')];
    expect(options.map(button => button.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['로컬 저장', '개인 온라인 저장', '팀 공유']),
    );
    act(() => {
      const close = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '완료');
      expect(close).toBeTruthy();
      close!.click();
    });
    key('\\');
    expect(host.querySelector('aside')).toBeNull();
    key('\\');
    expect(host.querySelector('aside')).toBeTruthy();
    key('k');
    expect(host.querySelector('[role=dialog]')).toBeTruthy();
    expect(document.activeElement).toBe(host.querySelector('[role=dialog] input'));
    act(() => useNoteStore.setState({ isSaving: true }));
    expect(host.textContent).toContain('저장 중');
    expect(initVault).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    useNoteStore.setState({ quickOpenVisible: false });
    key('k');
    expect(useNoteStore.getState().quickOpenVisible).toBe(false);
  } finally {
    if (host.firstChild) act(() => root.unmount());
    host.remove();
    useNoteStore.setState(original);
    vi.unstubAllGlobals();
  }
});

it('opens signup from an invite link and confirms the prefilled code after Google verification', async () => {
  const { useFolderSyncStore } = await import('../features/sync/folderSyncStore');
  const original = useNoteStore.getState();
  const originalSync = useFolderSyncStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const code = '1234567890abcdef';
  const proof = { server: 'https://test.invalid', email: 'test@gmail.com', signupToken: 'proof', verifiedAt: Date.now() };
  const googleLogin = vi.fn().mockResolvedValueOnce(proof).mockResolvedValueOnce(undefined);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useNoteStore.setState({ initVault: vi.fn(), syncActiveManifests: vi.fn(), activeNoteId: null });
  useFolderSyncStore.setState({ googleLogin, userEmail: null, authToken: '' });
  history.replaceState({}, '', '/#signup=' + code);
  try {
    await act(async () => root.render(<App />));
    expect(location.hash).toBe('');
    expect(host.querySelector<HTMLInputElement>('input[placeholder*="16자리"]')?.value).toBe(code);
    const click = async (label: string) => {
      const button = [...host.querySelectorAll('button')].find(b => b.textContent === label);
      expect(button).toBeTruthy();
      await act(async () => button!.click());
    };
    await click('Google 계정으로 계속하기');
    await click('초대 코드로 가입 완료');
    expect(googleLogin).toHaveBeenLastCalledWith({ pending: proof, code });
  } finally {
    act(() => root.unmount());
    host.remove();
    history.replaceState({}, '', '/');
    useNoteStore.setState(original);
    useFolderSyncStore.setState(originalSync);
    vi.unstubAllGlobals();
  }
});

it('expands nested folders and creates children and notes in the clicked folder', async () => {
  const { useFolderSyncStore, folderSyncStorageKey } = await import('../features/sync/folderSyncStore');
  const original = useNoteStore.getState();
  const originalSync = useFolderSyncStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const vaultId = 'folder-tree-test';
  const createFolder = vi.fn((path: string) => {
    useNoteStore.setState(state => ({ folders: [...state.folders, path], selectedFolder: path }));
    return path;
  });
  const createNote = vi.fn().mockResolvedValue(undefined);
  const deleteFolder = vi.fn().mockResolvedValue(undefined);
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useNoteStore.setState({
    vaultId, notes: [], folders: ['회의록/2026/12월', '읽기 전용'], selectedFolder: null,
    activeNoteId: null, initVault: vi.fn(), createFolder, createNote, deleteFolder,
  });
  useFolderSyncStore.setState({
    folders: {
      [folderSyncStorageKey(vaultId, '읽기 전용')]: {
        folderPath: '읽기 전용', folderId: 'read', syncMode: 'cloud_shared', spaceId: 'team',
        role: 'reader', updatedAt: 1,
      },
    },
  });
  try {
    await act(async () => root.render(<App />));
    expect(button('회의록 접기')).toBeTruthy();
    const menuAction = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(b => b.textContent?.trim() === label)!;
    act(() => button('읽기 전용 폴더 작업')!.click());
    expect(menuAction('새 노트 만들기').disabled).toBe(true);
    expect(menuAction('하위 폴더 만들기').disabled).toBe(true);
    expect(menuAction('폴더 삭제').disabled).toBe(true);
    act(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="닫기"]')!.click());

    act(() => button('회의록 접기')!.click());
    expect(button('회의록/2026 접기')).toBeNull();
    expect(button('회의록 펼치기')?.getAttribute('aria-expanded')).toBe('false');
    act(() => button('회의록 폴더 작업')!.click());
    act(() => menuAction('하위 폴더 만들기').click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="회의록의 하위 폴더 이름"]')!;
    expect(document.activeElement).toBe(input);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '2027');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(createFolder).toHaveBeenCalledWith('회의록/2027');
    expect(button('회의록 접기')?.getAttribute('aria-expanded')).toBe('true');
    act(() => button('회의록/2027 폴더 작업')!.click());
    await act(async () => menuAction('새 노트 만들기').click());
    expect(createNote).toHaveBeenCalledWith('새 노트', undefined, '회의록/2027');
    expect(useNoteStore.getState().selectedFolder).toBe('회의록/2027');
    act(() => button('회의록 폴더 작업')!.click());
    act(() => menuAction('폴더 삭제').click());
    let dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('하위 폴더 3개');
    const action = (label: string) => [...dialog.querySelectorAll('button')].find(b => b.textContent === label)!;
    act(() => action('취소').click());
    expect(deleteFolder).not.toHaveBeenCalled();
    act(() => button('회의록 폴더 작업')!.click());
    act(() => menuAction('폴더 삭제').click());
    dialog = document.body.querySelector('[role="dialog"]')!;
    await act(async () => action('폴더 삭제').click());
    expect(deleteFolder).toHaveBeenCalledWith('회의록');
  } finally {
    act(() => root.unmount());
    host.remove();
    useNoteStore.setState(original);
    useFolderSyncStore.setState(originalSync);
    vi.unstubAllGlobals();
  }
});

it('creates notes in the chosen kanban column and folder', async () => {
  const { useFolderSyncStore, folderSyncStorageKey } = await import('../features/sync/folderSyncStore');
  const { parseFrontmatterProps } = await import('../features/database/frontmatterProps');
  const original = useNoteStore.getState();
  const originalSync = useFolderSyncStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const vaultId = 'kanban-create-test';
  const createNote = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useNoteStore.setState({
    vaultId, vaultReady: true, notes: [], selectedFolder: '회의록', activeNoteId: null,
    folders: ['회의록', '자료/하위', '읽기 전용'], initVault: vi.fn(), createNote,
  });
  useFolderSyncStore.setState({
    folders: {
      [folderSyncStorageKey(vaultId, '읽기 전용')]: {
        folderPath: '읽기 전용', folderId: 'read', syncMode: 'cloud_shared', spaceId: 'team',
        role: 'reader', updatedAt: 1,
      },
    },
  });
  const clickLabel = async (label: string) => act(async () => {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
  });
  const dialog = () => document.body.querySelector('[role="dialog"]');
  try {
    await act(async () => root.render(<App />));
    await act(async () => {
      const view = host.querySelector<HTMLSelectElement>('[aria-label="보기 선택"]')!;
      view.value = 'kanban';
      view.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await clickLabel('진행중 상태로 새 노트 만들기');
    expect(createNote).toHaveBeenCalledTimes(1);
    expect(createNote.mock.calls[0][2]).toBe('회의록');
    expect(parseFrontmatterProps(createNote.mock.calls[0][1]).status).toBe('진행중');
    expect(dialog()).toBeNull();

    act(() => useNoteStore.setState({ selectedFolder: null }));
    await clickLabel('완료 상태로 새 노트 만들기');
    expect(createNote).toHaveBeenCalledTimes(1);
    const choices = [...dialog()!.querySelectorAll('button')];
    expect(choices.map(button => button.textContent?.trim())).not.toContain('읽기 전용');
    expect(choices.map(button => button.textContent?.trim())).toContain('자료');
    await act(async () => choices.find(button => button.textContent?.trim() === '최상위 폴더')!.click());
    expect(createNote).toHaveBeenCalledTimes(2);
    expect(createNote.mock.calls[1][2]).toBeNull();
    expect(parseFrontmatterProps(createNote.mock.calls[1][1]).status).toBe('완료');
    expect(dialog()).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    useNoteStore.setState(original);
    useFolderSyncStore.setState(originalSync);
    vi.unstubAllGlobals();
  }
});

it('switches between the mobile list, tablet drawer and desktop sidebar', async () => {
  const original = useNoteStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerWidth', 360);
  useNoteStore.setState({ initVault: vi.fn(), activeNoteId: null, notes: [], folders: [] });
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  const resize = (width: number) => act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });
  try {
    await act(async () => root.render(<App />));
    expect(host.querySelector('.linknote-sidebar')).toBeTruthy();
    expect(button('새 노트')?.classList.contains('fixed')).toBe(true);
    const view = host.querySelector<HTMLSelectElement>('[aria-label="보기 선택"]')!;
    await act(async () => {
      view.value = 'kanban';
      view.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('.linknote-sidebar')).toBeNull();
    await act(async () => button('노트 목록으로 돌아가기')!.click());
    expect(host.querySelector('.linknote-sidebar')).toBeTruthy();

    resize(820);
    expect(host.querySelector('.linknote-sidebar')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('header button')!.click());
    expect(host.querySelector('.linknote-sidebar')?.classList.contains('fixed')).toBe(true);
    expect(button('사이드바 닫기')).toBeTruthy();

    resize(1280);
    expect(host.querySelector('.linknote-sidebar')?.classList.contains('fixed')).toBe(false);
    act(() => host.querySelector<HTMLButtonElement>('header button')!.click());
    expect(host.querySelector('.linknote-sidebar')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    useNoteStore.setState(original);
    vi.unstubAllGlobals();
  }
});

it('keeps a single editor title when switching notes with properties', async () => {
  const original = useNoteStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const notes = ['첫 노트', '둘째 노트'].map((title, index) => ({
    id: String(index), title, filePath: title + '.md', content: '# ' + title + '\n\n본문',
    contentHash: String(index), updatedAt: index,
  }));
  const metadataRecords = notes.map(({ id, title, filePath, contentHash, updatedAt }) => ({
    noteId: id, title, filePath, contentHash, updatedAt, folderPath: '',
    status: '대기' as const, dueDate: null, tags: [], assignee: null,
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useNoteStore.setState({ initVault: vi.fn(), vaultReady: true, notes, metadataRecords, activeNoteId: notes[0].id });
  try {
    await act(async () => root.render(<App />));
    for (const note of [notes[1], notes[0]]) {
      await act(async () => useNoteStore.setState({ activeNoteId: note.id }));
      expect(host.querySelectorAll('main h1')).toHaveLength(1);
      expect(host.querySelector<HTMLTextAreaElement>('h1 textarea')?.value).toBe(note.title);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    useNoteStore.setState(original);
    vi.unstubAllGlobals();
  }
});
