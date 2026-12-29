import { afterEach, expect, it, vi } from 'vitest';
import { useFolderSyncStore as sync } from './folderSyncStore';

const original = sync.getState();
afterEach(() => {
  sync.setState(original);
  vi.unstubAllGlobals();
});

it('keeps the active space when logged out, rejected, or offline', async () => {
  sync.setState({ defaultSpaceId: 'original', authToken: '' });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(sync.getState().joinInviteCode('code')).rejects.toThrow('로그인');
  expect(fetch).not.toHaveBeenCalled();
  sync.setState({ authToken: 'session' });
  for (const [status, message] of [[404, '찾을 수'], [410, '만료'], [403, '합류할 수']] as const) {
    fetch.mockResolvedValueOnce(new Response(null, { status }));
    await expect(sync.getState().joinInviteCode('code')).rejects.toThrow(message);
    expect(sync.getState().defaultSpaceId).toBe('original');
  }
  fetch.mockRejectedValueOnce(new Error('offline'));
  await expect(sync.getState().joinInviteCode('code')).rejects.toThrow('연결');
  expect(sync.getState().defaultSpaceId).toBe('original');

  fetch.mockResolvedValueOnce(Response.json({ spaceId: 'approved', role: 'admin' }));
  await expect(sync.getState().joinInviteCode('code')).resolves.toEqual({ spaceId: 'approved', role: 'admin' });
  expect(sync.getState().defaultSpaceId).toBe('approved');
});

it('only saves invites issued by the server', async () => {
  sync.setState({ defaultSpaceId: 'shared', authToken: 'session', invites: [] });
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  const create = () => sync.getState().createInviteLink({ groupId: null, role: 'reader' });
  await expect(create()).rejects.toThrow('권한');
  expect(sync.getState().invites).toEqual([]);
  const url = 'https://app.test/?invite=valid';
  fetch.mockResolvedValueOnce(Response.json({ code: 'valid', url }));
  expect(await create()).toMatchObject({ code: 'valid', url });
  expect(sync.getState().invites).toHaveLength(1);
});
