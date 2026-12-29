/// <reference types="vite/client" />
import { invoke } from '@tauri-apps/api/core';
import { isTauriEnv } from '../../lib/vaultAdapter';

export interface LoginSession {
  email: string;
  personalSpaceId: string;
  ownedTeamSpaceId?: string;
  token: string;
  displayName: string;
  drive?: { accessToken: string; expiresIn: number };
}

export interface PendingSignup {
  server: string;
  signupToken: string;
  email: string;
  displayName?: string;
  drive?: LoginSession['drive'];
  verifiedAt: number;
}

export function signupCode(input: string) {
  const value = input.trim().split('#signup=').pop()!.replace(/[-\s]/g, '');
  return /^[a-f0-9]{16}$/i.test(value) ? value.toLowerCase() : '';
}

export async function completeSignup(server: string, pending: PendingSignup, input: string) {
  const code = signupCode(input);
  if (!code) throw new Error('16자리 가입 코드 또는 초대 링크를 입력해 주세요.');
  if (pending.server !== server) throw new Error('서버가 변경되었습니다. 다시 로그인해 주세요.');
  const response = await fetch(server.replace(/\/+$/, '') + '/auth/signup', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, signupToken: pending.signupToken, displayName: pending.displayName }),
    signal: AbortSignal.timeout(20000),
  });
  const session = await response.json() as LoginSession & { error?: string };
  if (!response.ok || !session.token || session.email !== pending.email) {
    throw new Error(session.error || '가입을 완료하지 못했습니다.');
  }
  if (pending.drive) {
    const elapsed = Math.ceil((Date.now() - pending.verifiedAt) / 1000);
    session.drive = { ...pending.drive, expiresIn: pending.drive.expiresIn - elapsed };
  }
  return session;
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function waitForCallback(popup: Window, redirect: string) {
  const deadline = Date.now() + 180_000;
  return new Promise<string>((resolve, reject) => {
    const timer = window.setInterval(() => {
      if (popup.closed || Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error('Google 로그인이 취소되었거나 시간이 만료되었습니다.'));
        return;
      }
      try {
        const current = new URL(popup.location.href);
        if (current.origin + current.pathname !== redirect) return;
        clearInterval(timer);
        resolve(current.search);
      } catch {
        // The Google origin is inaccessible until it redirects back to LinkNote.
      }
    }, 250);
  });
}

export async function signInWithGoogle(server: string, expectedEmail: string | null): Promise<LoginSession | PendingSignup> {
  const desktop = isTauriEnv();
  const clientId = desktop ? import.meta.env.VITE_GOOGLE_DESKTOP_ID : import.meta.env.VITE_GOOGLE_WEB_ID;
  if (!clientId) throw new Error('관리자가 Google 로그인 설정을 완료해야 합니다.');
  const base = new URL(server);
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) {
    throw new Error('Google 로그인에는 HTTPS 서버가 필요합니다.');
  }
  const popup = desktop ? null : window.open('about:blank', '_blank', 'popup,width=520,height=680');
  if (!desktop && !popup) throw new Error('Google 로그인 팝업을 허용해 주세요.');
  const state = crypto.randomUUID();
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  let redirectUri = location.origin + '/google-callback.html';
  let query: string;
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    auth.search = new URLSearchParams({
      client_id: clientId, response_type: 'code', state,
      code_challenge: encode(new Uint8Array(hash)), code_challenge_method: 'S256',
      scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
      ...(expectedEmail ? { login_hint: expectedEmail } : { prompt: 'select_account' }),
    }).toString();
    if (popup) {
      auth.searchParams.set('redirect_uri', redirectUri);
      popup.location.replace(auth.href);
      query = await waitForCallback(popup, redirectUri);
    } else {
      [redirectUri, query] = await invoke<[string, string]>('google_login', { authUrl: auth.href })
        .catch(error => { throw new Error(String(error)); });
    }
  } finally {
    popup?.close();
  }
  const result = new URLSearchParams(query);
  const code = result.get('code');
  if (!code || result.get('state') !== state) throw new Error('Google 인증을 완료하지 못했습니다.');
  const response = await fetch(server.replace(/\/+$/, '') + '/auth/google', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, verifier, redirectUri, desktop }),
    signal: AbortSignal.timeout(20000),
  });
  const session = await response.json() as LoginSession & { error?: string; signupToken?: string };
  if (response.status === 202 && session.signupToken && session.email && !expectedEmail) {
    return { server, email: session.email, displayName: session.displayName, drive: session.drive,
      signupToken: session.signupToken, verifiedAt: Date.now() };
  }
  if (!response.ok || !session.token || !session.email) throw new Error(session.error || 'Google 로그인 실패');
  if (expectedEmail && session.email !== expectedEmail) {
    throw new Error('로그인 중인 ' + expectedEmail + ' 계정을 선택해 주세요.');
  }
  return session;
}
