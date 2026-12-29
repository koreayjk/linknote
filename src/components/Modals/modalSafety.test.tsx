// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { useTrashAndHistoryStore } from '../../features/history/trashAndHistoryStore';
import { SharePublishModal } from './SharePublishModal';
import { QuickOpenModal } from './QuickOpenModal';
import { TrashModal } from './TrashModal';

const note = { id: 'a', title: 'same', content: '', contentHash: 'test', filePath: 'a.md', updatedAt: 1 };
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useTrashAndHistoryStore.setState({ trash: [] });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function type(text: string) {
  const input = container.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps the newest 100 trash entries independently for each vault', () => {
  vi.useFakeTimers();
  const store = useTrashAndHistoryStore.getState();
  store.moveToTrash('B', note);
  for (let i = 0; i < 101; i++) store.moveToTrash('A', { ...note, id: String(i) });
  expect(store.getVaultTrash('B')).toHaveLength(1);
  expect(store.getVaultTrash('A')).toHaveLength(100);
  expect(store.getVaultTrash('A')[0].originalNoteId).toBe('100');
  vi.setSystemTime(Date.now() + 31 * 86400000);
  expect(store.getVaultTrash('A')).toHaveLength(0);
});

it('resets the publish form on note change and reopen', () => {
  const render = (id: string, open = true) => act(() => root.render(
    <SharePublishModal open={open} note={{ ...note, id }} onClose={vi.fn()} />
  ));
  render('a');
  type('first');
  expect(container.querySelector('input')!.value).toBe('first');
  render('b');
  expect(container.querySelector('input')!.value).toBe('');
  type('second');
  render('b', false);
  render('b');
  expect(container.querySelector('input')!.value).toBe('');
});

it('focuses the named trash dialog, supports Escape and restores focus', () => {
  const previous = document.createElement('button');
  document.body.append(previous);
  previous.focus();
  const close = vi.fn();
  act(() => root.render(<TrashModal open vaultId="A" onClose={close} onRestore={vi.fn()} />));
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toContain('100');
  expect(document.activeElement).toBe(dialog.querySelector('input'));
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(close).toHaveBeenCalledOnce();
  act(() => root.render(null));
  expect(document.activeElement).toBe(previous);
  previous.remove();
});

it('reports search failures, retries, prevents duplicate pagination and clears timers', async () => {
  vi.useFakeTimers();
  const notes = Array.from({ length: 22 }, (_, i) => ({ ...note, id: String(i) }));
  const spy = vi.spyOn(vaultAdapter, 'searchNotes').mockRejectedValueOnce(new Error('error'));
  act(() => root.render(<QuickOpenModal open notes={notes} onClose={vi.fn()} onSelectNote={vi.fn()} onCreateNote={vi.fn()} />));
  type('same');
  await act(() => vi.advanceTimersByTimeAsync(151));
  expect(container.querySelector('[role="alert"]')).toBeTruthy();
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)!;
  await act(async () => button('다시 시도').click());
  const more = button('더 보기');
  await act(async () => { more.click(); more.click(); });
  expect(spy).toHaveBeenCalledTimes(3);
  expect(spy.mock.calls[2][2]?.after?.noteId).toBeDefined();
  expect(container.querySelectorAll('button')).toHaveLength(24);
  type('next');
  act(() => root.render(null));
  await vi.advanceTimersByTimeAsync(151);
  expect(spy).toHaveBeenCalledTimes(3);
});
