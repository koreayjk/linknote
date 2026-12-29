import type { NoteTemplate } from './templateEngine';

export const DEFAULT_TEMPLATES: NoteTemplate[] = [
  // ── 업무 · 회의 (work) ─────────────────────────────────────
  {
    id: 'meeting-minutes',
    name: '회의록',
    description: '안건, 결정사항, 후속 실행 항목을 빠르게 기록',
    category: 'work',
    defaultFolder: '회의록',
    defaultTags: ['회의'],
    content: `# {{title}}

- **일시**: {{date}} ({{weekday}}) {{time}}
- **작성자**: {{author}}
- **참석자**: 

## 핵심 안건
1. 
2. 

## 결정사항
- 

## 실행 항목 (Action Items)
- [ ] 담당자: / 기한: 
- [ ] 담당자: / 기한: `,
  },
  {
    id: 'one-on-one',
    name: '1:1 미팅 노트',
    description: '팀원·동료와의 정기 1:1 대화, 피드백, 지원 사항',
    category: 'work',
    defaultFolder: '회의록',
    defaultTags: ['1on1', '미팅'],
    content: `# {{title}}

- **날짜**: {{date}} ({{weekday}})
- **참석자**: {{author}}, 

## 최근 잘된 점 / 성과
- 

## 현재 막히는 부분 / 고민
- 

## 피드백 & 논의 내용
- 

## 다음 미팅까지 할 일
- [ ] `,
  },
  {
    id: 'weekly-report',
    name: '주간 업무 보고',
    description: '이번 주 완료 업무, 진행 중 항목, 다음 주 계획 공유',
    category: 'work',
    defaultTags: ['주간보고'],
    content: `# {{title}}

- **기간**: {{date}} 기준
- **작성자**: {{author}}

## 이번 주 완료
- [x] 

## 진행 중 (진척률)
- [ ] 

## 다음 주 계획
- [ ] 

## 이슈 및 공유 사항
- `,
  },

  // ── 프로젝트 · 기획 (project) ──────────────────────────────
  {
    id: 'project-prd',
    name: '프로젝트 기획서 (PRD)',
    description: '배경, 목표, 핵심 요구사항, 일정 및 성공 지표 정리',
    category: 'project',
    defaultFolder: '프로젝트',
    defaultTags: ['기획', '프로젝트'],
    content: `# {{title}}

- **작성일**: {{date}}
- **담당자**: {{author}}

## 1. 문제 정의 & 배경
> 왜 지금 이 프로젝트가 필요한가?

## 2. 목표 및 성공 지표
- 목표: 
- 측정 지표: 

## 3. 핵심 범위 (In / Out)
- **포함**: 
- **제외**: 

## 4. 마일스톤
- [ ] 설계 확정: 
- [ ] 1차 구현: 
- [ ] 검증 및 배포: `,
  },
  {
    id: 'sprint-checklist',
    name: '스프린트 · 작업 체크리스트',
    description: '우선순위별 할 일, 블로커, 완료 기준 관리',
    category: 'project',
    defaultFolder: '프로젝트',
    defaultTags: ['스프린트'],
    content: `# {{title}}

- **시작일**: {{date}}
- **담당**: {{author}}

## 최우선 작업 (P0)
- [ ] 
- [ ] 

## 일반 작업 (P1)
- [ ] 

## 블로커 / 확인 필요
- 

## 완료 기준 (Definition of Done)
- [ ] 테스트 및 최종 확인 완료`,
  },
  {
    id: 'bug-report',
    name: '이슈 · 버그 리포트',
    description: '재현 경로, 기대 동작, 실제 결과, 원인 및 해결 기록',
    category: 'project',
    defaultTags: ['버그', '이슈'],
    content: `# {{title}}

- **발견일**: {{date}} {{time}}
- **보고자**: {{author}}

## 요약
> 한 줄로 현상을 설명하세요.

## 재현 순서
1. 
2. 
3. 

## 기대 동작 vs 실제 동작
- **기대**: 
- **실제**: 

## 원인 분석 & 해결 방법
- [ ] `,
  },

  // ── 학습 · 독서 (study) ────────────────────────────────────
  {
    id: 'study-note',
    name: '독서 · 학습 노트',
    description: '핵심 요약, 인상 깊은 문장, 실전 적용 포인트',
    category: 'study',
    defaultFolder: '자료',
    defaultTags: ['독서', '학습'],
    content: `# {{title}}

- **날짜**: {{date}}
- **작성자**: {{author}}
- **출처 / 저자**: 

## 핵심 요약
> 

## 인상 깊은 문장 & 인사이트
1. 
2. 

## 내 삶·업무에 적용할 점
- [ ] `,
  },
  {
    id: 'cornell-note',
    name: '코넬 노트 (강의 · 세미나)',
    description: '핵심 질문(Cue), 상세 필기, 3줄 요약 구조',
    category: 'study',
    defaultFolder: '자료',
    defaultTags: ['강의', '노트'],
    content: `# {{title}}

- **수강일**: {{date}} ({{weekday}})
- **강사 / 출처**: 

## 핵심 키워드 & 질문
- 
- 

## 상세 필기
- 

## 3줄 요약
1. 
2. 
3. `,
  },
  {
    id: 'concept-wiki',
    name: '개념 정리 위키',
    description: '정의, 원리, 장단점, 관련 개념 위키링크 연결',
    category: 'study',
    defaultFolder: '자료',
    defaultTags: ['위키', '개념'],
    content: `# {{title}}

- **정리일**: {{date}}

## 한 줄 정의
> 

## 핵심 원리 / 구조
- 

## 예시 및 활용
- 

## 연결된 개념
- [[]]`,
  },

  // ── 일상 · 회고 (daily) ────────────────────────────────────
  {
    id: 'daily-journal',
    name: '데일리 저널',
    description: '오늘의 핵심 3가지, 메모, 하루 마무리 회고',
    category: 'daily',
    defaultTags: ['일기', '데일리'],
    content: `# {{date}} ({{weekday}}) 기록

## 오늘 꼭 끝낼 3가지
- [ ] 
- [ ] 
- [ ] 

## 오늘의 메모 & 생각
- 

## 하루 마무리 (잘한 점 / 감사한 일)
- `,
  },
  {
    id: 'weekly-review',
    name: '주간 회고 & 할 일',
    description: '한 주의 성과, 아쉬운 점, 다음 주 우선순위 정리',
    category: 'daily',
    defaultTags: ['회고', '주간'],
    content: `# {{title}}

- **작성일**: {{date}} ({{weekday}}) {{time}}
- **작성자**: {{author}}

## 이번 주 핵심 성과
- 

## 배운 점 / 개선할 점
- 

## 다음 주 우선순위
- [ ] 
- [ ] 

## 관련 노트
- `,
  },
  {
    id: 'goal-habit-tracker',
    name: '목표 · 습관 트래커',
    description: '분기·월간 목표와 주간 습관 체크리스트',
    category: 'daily',
    defaultTags: ['목표', '습관'],
    content: `# {{year}}년 {{month}}월 목표 & 습관

- **작성일**: {{date}}

## 이번 달 핵심 목표 3가지
1. 
2. 
3. 

## 매일 지킬 습관 체크
- [ ] 월 · 화 · 수 · 목 · 금 · 토 · 일 — 습관 1: 
- [ ] 월 · 화 · 수 · 목 · 금 · 토 · 일 — 습관 2: 

## 월말 회고
- `,
  },
];
