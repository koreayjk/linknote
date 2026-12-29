# LinkNote Worker 환경 분리

로컬 개발은 `npm run dev`로 시작한다. 기본 `wrangler.toml`의 D1과 R2는 개발용이며 로컬 에뮬레이터를 사용한다. 개발 비밀값은 추적되지 않는 `.dev.vars`에 둔다.

| 대상 | Worker | D1 | R2 | 배포 작업의 환경 변수 |
|---|---|---|---|---|
| staging | linknote-sync-server-staging | linknote-sync-staging | linknote-attachments-staging | STAGING_D1_DATABASE_ID, STAGING_LOGIN_MAILER |
| production | linknote-sync-server | linknote-sync | linknote-attachments | PRODUCTION_D1_DATABASE_ID, PRODUCTION_LOGIN_MAILER |

각 환경에서 D1 마이그레이션 0001~0005를 적용하고 해당 Worker의 AUTH_SECRET, ADMIN_EMAILS와 비공개 메일 서비스 바인딩을 준비한다. 메일 서비스 변수에는 Worker 이름을 넣는다. 인증 서비스 요건은 [AUTH.md](AUTH.md)에 있다. 기존 운영 Worker 이름과 버킷 이름은 유지한다.

`npm run preflight -- staging` 또는 `npm run preflight -- production`은 환경별 설정을 임시 생성해 Wrangler dry run, 원격 비밀값 이름, 버킷, 메일 Worker 배포 목록, D1 스키마를 확인한다. D1에는 읽기 전용 조회만 보낸다. 실제 이메일 전달과 비밀값 자체의 유효성은 별도 검증이 필요하다.

승인된 배포에서만 `npm run deploy -- staging` 또는 `npm run deploy -- production`을 사용한다. 동일한 사전 검사를 통과한 경우에만 해당 Worker 배포를 실행한다. 대상 생략 시 중단한다. 설정 파일은 명령 종료 시 제거한다.
