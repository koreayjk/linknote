// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { useFolderSyncStore as sync } from './folderSyncStore';

afterEach(async () => {
  await sync.getState().logout();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mockGoogle(email: string, validState = true) {
  vi.stubEnv('VITE_GOOGLE_WEB_ID', 'client');
  vi.stubGlobal('crypto', webcrypto);
  const popup = {
    closed: false,
    close: vi.fn(),
    location: {
      href: '',
      replace(url: string) {
        const params = new URL(url).searchParams;
        const state = validState ? params.get('state') : 'wrong';
        this.href = params.get('redirect_uri') + '?code=one&state=' + state;
      },
    },
  };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const exchange = vi.fn(async () => Response.json({
    email, token: 'test-session', personalSpaceId: 'personal-one',
    drive: { accessToken: 'temporary-drive-token', expiresIn: 3600 },
  }));
  vi.stubGlobal('fetch', exchange);
  return exchange;
}

it('connects Drive on Google sign-in and clears access on logout', async () => {
  mockGoogle('member@gmail.com');
  await sync.getState().googleLogin();
  expect(sync.getState().driveSession?.email).toBe('member@gmail.com');
  expect(JSON.stringify(localStorage)).not.toContain('temporary-drive-token');
  await sync.getState().logout();
  expect(sync.getState().driveSession).toBeNull();
});

it('rejects a different Drive account without replacing the existing login', async () => {
  sync.setState({ userEmail: 'member@gmail.com', authToken: 'original' });
  mockGoogle('other@gmail.com');
  await expect(sync.getState().googleLogin()).rejects.toThrow('member@gmail.com');
  expect(sync.getState().authToken).toBe('original');
  expect(sync.getState().driveSession).toBeNull();
});

it('does not exchange a code from a different popup request', async () => {
  const exchange = mockGoogle('member@gmail.com', false);
  await expect(sync.getState().googleLogin()).rejects.toThrow('Google 인증');
  expect(exchange).not.toHaveBeenCalled();
});

it('waits for a signup code and keeps the verified Drive account across a retry', async () => {
  const email = 'new@gmail.com';
  const exchange = mockGoogle(email);
  exchange.mockResolvedValueOnce(Response.json({
    email, signupToken: 'temporary-proof',
    drive: { accessToken: 'drive-grant', expiresIn: 3600 },
  }, { status: 202 }));
  const pending = await sync.getState().googleLogin();
  if (!pending) throw new Error('Expected a signup challenge');
  expect(sync.getState().authToken).toBe('');
  expect(sync.getState().driveSession).toBeNull();
  exchange.mockResolvedValueOnce(Response.json({ error: '만료' }, { status: 403 }));
  await expect(sync.getState().googleLogin({ pending, code: 'abcdefabcdefabcd' })).rejects.toThrow('만료');
  expect(sync.getState().authToken).toBe('');
  await sync.getState().googleLogin({ pending, code: 'https://app.test/#signup=0123456789abcdef' });
  expect(exchange).toHaveBeenLastCalledWith(expect.stringMatching(/\/auth\/signup$/), expect.objectContaining({
    body: JSON.stringify({ code: '0123456789abcdef', signupToken: 'temporary-proof' }),
  }));
  expect(sync.getState().driveSession?.token).toBe('drive-grant');
  expect(sync.getState().userEmail).toBe(email);
  expect(JSON.stringify(localStorage)).not.toContain('temporary-proof');
});
