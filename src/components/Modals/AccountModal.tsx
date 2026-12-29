import { useEffect, useState } from 'react';
import { signupCode, type PendingSignup } from '../../features/sync/googleLogin';
import { SignupInvites } from './SignupInvites';
import { MemberManagement } from './MemberManagement';
import { Check, Copy, Link2, LogOut, Plus, UserCheck, Users, X } from 'lucide-react';
import {
  useFolderSyncStore,
} from '../../features/sync/folderSyncStore';
import { useTemplateStore } from '../../features/templates/templateStore';
import { useNoteStore } from '../../stores/noteStore';

interface AccountModalProps {
  open: boolean;
  onClose: () => void;
}

export function AccountModal({ open, onClose }: AccountModalProps) {
  const {
    serverUrl,
    userEmail,
    userName,
    personalSpaceId,
    groups,
    invites,
    googleLogin,
    authToken,
    requestLoginCode,
    verifyLoginCode,
    createGroup,
    createInviteLink,
    joinInviteCode,
  } = useFolderSyncStore();

  const [emailInput, setEmailInput] = useState(userEmail ?? '');
  const [nameInput, setNameInput] = useState(userName ?? '');
  const [newGroupName, setNewGroupName] = useState('');
  const [inviteGroupId, setInviteGroupId] = useState<string>(groups[0]?.id ?? '');
  const [inviteRole, setInviteRole] = useState<'reader' | 'editor'>('reader');
  const [joinCode, setJoinCode] = useState(() => new URLSearchParams(location.search).get('invite') ?? '');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const anonymousTemplateCount = useTemplateStore((s) => s.getAnonymousTemplateCount());
  const adoptAnonymousTemplates = useTemplateStore(
    (s) => s.adoptAnonymousTemplatesIntoActiveAccount
  );

  const [pending, setPending] = useState<PendingSignup | null>(null);
  const [registrationCode, setRegistrationCode] = useState('');
  useEffect(() => {
    const readInvite = () => {
      if (!location.hash.startsWith('#signup=')) return;
      const code = signupCode(location.hash);
      setRegistrationCode(code);
      setFeedback(code ? '선교회 가입 초대를 받았습니다.' : '가입 링크를 확인해 주세요.');
      queueMicrotask(() => {
        if (location.hash.startsWith('#signup=')) history.replaceState(history.state, '', location.pathname + location.search);
      });
    };
    readInvite();
    window.addEventListener('hashchange', readInvite);
    return () => window.removeEventListener('hashchange', readInvite);
  }, []);
  useEffect(() => {
    if (authToken || !open) setPending(null);
    if (authToken) setRegistrationCode('');
  }, [authToken, open]);

  if (!open) return null;

  const handleRequestOtp = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const challenge = await requestLoginCode(emailInput);
      setChallengeToken(challenge.challengeToken);
      if (challenge.devCode) {
        setOtpInput(challenge.devCode);
        setFeedback(`개발 환경 인증 코드(${challenge.devCode})가 자동 입력되었습니다. 확인을 눌러 로그인하세요.`);
      } else {
        setFeedback('이메일로 발송된 6자리 인증 코드를 입력해 주세요.');
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '인증 코드 요청에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!challengeToken) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await verifyLoginCode({
        email: emailInput,
        code: otpInput,
        challengeToken,
        displayName: nameInput,
      });
      setChallengeToken(null);
      setOtpInput('');
      void useNoteStore.getState().syncActiveManifests();
      const activeId = useNoteStore.getState().activeNoteId;
      if (activeId) useNoteStore.getState().selectNote(activeId);
      setFeedback(
        `이메일 인증 완료! 개인 클라우드(${res.personalSpaceId})와 자동 동기화됩니다.`
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '인증 코드 확인에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const proof = await googleLogin(pending ? { pending, code: registrationCode } : undefined);
      if (proof) {
        setPending(proof);
        setFeedback('Google 인증 완료. 10분 안에 초대 코드로 가입을 완료해 주세요.');
        return;
      }
      void useNoteStore.getState().syncActiveManifests();
      const activeId = useNoteStore.getState().activeNoteId;
      if (activeId) useNoteStore.getState().selectNote(activeId);
      setFeedback(useFolderSyncStore.getState().driveSession
        ? '로그인 완료 · 백업 메뉴에서 개인 Drive에 저장할 수 있습니다.'
        : '로그인 완료 · Drive 백업을 사용하려면 백업 메뉴에서 권한을 허용해 주세요.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Google 로그인 실패');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInvite = async (url: string, code: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 2000);
    }
  };

  return (
    <div
      style={{ backgroundColor: 'var(--scrim)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="max-h-[86vh] w-full max-w-xl overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {authToken ? '내 계정 · 그룹 초대' : '선교회 회원 가입 · 로그인'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. One-Click Account Login */}
        <section className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
            {authToken ? '1. 내 계정' : '개인 공간 만들기 또는 로그인'}
          </div>
          {userEmail && authToken ? (
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {userName} ({userEmail})
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                  개인 공간: {personalSpaceId}
                </div>
                {anonymousTemplateCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const count = adoptAnonymousTemplates();
                      setFeedback(`비로그인 상태에서 만든 템플릿 ${count}개를 현재 계정으로 가져왔습니다.`);
                    }}
                    className="mt-1.5 text-[11px] font-medium text-[var(--accent)] hover:underline"
                  >
                    비로그인 로컬 템플릿 {anonymousTemplateCount}개를 이 계정으로 가져오기 →
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  void useNoteStore.getState().handleSyncLogout();
                  setFeedback('로그아웃되었습니다. 이제 완전 오프라인 모드로 동작합니다.');
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>로그아웃</span>
              </button>
            </div>
          ) : (
            <>
              {userEmail && (
                <button type="button" disabled={busy} onClick={() => void useNoteStore.getState().handleSyncLogout()}
                  className="mb-2 text-xs text-[var(--accent)]">
                  {userEmail} 로그아웃 · 계정 변경
                </button>
              )}
              <p className="mb-2.5 text-[11px] text-[var(--text-secondary)]">
                {joinCode && <>공동 공간 초대를 받았습니다. 로그인 후 합류해 주세요.<br /></>}
                처음 가입할 때 Google 인증 후 선교회 초대 코드를 확인합니다. 가입하면 현재 보관함의 개인 동기화가 시작됩니다.
              </p>
              {(pending || registrationCode) && (
                <label className="mb-3 block text-xs">
                  {pending ? pending.email + ' · 가입 코드' : '초대 링크에서 가져온 가입 코드'}
                  <input value={registrationCode} disabled={busy}
                    onChange={event => setRegistrationCode(event.target.value)}
                    placeholder="16자리 가입 코드 또는 링크"
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2" />
                </label>
              )}
              <button type="button" disabled={busy} onClick={() => void handleGoogle()}
                className="w-full rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {busy ? '확인 중…' : pending ? '초대 코드로 가입 완료' : 'Google 계정으로 계속하기'}
              </button>
              <p className="my-2 text-xs text-[var(--text-muted)]">
                Drive 권한을 허용하면 같은 계정에 백업할 수 있습니다.
              </p>
              {pending ? (
                <button type="button" disabled={busy} className="text-xs underline"
                  onClick={() => { setPending(null); setFeedback(null); }}>Google 계정 다시 선택</button>
              ) : (<>
              <p className="mb-2 text-xs text-[var(--text-secondary)]">
                기존 회원 이메일 로그인
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => { setEmailInput(e.target.value); setChallengeToken(null); setOtpInput(''); }}
                  placeholder="이메일 주소 (예: user@example.com)"
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="표시 이름 (선택)"
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRequestOtp()}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  인증 코드 받기
                </button>
              </div>
              {challengeToken && (
                <div className="mt-2.5 flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value)}
                    placeholder="6자리 인증 코드"
                    className="w-36 rounded-lg border border-[var(--accent)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy || otpInput.trim().length < 6}
                    onClick={() => void handleVerifyOtp()}
                    className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    코드 확인
                  </button>
                </div>
              )}
              </>)}
            </>
          )}
        </section>

        {userEmail && authToken && (<>
        <MemberManagement key={serverUrl + authToken} server={serverUrl} token={authToken} />
        <SignupInvites key={serverUrl + userEmail} server={serverUrl} token={authToken} />
        <section className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>2. 그룹 관리 · 초대 링크</span>
          </div>
          <p className="mb-3 text-[11px] text-[var(--text-secondary)]">
            선교회 회원으로 로그인한 뒤 초대 링크나 코드를 입력해 그룹에 참여할 수 있습니다.
          </p>

          {/* Create Group */}
          <div className="mb-3 flex gap-2">
            <input
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="새 그룹 이름 (예: 기획팀, 디자인팀)"
              className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={async () => {
                if (!newGroupName.trim()) return;
                const grp = await createGroup(newGroupName);
                setInviteGroupId(grp.id);
                setNewGroupName('');
                setFeedback(`'${grp.name}' 그룹을 만들었습니다.`);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>그룹 추가</span>
            </button>
          </div>

          {/* Generate Invite Link */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <select
              value={inviteGroupId}
              onChange={(e) => setInviteGroupId(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'reader' | 'editor')}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="reader">읽기 전용 초대</option>
              <option value="editor">편집 가능 초대</option>
            </select>
            <button
              type="button"
              onClick={async () => {
                try {
                  const inv = await createInviteLink({ groupId: inviteGroupId || null, role: inviteRole });
                  setFeedback('공동 공간 초대를 발급했습니다.');
                  await handleCopyInvite(inv.url, inv.code).catch(() => {
                    setFeedback('초대를 발급했습니다. 표시된 링크 또는 코드를 직접 복사해 주세요.');
                  });
                } catch (error) {
                  setFeedback(error instanceof Error ? error.message : '초대 발급에 실패했습니다.');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>초대 링크 만들기</span>
            </button>
          </div>

          {invites.length > 0 && (
            <div className="space-y-1.5">
              {invites.slice(0, 4).map((inv) => (
                <div
                  key={inv.code}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11px]"
                >
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-semibold text-[var(--text-primary)]">
                      {inv.groupName ?? '전체'}
                    </span>{' '}
                    <span className="text-[var(--text-muted)]">
                      ({inv.role === 'reader' ? '읽기 전용' : '편집 가능'}) ·
                    </span>{' '}
                    <span className="font-mono text-[var(--accent)]">{inv.url}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite(inv.url, inv.code)}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)]"
                  >
                    {copiedCode === inv.code ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedCode === inv.code ? '복사됨' : '복사'}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Join via Invite Link */}
        <section className="mb-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-4">
          <div className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
            3. 받은 초대 링크로 합류하기
          </div>
          <div className="flex gap-2">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="초대 링크 또는 코드 붙여넣기"
              className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await joinInviteCode(joinCode);
                  void useNoteStore.getState().syncActiveManifests();
                  const activeId = useNoteStore.getState().activeNoteId;
                  if (activeId) useNoteStore.getState().selectNote(activeId);
                  setJoinCode('');
                  const url = new URL(location.href);
                  if (url.searchParams.has('invite')) {
                    url.searchParams.delete('invite');
                    history.replaceState(history.state, '', url);
                  }
                  setFeedback(
                    `공유 공간(${res.spaceId})에 '${
                      res.role === 'admin' ? '관리자' : res.role === 'reader' ? '읽기 전용' : '편집 가능'
                    }' 권한으로 합류했습니다.`
                  );
                } catch (err) {
                  setFeedback(err instanceof Error ? err.message : '합류에 실패했습니다.');
                }
              }}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              합류하기
            </button>
          </div>
        </section>

        </>)}

        {feedback && (
          <div className="mb-3 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent)]">
            {feedback}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            완료
          </button>
        </div>
      </div>
    </div>
  );
}
