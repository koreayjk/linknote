# Email login prerequisites

Apply D1 migrations through 0005 before enabling code requests. Use a distinct AUTH_SECRET for each environment. A private Worker service binding named LOGIN_MAILER receives POST /send-code with JSON fields email, code and expiresAt (Unix milliseconds). The service must send the six-digit code to the specified recipient, keep request bodies out of logs, and return 2xx only on successful acceptance. Missing delivery configuration returns 503. No provider credentials are stored in the repository.

A new request for the same address replaces the last challenge after a 60-second cooldown. Each challenge allows five attempts over five minutes. Local development can opt in via ALLOW_DEV_QUICK_LOGIN=true in .dev.vars on loopback only. Use local storage and a separate development secret.

Old bearer tokens require a new sign-in. Routes to the old shared team-space are blocked because earlier logins assigned every account administrator rights. Review membership and outstanding invites before any migration of that space. Its stored data is preserved. Review previously published pages separately.

## 선교회 회원과 개인 Google Drive

Worker 비밀값 `ADMIN_EMAILS`에 최초 가입 초대 관리자 이메일을 설정한다. 여러 주소는 쉼표로 구분한다. 기존 `MEMBER_EMAILS`는 이전 회원의 로그인 호환용으로 유지할 수 있다. 기존 일반 회원은 가입 초대를 발급할 수 없다.

계정 창에서 관리자가 가입 링크와 16자리 코드를 발급한다. 링크는 GOOGLE_WEB_REDIRECT의 웹 원본 주소를 사용한다. 발급 시 링크 또는 코드를 복사한다. D1에는 코드 해시만 저장하므로 이후 목록에서는 사용 인원, 만료일 확인과 취소가 가능하다. 링크를 전달받은 Google 사용자 누구나 7일간 최대 100명까지 가입할 수 있다. 취소하면 이후 가입을 차단하고 기존 회원은 유지한다.

신규 회원은 링크를 열거나 앱을 실행해 Google 인증 후 10분 이내에 코드를 확인하고 가입한다. 가입 기록은 D1 app_members에 저장한다. 공동 공간 초대는 가입 후 별도로 진행한다. 이미 가입한 이메일은 이후 Google 또는 이메일 코드로 로그인할 수 있다.

Google Cloud에서 Drive API를 사용 설정하고 Google Auth Platform에서 대상 사용자와 동의 화면을 구성한다. 요청 범위는 openid, email, profile, drive.file이다. 배포할 플랫폼에 맞춰 OAuth 클라이언트를 생성한다.

| 플랫폼 | 앱 빌드 변수 | Worker 비밀값 |
|---|---|---|
| 웹 | VITE_GOOGLE_WEB_ID | GOOGLE_WEB_ID, GOOGLE_WEB_SECRET, GOOGLE_WEB_REDIRECT |
| 데스크톱 | VITE_GOOGLE_DESKTOP_ID | GOOGLE_DESKTOP_ID, GOOGLE_DESKTOP_SECRET |

각 ID는 같은 플랫폼의 앱과 Worker에 동일하게 지정한다. 웹의 승인된 리디렉션 URI와 GOOGLE_WEB_REDIRECT는 앱 원본 주소에 /google-callback.html 을 붙인 값으로 일치시킨다. 데스크톱은 Desktop app 유형으로 생성하고 기본 브라우저와 임시 루프백 포트를 사용한다. 앱의 VITE_SYNC_SERVER_URL은 해당 Worker 주소로 설정한다. 클라이언트 비밀값은 Worker에만 둔다.

테스트 계정으로 가입 후 개인 노트, 공유 노트, 동기화 제외 노트를 만들고 개인 Drive 백업에 개인 동기화 노트만 들어가는지 확인한다. Drive 권한은 메모리에만 유지한다. 재시작 또는 만료 후에는 백업 창에서 같은 계정으로 재연결한다.

관리자는 계정 창에서 일반 회원을 정지하거나 복구할 수 있다. 정지하면 이후 인증과 클라우드 접근이 차단된다. 실시간 연결은 메시지를 처리할 때와 유휴 연결의 주기 점검에서 정지 상태를 확인한다. 복구하면 기존 공동 공간 권한으로 다시 접속할 수 있다. 기기에 이미 내려받은 노트와 과거에 공개한 링크는 별도로 관리한다.
