import { useEffect, useState } from 'react';

interface Invite {
  id: string;
  expiresAt: number;
  uses: number;
  maxUses: number;
  code?: string;
  link?: string;
}

export function SignupInvites({ server, token }: { server: string; token: string }) {
  const [items, setItems] = useState<Invite[] | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const endpoint = server.replace(/\/+$/, '') + '/signup-invites';
  const authorization = 'Bearer ' + token;

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { headers: { Authorization: authorization }, signal: controller.signal })
      .then(async response => {
        if (response.status === 403) return;
        if (!response.ok) throw new Error();
        const rows = await response.json() as Invite[];
        if (!controller.signal.aborted) setItems(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice('가입 초대 목록을 불러오지 못했습니다.');
      });
    return () => controller.abort();
  }, [endpoint, authorization]);

  async function change(id?: string) {
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch(id ? endpoint + '/' + id : endpoint, {
        method: id ? 'DELETE' : 'POST', headers: { Authorization: authorization },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error();
      if (id) {
        setItems(rows => rows?.filter(item => item.id !== id) ?? []);
        setNotice('초대를 취소했습니다. 이미 가입한 회원은 유지됩니다.');
      } else {
        const invite = await response.json() as Invite;
        setItems(rows => [invite, ...rows ?? []]);
        setNotice('창을 닫기 전에 링크나 코드를 복사해 주세요.');
      }
    } catch {
      setNotice('가입 초대를 변경하지 못했습니다. 창을 다시 열어 목록을 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('복사했습니다.');
    } catch {
      setNotice('표시된 내용을 직접 선택해 복사해 주세요.');
    }
  }

  if (!items) return notice ? <p role="status" className="mb-3 text-xs">{notice}</p> : null;
  return (
    <section className="mb-4 rounded-xl border border-[var(--border-hairline)] p-4 text-xs">
      <h3 className="font-semibold">선교회 회원 가입 초대</h3>
      <p className="my-2">7일간 최대 100명까지 가입할 수 있습니다. 공동 노트는 그룹 초대로 공유하세요.</p>
      <button type="button" disabled={busy} onClick={() => void change()}
        className="rounded-lg bg-[var(--accent)] px-3 py-2 text-white">가입 링크 · 코드 발급</button>
      <p role="status" className="mt-2">{notice}</p>
      {items.map(item => (
        <div key={item.id} className="mt-3 space-y-2 border-t border-[var(--border-hairline)] pt-2">
          <div className="flex justify-between">
            <span>#{item.id.slice(0, 6)} · {item.uses}/{item.maxUses}명 · {new Date(item.expiresAt).toLocaleString()} 만료</span>
            <button type="button" disabled={busy} className="underline" onClick={() => void change(item.id)}>초대 취소</button>
          </div>
          {item.code && [item.code, item.link].map((value, index) => value && (
            <div key={value} className="flex gap-2">
              <input readOnly aria-label={index ? '가입 링크' : '가입 코드'} value={value}
                onFocus={event => event.target.select()} className="min-w-0 flex-1 rounded bg-[var(--bg-sidebar)] p-2" />
              <button type="button" onClick={() => void copy(value)}>{index ? '링크' : '코드'} 복사</button>
            </div>
          ))}
          {item.code && !item.link && <p>웹 주소 설정 전에는 가입 코드를 공유하세요.</p>}
        </div>
      ))}
    </section>
  );
}
