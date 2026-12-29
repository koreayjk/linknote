# Carbon 검증 및 인계

| 단계 | 이슈 | 주요 수정 파일 | 확인한 동작 |
|---|---|---|---|
| 1 계정 및 권한 | H-01, H-09, M-08, M-09 | sync-server/src/{auth,index}.ts, migrations/0003_login_challenges.sql, src/features/{sync/folderSyncStore,templates/templateStore}.ts, AccountModal.tsx, App.tsx, NoteEditor.tsx | 인증 코드 발급과 재사용 거부, HTTP 오류와 네트워크 단절 구분, 계정별 템플릿 분리, 읽기 전용 저장 거부 및 로컬 사본 제외 |
| 2 파일 및 저장 | H-02~05, H-11~12, M-01~02 | src-tauri/src/{lib,vault/mod,db/mod}.rs, src/lib/{browserFsVault,vaultAdapter,ipc}.ts, src/stores/{noteStore,noteSaveQueue}.ts, App.tsx, NoteEditor.tsx | 휴지통 이동, UUID 유지, 브라우저 쓰기 검증, 실패 시 전환 중단, 제목과 본문 직렬 저장, 삭제 전 최신 편집 반영 |
| 3 동기화 | H-06~08, H-10, M-12~13 | src/features/sync/spaceManifest.ts, src/components/Modals/FolderSyncModal.tsx, src/stores/{noteStore,vaultSyncHelpers}.ts, src/lib/vaultAdapter.ts, src/types/index.ts, sync-server/src/yjsRoom.ts | 원격 ID와 해시 검사, 이전 ID 삭제 무시, 제외 전 공간으로 삭제 요청, 서버 저장 실패 시 전파 차단, 변경 ID 처리 및 동일 내용 발행 억제 |
| 4 구조와 성능 | M-10~11, L-02, L-08 | src-tauri/src/{db/mod.rs,db/schema.sql,vault/frontmatter.rs,vault/mod.rs}, src-tauri/Cargo.toml 및 Cargo.lock, src/stores/{noteSaveQueue,vaultSyncHelpers,noteStore}.ts | 초기 로드 데이터 재사용, 변경 링크 갱신, 저장 큐 및 Vault 동기화 도우미 분리, 표준 NFC |

## 검증 근거

- 프런트엔드 npm test 14개 파일 58건 통과. src/stores/carbon.test.ts, src/lib/vaultAdapter.test.ts, src/features/templates/templateStore.test.ts에 회귀 조건 추가 또는 갱신. 기존 템플릿 병합 테스트는 로그아웃 상태여서 계정 분리 후 인증된 계정 범위를 설정하도록 변경.
- sync-server 타입 검사와 npm test 37건 통과. test/login.test.ts, test/routing.test.ts, test/yjsRoom.test.ts 포함. Wrangler dry run 성공.
- npm run build 성공. Vite의 500 kB 초과 청크 경고가 남았다. cargo build 성공, cargo test 29건씩 3회 연속 통과. git diff --check 통과. 기존 Rust 포맷 검사 차이는 남아 있다.
- Rust src-tauri/src/tests.rs에서 백그라운드 OCR 완료 표시와 검색 인덱스 갱신 사이에 발생한 간헐적 실패를 확인. 두 조건을 기다리도록 테스트만 조정.
- 운영 로그인 준비 사항은 sync-server/AUTH.md에 기록. 실제 메일 전송, 다중 기기 동기화, 실사용 Vault와 운영 배포는 검증 범위에서 제외.

## 잔여 사항

- 이전 인증 세션은 재로그인이 필요하다. 기존 team-space는 권한 검토 전까지 접근을 차단했다. 운영 환경에서 D1 마이그레이션과 LOGIN_MAILER 및 AUTH_SECRET 설정이 필요하다.
- 클라우드 삭제는 전송 여부까지만 확인한다. 서버 저장 완료 응답과 물리 삭제 확인은 별도다.
- 브라우저 여러 파일 작업이 중간에 실패하면 대상 사본이나 일부 변경된 백링크가 남을 수 있다.
- 증분 처리에서도 로컬 노트 목록과 링크 대상 식별자 조회는 남아 있다. noteStore에는 동기화 조정 및 충돌 처리 일부가 남아 있다.

# Neon 검증 및 인계

| 단계 | 이슈 | 주요 수정 경로 | 확인한 동작 |
|---|---|---|---|
| 1 사용성 | L-04~07 | src/features/history/trashAndHistoryStore.ts, src/components/Modals/{SharePublishModal,TrashModal,QuickOpenModal}.tsx, useModalFocus.ts, Sidebar/SwipeableNoteItem.tsx | Vault별 최근 100개 및 최대 30일 보관, 공유 폼 초기화, 키보드 포커스, 검색 오류 재시도 |
| 2 복원 | M-03, M-06~07 | src/stores/noteStore.ts, src/app/ModalHost.tsx, src/features/backup/googleDriveBackup.ts, GoogleDriveBackupModal.tsx | 루트 복원, 첨부 원본 선택, 스키마 및 SHA-256 검증, 같은 폴더·제목·내용인 노트 건너뛰기, 다른 내용은 새 파일로 보존 |
| 3 첨부와 검색 | M-04~05, M-14~15 | src/lib/{attachmentStorage,vaultAdapter,ipc}.ts, src/features/sync/{attachmentQueue,attachmentSync,spaceManifest}.ts, src/stores/{noteStore,vaultSyncHelpers}.ts, src/components/Editor, FolderSyncModal.tsx, QuickOpenModal.tsx, src-tauri/src/{lib,db/mod,vault/mod,vault/attachments,vault/watcher}.rs | IndexedDB 바이너리 보관, 참조·권한·제외 여부에 따른 전송, 중복 방지, 검색 결과 500개 초과 및 동점 커서, 연속 감시 이벤트 최대 대기 1초 |
| 4 구조와 배포 | L-01, L-03, M-16 | src/App.tsx, src/app/, sync-server/{wrangler.toml,package.json,scripts/,DEPLOYMENT.md} | Sidebar, Workspace, WorkspaceHeader, EditorContainer, ModalHost와 훅 분리, Zustand 구독 범위 축소, 환경별 설정과 배포 전 검사 |

## 테스트와 한계

- src/components/Modals/modalSafety.test.tsx와 src/app/App.test.tsx에서 모달·단축키·포커스 및 이벤트 정리를 검사했다.
- src/features/backup/{googleDriveBackup,roundTrip}.test.ts, src/stores/neon.test.ts에서 백업 변조와 중복, 루트·하위 폴더 복원, 한글 첨부파일 바이트 일치를 확인했다. 브라우저 저장소 테스트에는 개발 의존성 fake-indexeddb를 사용했다.
- src/features/sync/{attachmentQueue,attachmentSync}.test.ts에서 권한·제외, 업로드·다운로드와 중복을 검사했다. 네트워크 요청은 테스트 응답으로 대체했다.
- 새 백업은 일반 JSON에 첨부 원본을 Base64로 포함할 수 있다. 구버전 v1에는 검증용 해시가 없다. 복원 중 디스크 오류가 발생하면 완료 건수를 안내하고 중단하며 이미 쓴 파일을 일괄 취소하지 않는다.
- 브라우저 첨부는 사이트와 브라우저 프로필에 종속된다. 저장소를 지우기 전에 첨부 원본 포함 백업이 필요하다. 과거에 메타데이터만 저장된 첨부는 원본이 필요하다.
- Google Drive 실계정, 실제 기기 간 동기화, 운영 Cloudflare 리소스 연결은 검증하지 않았다. 배포 전 [환경별 검사 절차](sync-server/DEPLOYMENT.md)를 사용한다.

## 최종 실행 결과

전체 회귀 테스트 145건이 통과했다. 프런트엔드는 73건, Rust는 32건, 서버는 37건, 배포 스크립트는 3건이다. npm run build, cargo build, 서버 타입 검사와 git diff --check가 통과했다. Vite는 메인 청크 크기 경고를 표시했다. Wrangler는 로컬과 테스트용 식별자를 사용한 스테이징·운영 구성에서 dry run을 통과했다. 원격 검사는 실행하지 않았다.
