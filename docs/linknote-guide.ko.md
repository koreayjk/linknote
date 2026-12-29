# LinkNote 선교회 사용과 운영 안내

## 어떤 목적으로 만들었나

LinkNote는 선교회 구성원이 개인 메모와 공동 자료를 한 앱에서 관리하기 위해 만든 일반 노트 앱입니다. 예를 들어 개인적으로 준비한 초안은 비공개로 두고, 팀에서 함께 볼 회의록이나 일정은 공동 폴더에 정리할 수 있습니다. 외부에 전달할 안내문은 웹 링크로 따로 발행할 수 있습니다.

회원은 자기 Google 계정으로 로그인하고, 백업도 같은 계정의 Drive에 직접 저장합니다. 운영자는 앱에서 가입 초대를 발급하고 회원을 관리합니다. 배포를 넘겨받은 선교회 담당자가 자기 Cloudflare 계정에서 서비스를 운영할 수 있습니다.

[일반 Note App GitHub 저장소](https://github.com/JuhwanLee0/Note_APP)에는 일반 LinkNote 앱과 동기화 서버가 들어 있습니다.

## 회원은 어떻게 사용하나

1. **가입과 로그인** — 운영자가 보내준 가입 링크를 열고 **Google 계정으로 계속하기**를 누릅니다. 코드를 받았다면 계정 창에서 Google 인증 후 16자리 코드를 입력합니다. 가입한 뒤에는 같은 Google 계정으로 로그인하면 됩니다.
2. **노트 정리** — 왼쪽 폴더 트리에서 폴더를 고릅니다. 폴더 옆 **···** 메뉴에서 새 노트나 하위 폴더를 만들 수 있습니다. 사이드바 **보기**에서 에디터·표·칸반·캘린더·그래프로 전환합니다. 칸반 열의 **+**로 그 상태의 노트를 바로 만들 수 있습니다.
3. **저장 방식 선택** — 폴더 옆 **··· → 폴더 설정** 또는 노트 상단 **공유 → 팀 공유 · 폴더 저장 방식**에서 고릅니다.

| 선택 | 저장되는 곳과 용도 |
| --- | --- |
| **로컬 저장** | 현재 기기의 보관함에 저장합니다. 웹에서는 현재 브라우저의 보관함을 사용합니다. 다른 기기에는 동기화되지 않습니다. |
| **개인 온라인 저장** | 선교회 Cloudflare 서버의 내 개인 공간에 동기화합니다. 같은 계정으로 다른 기기에서 이어 볼 때 사용합니다. |
| **팀 공유** | 선교회 Cloudflare 서버의 공동 공간에 동기화합니다. 초대받아 권한을 받은 회원이 열람하거나 편집합니다. |
| **Google Drive 백업** | 백업 버튼을 누른 시점의 개인 온라인 노트를 내 Drive에 JSON 파일로 복사합니다. 복원용 사본입니다. |

폴더가 온라인 저장으로 설정돼 있어도 개별 노트의 **··· → 동기화 제외**로 그 노트를 기기에만 둘 수 있습니다. 외부에 읽기 전용 페이지를 전달할 때는 **공유 → 웹 공유**를 사용합니다. 선교회 가입 링크, 공동 공간 초대, 외부 웹 발행 링크는 용도가 각각 다릅니다.

### 내 Google Drive에 백업하기

1. LinkNote에 로그인하고, 백업할 노트가 든 폴더를 **개인 온라인 저장**으로 설정합니다.
2. 사이드바 아래 **구글 드라이브 백업**을 엽니다. 연결이 필요하면 **Google Drive 연결**을 누르고 LinkNote에 로그인한 것과 같은 Google 계정을 선택해 권한을 허용합니다.
3. **내 Drive에 백업**을 누릅니다. 완료 메시지가 뜨면 내 Drive에서 `LinkNote_Backup_YYYY-MM-DD.json` 파일을 확인합니다.
4. 복원하려면 그 파일을 내려받고 같은 창의 **백업 파일에서 복원**에서 선택합니다.

개인 Drive 백업에는 개인 온라인 동기화 대상만 들어갑니다. 팀 공유, 로컬 전용, 동기화 제외 노트는 건너뜁니다. 별도의 **전체 백업 저장**으로 현재 보관함의 노트를 JSON 파일로 내려받을 수 있습니다. 첨부 원본 포함 여부는 백업 창에서 선택합니다. 백업 파일은 암호화되지 않으며, Drive 권한이 만료되거나 앱을 재시작하면 다시 연결할 수 있습니다.

## 운영자가 서비스에 처음 연결할 것

이 설정은 배포를 맡은 담당자가 준비합니다. 일반 회원에게 필요한 것은 앱 주소, 가입 초대, 본인 Google 계정입니다.

| 항목 | 역할 |
| --- | --- |
| **GitHub** | 일반 LinkNote 소스와 업데이트를 받는 곳 |
| **Cloudflare Pages** | 회원이 브라우저에서 여는 웹 앱 |
| **Cloudflare Worker** | Google 로그인 처리, 회원·권한 관리, 노트 동기화 |
| **Google Cloud** | LinkNote의 Google 로그인과 Drive 접근을 등록하는 곳 |
| **회원 개인 Google Drive** | 회원 각자의 백업 사본을 저장하는 곳 |

### 1. 운영 계정과 웹 주소 정하기

선교회 담당자의 Cloudflare 계정에서 **Workers & Pages**에 들어가 웹용 Pages 프로젝트와 동기화용 Worker의 주소를 정합니다. 기존 GitHub 저장소를 연결할 경우 저장소 소유자가 **Cloudflare Workers & Pages GitHub 앱**에 해당 저장소 접근을 허용해야 합니다. 담당자 쪽에서 소유권과 업데이트를 관리하려면 담당자 또는 선교회 조직으로 옮긴 복제본을 연결할 수도 있습니다. 사이트의 운영 주소와 Worker 주소를 각각 기록합니다. [Cloudflare Pages의 GitHub 연결](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/)

### 2. Google 로그인과 Drive 권한 등록하기

1. 담당자 계정의 **Google Cloud**에서 운영 프로젝트를 만들고 **Google Drive API**를 사용 설정합니다. 콘솔에서 2단계 인증이 요구되면 콘솔에 접속하는 운영자 계정에서 완료합니다.
2. **Google Auth Platform**에서 앱 이름, 지원 연락처, 동의 화면을 구성합니다. 개인 Gmail 회원을 받을 때는 **External**을 선택합니다. 테스트 중에는 테스트 계정을 등록합니다. 정식 운영 시 Google의 게시·검증 요구사항을 확인하고 운영 상태로 전환한 뒤 일반 회원 계정으로 검증합니다. Google 앱의 운영 공개와 LinkNote의 회원 가입은 별개입니다. LinkNote에서는 초대 또는 기존 회원 등록을 계속 확인합니다.
3. **Clients → Create client → Web application**에서 클라이언트를 만듭니다. 승인된 리디렉션 URI에 실제 웹 앱 주소 뒤에 `/google-callback.html`을 붙인 값을 넣습니다. 예를 들어 웹 주소가 `https://linknote-example.pages.dev`라면 `https://linknote-example.pages.dev/google-callback.html`을 등록합니다. 최종 도메인이 바뀌면 Google과 Worker의 값을 함께 갱신합니다.
4. 앱이 요청하는 범위는 `openid`, `email`, `profile`, `drive.file`입니다. Drive의 파일 단위 권한을 씁니다. 나중에 Mac용 Tauri 앱을 배포할 때는 **Desktop app** 유형의 OAuth 클라이언트도 만들어 데스크톱 빌드와 Worker에 연결합니다.

[Google OAuth 설정](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid) · [Google 테스트 및 게시 상태](https://support.google.com/cloud/answer/15549945) · [Drive 파일 단위 권한](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

### 3. Cloudflare Worker와 저장소 준비하기

1. 담당자 Cloudflare 계정에 **D1** 데이터베이스와 **R2** 첨부파일 버킷을 준비합니다. 운영 기준 이름은 Worker `linknote-sync-server`, D1 `linknote-sync`, R2 `linknote-attachments`입니다. 테스트 환경은 각 이름에 `-staging`이 붙습니다.
2. D1에 `sync-server/migrations`의 `0001`부터 `0005`까지 순서대로 적용합니다. Worker는 D1 `DB`, R2 `ATTACHMENTS_BUCKET`, 실시간 공동 편집용 Durable Object `YJS_ROOM`을 사용합니다. 기존 운영 서버가 있다면 대상 계정과 환경부터 확인합니다.
3. Worker 설정에 아래 값을 넣습니다. OAuth 비밀값과 `AUTH_SECRET`은 Worker의 비밀값 기능으로 저장합니다.

| Worker 설정 | 값 |
| --- | --- |
| `ADMIN_EMAILS` | 처음 로그인해 회원 초대를 발급할 담당자 Google 이메일. 여러 주소는 쉼표로 구분 |
| `AUTH_SECRET` | 환경별로 따로 생성한 서버 인증 비밀값 |
| `GOOGLE_WEB_ID` | Google 웹 OAuth 클라이언트 ID |
| `GOOGLE_WEB_SECRET` | Google 웹 OAuth 클라이언트 비밀값 |
| `GOOGLE_WEB_REDIRECT` | Google에 등록한 것과 동일한 전체 콜백 URL |
| `GOOGLE_DESKTOP_ID`, `GOOGLE_DESKTOP_SECRET` | 데스크톱 배포 시 데스크톱 OAuth 클라이언트 값 |

4. 현재 저장소의 원격 배포 스크립트는 이메일 코드 로그인에 쓰는 비공개 `LOGIN_MAILER` Worker도 사전 검사합니다. 정식 릴리스 절차를 사용하려면 메일 Worker와 서비스 바인딩을 준비합니다. `sync-server`에서 운영의 경우 `PRODUCTION_D1_DATABASE_ID`와 `PRODUCTION_LOGIN_MAILER`를 설정한 뒤 `npm run preflight -- production`, 통과하면 `npm run deploy -- production`을 실행합니다. 테스트는 `STAGING_…` 변수와 `staging` 대상을 씁니다. 저장소의 기본 `wrangler.toml`은 로컬 개발용입니다.

[프로젝트 배포 절차](https://github.com/JuhwanLee0/Note_APP/blob/main/sync-server/DEPLOYMENT.md) · [프로젝트 인증 설정](https://github.com/JuhwanLee0/Note_APP/blob/main/sync-server/AUTH.md) · [Cloudflare Worker 비밀값](https://developers.cloudflare.com/workers/configuration/secrets/)

### 4. 웹 앱 빌드 후 가입을 확인하기

Pages에서 일반 앱 저장소의 `main`을 선택합니다. 루트는 저장소 최상위, 빌드 명령은 `npm run build`, 출력 폴더는 `dist`입니다. 빌드 변수 `VITE_SYNC_SERVER_URL`에 실제 Worker 주소를, `VITE_GOOGLE_WEB_ID`에 Worker와 동일한 웹 OAuth 클라이언트 ID를 넣고 배포합니다. Mac 앱을 빌드할 때는 `VITE_GOOGLE_DESKTOP_ID`도 설정합니다. Google 클라이언트 비밀값은 Worker에 보관합니다. [Cloudflare Pages 빌드 설정](https://developers.cloudflare.com/pages/configuration/build-configuration/)

운영자 계정으로 로그인한 뒤 **계정 → 선교회 회원 가입 초대 → 가입 링크 · 코드 발급**을 선택합니다. 가입 기록은 D1에 저장되므로 평소 회원을 추가할 때마다 Cloudflare에 명단을 올릴 필요가 없습니다. 발급된 앱 가입 초대는 7일간 최대 100명이 사용할 수 있으므로 대상에게만 전달합니다. 공동 노트가 필요한 회원에게는 그룹 또는 폴더 초대를 별도로 보냅니다. **선교회 회원 관리**에서 회원의 이용을 정지하거나 복구할 수 있습니다. 정지 전에 기기에 받은 자료와 이미 발행한 웹 링크는 별도로 관리합니다.

## 확인된 범위와 운영 인계

노트북의 로컬 테스트에서 본인 Google 계정 로그인 후 테스트 노트 한 건의 백업 파일이 실제 Drive에 생성된 것을 확인했습니다. 일반 앱 코드는 GitHub `main`에 있습니다. 선교회 담당자 Cloudflare 계정의 운영 배포와 일반 회원의 가입은 확인이 필요합니다.

회원에게 주소를 보내기 전에 운영자 외 Google 계정 한 개로 **가입 링크 → 로그인 → 개인 노트 동기화 → 내 Drive에서 파일 확인**을 확인합니다. 이어 두 회원 계정으로 공동 폴더의 열람·편집 권한을 확인합니다. 인계할 때는 GitHub 저장소, 웹 앱 주소, Worker 주소, Google Cloud 프로젝트, 최초 관리자 이메일과 운영 담당자를 전달합니다. 비밀값은 각 서비스 설정에 둡니다.
