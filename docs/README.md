# Documentation

This index separates current guidance, accepted decisions, and historical evidence. The implementation is the authority for current behavior; an ADR records why a decision was made, and an old plan or QA result records what was proposed or observed at its stated baseline.

## Current guidance

| Document | Purpose | Stance |
| --- | --- | --- |
| [User guide](../README.md) | Installation, settings, controls, results, and data handling | Reader-directed |
| [Architecture](architecture.md) | Translation flows, module responsibilities, lifetimes, limits, and diagnostics | Descriptive |
| [Glossary](../GLOSSARY.md) | Canonical domain terms and synonyms to avoid | Descriptive |
| [Test guide](../tests/README.md) | Choosing and running unit, browser, and billed checks | Reader-directed |
| [Repository instructions](../AGENTS.md) | Coding-agent rules and loader conventions | Agent instructions |

The [package scripts](../package.json), [manifest](../extension/manifest.json), and linked implementation modules own executable configuration and constants. The architecture reference restates only values needed to understand behavior and links their owners. Test counts and live-page observations in historical records are evidence for those runs, not current guarantees.

## Accepted decisions

ADRs retain their existing numbers and original rationale. Current applicability is recorded where a feature has been removed; accepted decisions remain authoritative within their current scope. Measurements and account conditions belong to the time of the recorded investigation.

| ADR | Decision |
| --- | --- |
| [0001](adr/0001-open-side-panel-from-action-click-handler.md) | Open the side panel from the extension's action-click handler |
| [0002](adr/0002-translate-semantic-blocks-not-text-nodes.md) | Translate whole Semantic Blocks |
| [0003](adr/0003-leave-the-semantic-block-session-cap-to-the-content-script.md) | Keep the Session Budget in the content-script runtime |
| [0004](adr/0004-give-the-keyboard-shortcut-to-inline-translation.md) | Assign the shortcut to Inline Translation |
| [0005](adr/0005-one-recovery-per-translation-chunk.md) | Historical article recovery decision; retired with Side Panel Translation |
| [0006](adr/0006-a-failed-translation-chunk-ends-the-whole-side-panel-translation.md) | Historical complete-result-only decision; retired with Side Panel Translation and not inherited by Text Translation |
| [0007](adr/0007-charge-the-session-budget-in-actual-record-cost.md) | Charge the Session Budget in actual record cost |
| [0008](adr/0008-name-the-placeholder-token.md) | Use Placeholder Token as the shared term |
| [0009](adr/0009-model-local-rejections-in-diagnostics-v3.md) | Model local rejections explicitly in diagnostics v3 |
| [0010](adr/0010-apply-an-answer-that-dropped-a-whole-emphasis-pair.md) | Allow eligible whole emphasis pairs to be absent from an answer |
| [0011](adr/0011-exclude-block-children-from-own-prose.md) | Exclude edge Block Children from a parent's own prose |
| [0012](adr/0012-translate-through-a-sole-generic-div-wrapper.md) | Translate own prose through a sole generic DIV wrapper |
| [0013](adr/0013-recognize-mise-recipe-layout-explicitly.md) | Recognize the mise recipe layout as an explicit site boundary |
| [0014](adr/0014-bind-translation-to-the-readers-document-and-provider.md) | Bind translation to the reader's document and provider choice |
| [0015](adr/0015-preserve-completed-text-translation-on-interruption.md) | Preserve completed Text Translation on interruption and resume matching work explicitly |
| [0016](adr/0016-follow-a-single-chain-of-prose-wrappers.md) | Follow a single chain of prose wrappers and report unsupported blocks separately |

## Agent procedures

These documents use the imperative register for agent instructions. Each is loaded when its task applies rather than copied into general product documentation.

- [Domain docs](agents/domain.md): before exploring code or proposing domain or architecture changes.
- [Documentation review](agents/documentation-review.md): when reviewing repository documentation changes or claims.
- [Issue tracker](agents/issue-tracker.md): before implementing a ticket or operating on GitHub issues.
- [Triage labels](agents/triage-labels.md): before assigning triage labels.

## Historical design and verification

These descriptive records retain their original paths so existing references continue to resolve. Their proposed helpers, UI, schemas, verification commands, and measurements describe the recorded work; the current architecture and test guide provide today's interface and procedure.

| Record | Baseline or context |
| --- | --- |
| [브라우저 검사와 복원 테스트 회고 설계](design/session-retro-browser-checks-2026-12-25.md) | 로컬 브라우저 검사를 한 명령으로 묶어 CI와 함께 쓰고, 숨김과 복원의 조합을 단위 테스트로 확인하는 결정 |
| [숨은 문단의 원문 복원 설계](design/restore-hidden-blocks-2026-12-25.md) | 숨은 Semantic Block도 바로 복원하는 결정과 바뀐 보류 규칙, 계속 보류하는 경우 |
| [숨김과 편집 가능 판정 설계](design/element-visibility-2026-12-25.md) | `0769a53`에서 측정한 단계별 숨김 판정 차이, codec이 소유하는 공통 판정과 #202–#205의 동작 범위 확정 |
| [세션 회고 후속 설계](design/session-retro-checks-2026-12-22.md) | 실제 모델 프롬프트 검사, 원문 보존 표현의 무작위 대조 테스트, 단위 테스트 병렬 실행과 완료 조건 합의 및 구현 |
| [Language Example 보존과 실제 모델 검사 설계](design/language-example-live-check-2026-12-24.md) | 지시문 수정 결과, 기각한 필드 순서, 용어집과 지시문의 범위, 남은 실패와 10회 중 9회 통과 기준 합의 |
| [Language Example 작업 회고 후속 설계](design/session-retro-prompt-comparison-2026-12-24.md) | 연결된 worktree의 키 파일 조회, 기준 커밋과의 지시문 비교 명령과 비용 상한 합의 |
| [프롬프트 감사 후속 설계](design/prompt-audit-remediation-2026-12-22.md) | `1fa991e`의 프롬프트·에이전트 지침 감사에 대한 Q1–Q13 설계와 검증 범위 확정 |
| [12월 3일 코드베이스 검토 후속 설계](design/codebase-review-remediation-2026-12-03.md) | `8322ed6`의 발견 사항 10건에 대한 동작 합의 |
| [12월 2일 코드베이스 검토 후속 설계](design/codebase-review-remediation-2026-12-02.md) | `b1595fd`의 발견 사항 9건에 대한 설계와 검증 범위 확정 |
| [12월 1일 코드베이스 검토 후속 설계](design/codebase-review-remediation-2026-12-01.md) | `1a5aec5`의 발견 사항 13건에 대한 설계와 검증 범위 확정 |
| [11월 29일 코드베이스 검토 후속 설계](design/codebase-review-remediation-2026-11-29.md) | `bb69028`의 발견 사항 18건에 대한 설계와 검증 범위 확정 |
| [코드베이스 전체 검토 후속 설계](design/codebase-review-remediation-2026-11-27.md) | `0ff80c6`의 발견 사항 14건에 대한 설계와 검증 범위 확정 |
| [Arena 호출 문구와 단계 참조 설계 인터뷰](design/arena-invocation-phrases-and-phase-references-2026-11-27.md) | Arena 문서의 Partial Translation 3건 재현, 호출 문구 원문·한국어 뜻 병기와 단계 참조 번역 설계 확정 |
| [Prydwen 아크메이지 가이드 Inline Translation 설계 인터뷰](design/prydwen-archmage-inline-translation-2026-11-23.md) | 사전 검사 거부와 영어 잔류 조사, 아이콘·이름 보존과 이름만 있는 문단 생략 설계 확정 |
| [언어 예문과 Partial Translation 설계 인터뷰](design/language-examples-partial-translation-2026-11-11.md) | unslop 문서의 영어 잔류 진단 조사와 Q1–Q4 설계 확정; 예문 원문·한국어 뜻 병기, 보수적 인정 범위, 동일 번역 응답 내 메타데이터 검증과 무료 로컬 검증 범위 합의; 명세 이슈 #118 게시, 구현 전 |
| [텍스트 번역 페이지 설계 인터뷰](design/text-translation-page-2026-11-10.md) | 독립 탭의 Text Translation 추가와 기존 기사 Side Panel Translation 제거에 관한 Q1–Q13 합의와 명세 이슈 #112 게시; 구현 전 |
| [mise 형제 컨테이너 설계 인터뷰](design/mise-sibling-containers-2026-11-01.md) | #110의 mise 홈페이지 한정 지원 설계·후속 구현과 무료 공개 페이지·fixture 관측 |
| [GitHub 릴리스 Partial Translation 설계 인터뷰](design/github-release-partial-translation-2026-10-30.md) | v1.3.2 릴리스의 계정 이름 오탐 재현과 Q1–Q5 설계 확정; 계정 링크 보호, 최대 1회 보정, 공개 테스트 접점과 무료 검증 범위 합의; 구현·새 워크트리 커밋 요청 |
| [lint 구성 설계 인터뷰](design/lint-configuration-2026-10-29.md) | ESLint flat config, recommended 규칙, 기존 위반 정리, 로컬 검증·CI 연결, 설치된 의존성 비교를 통한 검증 기록 재사용과 검증 범위 확정; 구현·현재 브랜치 커밋 승인 |
| [코드베이스 단순화 설계 인터뷰](design/codebase-simplification-2026-10-29.md) | DOM 복원 검사 공유, 패널 오류 상태 축소, UUID 검증식 재사용, 무효 호출 삭제의 범위·검증 확정과 구현 승인 |
| [검증 환경 개선](design/verification-environment-2026-10-29.md) | 로컬·공개 브라우저 검사 분리, CI fixture, 안전한 검증 기록, 키 입력 경로와 로컬 결과 재사용에 관한 회고 권장안 수락 |
| [본문 내 버튼 보존 설계 인터뷰](design/aiforui-inline-button-2026-10-29.md) | aiforui.dev의 버튼 포함 문단 조사, Q1–Q5 합의와 2026-10-29 구현 요청 범위 |
| [Performance improvement design interview](design/performance-improvements-2026-10-28.md) | Five improvements and confirmed scope, followed by separately authorized local implementation and measured operation counts on 2026-10-28 |
| [Evaluation execution deepening design](design/evaluation-execution-deepening-2026-10-26.md) | Routing and model-quality execution responsibilities, preserved contracts and unbilled verification scope confirmed; implementation authorized on 2026-10-26 |
| [Codebase simplification design](design/codebase-simplification-2026-10-26.md) | Five local simplifications, deferred documentation-anchor caching, scope and verification confirmed; implementation authorized on 2026-10-26 |
| [UI polish accessibility design](design/ui-accessibility-polish-findings.md) | Language boundaries and keyboard access decisions; implementation authorized on 2026-10-26 |
| [OpenRouter routing pilot results](qa/openrouter-routing-pilot-2026-10-25.md) | 36 live page translations, budget control, routing-blind quality review and interpretation limits, dated 2026-10-25 |
| [Model quality preparation](qa/model-quality-preparation-2026-10-25.md) | 144 intercepted mock page executions, source coverage checks and request-sized cost scenarios, dated 2026-10-25 |
| [Model quality pilot results](qa/model-quality-pilot-2026-10-26.md) | Six profiles, 144 attempted comparisons, reconciled costs, blinded review and shared application defects, dated 2026-10-26 |
| [OpenRouter translation routing evaluation](design/openrouter-translation-routing.md) | 36-run pilot and unbilled preparation confirmed on 2026-10-25; production routing and billed execution remain open |
| [Inline restore cache design](design/inline-restore-cache-design.md) | Original page-lifetime cache design; related QA dated 2026-06-15 |
| [Inline changed text retry design](design/inline-changed-text-retry-design.md) | Design dated 2026-06-25 |
| [GitHub test-audit Inline Translation design](design/github-test-audit-inline-translation-design.md) | Confirmed 2026-10-25 scope, table-cell rejection reproduction, abbreviation false-positive replay, and diagnostic evidence limits |
| [Agent environment retrospective design](design/agent-environment-retro-2026-10-20.md) | Four environment improvements and verification scope confirmed in the 2026-10-20 interview; implementation requires a separate request |
| [Validation and diagnostics design](superpowers/specs/2026-07-11-inline-translation-validation-diagnostics-design.md) | Schema-2 design dated 2026-07-11; schema 3 followed in ADR-0009 |
| [Validation and diagnostics plan](superpowers/plans/2026-07-11-inline-translation-validation-diagnostics.md) | Implementation plan for that schema-2 design |
| [Local extension QA](qa/qa-report-local-extension-2026-06-15.md) | Static UI rendering and follow-up QA dated 2026-06-15 |
| [Issue #70 Session verification](qa/issue-70-session-checks.md) | Interface checks based on commit `2730fb4`, with mutation evidence |
| [Content-script initialization investigation](qa/content-script-readiness-2026-10-20.md) | Reconstructed loader mismatch and readiness verification boundaries, dated 2026-10-20 |

## Maintenance boundaries

User actions belong in the root README, runnable verification procedures in the test guide, current implementation relationships in the architecture reference, terms in the glossary, and decision rationale in ADRs. Historical evidence retains its baseline and distinguishes measurements from estimates. This division avoids making a new behavior change require the same explanation in several files.
