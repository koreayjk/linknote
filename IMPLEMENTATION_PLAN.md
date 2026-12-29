# LinkNote Carbon 재개
기존 미커밋 변경을 보존하고 /fos 병렬 에이전트로 분담한다. 별도 체크아웃 없이 경로별로 격리한다.
1. 서버 담당 /dev-all — sync-server 인증, 권한 및 WAL. 기존 클라이언트 계약 유지.
2. 저장 담당 /dev-all — src/lib 브라우저 Vault, src-tauri 파일과 SQLite, UUID 및 IPC 유지.
3. 통합 담당 — src/App.tsx, src/components, src/features, src/stores 편집과 동기화. 권한과 저장 실패를 화면까지 전달.
4. /crash-out 검증 — 각 영역 테스트 후 통합 빌드. 배포 및 실제 데이터 삭제 없이 Neon으로 인계.

# Neon 후속 작업

Carbon의 저장 큐, 인증 흐름, 파일 충돌 처리 계약을 유지한다. UI 및 검색 담당은 모달과 검색·감시 코드를, 첨부 담당은 IndexedDB·IPC·전송 큐를, 백업 담당은 백업 스키마와 복원 계획을 맡는다. 통합 단계에서는 App 분리, 루트 경로 처리, Manifest 해시 연동, 배포 검사를 수행한다. 테스트 환경 외부로 데이터를 전송하거나 실제로 배포하지 않는다.
