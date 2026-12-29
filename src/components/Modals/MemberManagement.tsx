import { useEffect, useState } from 'react';

interface Member {
  email: string;
  suspended: boolean;
}

export function MemberManagement({ server, token }: { server: string; token: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const endpoint = server.replace(/\/+$/, '') + '/members';
  const authorization = 'Bearer ' + token;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, {
          headers: { Authorization: authorization }, signal: controller.signal,
        });
        if (response.status === 403) return;
        if (!response.ok) throw new Error();
        const rows = await response.json() as Member[];
        if (!controller.signal.aborted) setMembers(rows);
      } catch {
        if (!controller.signal.aborted) setMessage('회원 목록을 불러오지 못했습니다. 계정 창을 다시 열어 주세요.');
      }
    }
    void load();
    return () => controller.abort();
  }, [endpoint, authorization]);

  async function update(member: Member) {
    setPending(member.email);
    setMessage('');
    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { Authorization: authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ email: member.email, suspended: !member.suspended }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error();
      const updated = await response.json() as Member;
      setMembers(current => current?.map(row => row.email === updated.email ? updated : row) ?? null);
      setMessage(updated.suspended ? '이용을 정지했습니다.' : '이용을 복구했습니다.');
    } catch {
      setMessage('상태 변경을 확인하지 못했습니다. 계정 창을 다시 열어 새 상태를 확인해 주세요.');
    } finally {
      setPending(null);
    }
  }

  if (!members) return message ? <p role="status" className="mb-3 text-xs">{message}</p> : null;
  return (
    <section className="mb-4 rounded-xl border border-[var(--border-hairline)] p-4 text-xs">
      <h3 className="font-semibold">선교회 회원 관리</h3>
      {members.length === 0 && <p className="mt-2">가입한 일반 회원이 없습니다.</p>}
      <ul className="mt-2 max-h-56 divide-y divide-[var(--border-hairline)] overflow-auto">
        {members.map(member => (
          <li key={member.email} className="flex items-center justify-between gap-2 py-2">
            <span className="min-w-0 break-all">{member.email} · {member.suspended ? '정지' : '활동 중'}</span>
            <button type="button" disabled={!!pending} onClick={() => void update(member)}
              aria-label={member.email + (member.suspended ? ' 이용 복구' : ' 이용 정지')}
              className="shrink-0 rounded border border-[var(--border-hairline)] px-2 py-1 disabled:opacity-50">
              {pending === member.email ? '확인 중…' : member.suspended ? '복구' : '정지'}
            </button>
          </li>
        ))}
      </ul>
      {message && <p role="status" className="mt-2">{message}</p>}
    </section>
  );
}
