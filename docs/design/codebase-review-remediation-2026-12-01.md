# 12월 1일 코드베이스 검토 후속 설계

전체 코드베이스 검토의 발견 사항 13건에 대해 Q1–Q10의 동작과 Q11의 구현·검증 범위에 합의했다. 설계 검토 시 로컬 `main`과 GitHub `main`이 모두 `1a5aec5f6a34423f2729d100ca510c205a993a27`을 가리켰다. Q1–Q10과 Q11은 작성자와 다른 Codex `reviewer` 모델 `gpt-6.2-astra`로 각각 교차 검토했다. [이전 개선 설계](codebase-review-remediation-2026-11-29.md) · [용어집](../../GLOSSARY.md)

## 합의한 동작

- **Q1. Source Syntax와 일반 문장.** `/opt/app`과 `/opt/app/logs`가 함께 나올 때 각각의 독립된 발생 범위를 원문 수집, 검증, 품질 검사에서 동일하게 사용한다. 자체 검증에 실패한 Semantic Block은 배치에 넣기 전에 처리해 정상 형제 블록을 전송할 수 있게 한다. `npm run build`처럼 문장 전체가 명확한 명령이거나 단독 URL이면 보호하고, `npm packages can be installed locally.` 같은 설명문과 설명형 링크 라벨은 번역 대상으로 다룬다. [DOM 경계](../architecture.md#dom-boundaries)
- **Q2. 중첩된 페이지 조작 요소.** 탐색과 직렬화에서 같은 제외 역할 판정을 사용한다. `role="navigation"`처럼 제외 대상인 하위 요소가 일반 문단 안에 들어 있으면 해당 Semantic Block을 통째로 전송에서 제외하고 형제 블록은 처리한다. 명시적으로 지원하는 인라인 버튼과 Inert Page Node는 기존 적격성 계약을 따른다. [Semantic Block의 범위](../adr/0002-translate-semantic-blocks-not-text-nodes.md#consequences)
- **Q3. Stop과 Original text의 발송 차단 시점.** 워커가 이미 확인한 현재 문서의 유효한 종료 메시지를 받으면 즉시 해당 Inline Translation Operation의 새 초기 요청과 보정 요청을 막는다. 네이티브 문서 확인을 마친 뒤 응답한다. 문서 교체와 새 Operation은 각자의 수명을 따르며, 이미 발송한 요청은 기존 규칙으로 정산한다. [문서 바인딩](../adr/0014-bind-translation-to-the-readers-document-and-provider.md) · [Session Budget 정산](../adr/0007-charge-the-session-budget-in-actual-record-cost.md#consequences)
- **Q4. 일시적으로 숨겨진 문단의 원문 복원.** Session은 원래 노드와 텍스트의 소유권이 유지되고 일시적 숨김 때문에 복원이 보류된 스냅숏을 보존한다. Inline Translation Section에서 보류 결과를 알리고 두 조작 화면에서 **Original text**를 다시 실행할 수 있게 한다. 재시도에서는 현재 소유권과 적격성을 다시 확인한 뒤 안전하게 복원할 수 있는 문단에만 적용한다. 숨김 때문에 보류하는 부분은 [12월 25일 설계](restore-hidden-blocks-2026-12-25.md)에서 바꿨다. [Operation 수명](../architecture.md#session-and-operation-lifetimes)
- **Q5. Button Visibility 저장과 권한 회수.** 명시적 Button Visibility 저장에서 워커는 저장 결과와 실제 적용 결과를 반환한다. 모든 사이트 표시를 끌 때 콘텐츠 스크립트 등록과 HTTP·HTTPS 광역 권한을 각각 확인한다. 이미 회수된 상태는 성공으로 처리한다. 등록이나 권한이 남거나 상태를 확인할 수 없으면 Options가 적용 실패 또는 미확인을 표시하고 재시도할 수 있게 한다. 더 최근에 접수한 광역 권한 부여를 보호한 경우에도 이전 회수 요청의 적용 성공을 표시하지 않는다. [권한 적용](../architecture.md#controls-and-authorization)
- **Q6. Session Budget 거절의 진단 증거.** Session Budget 때문에 미전송된 Semantic Block은 거절 코드와 숫자 증거만 보낸다. 정상 진행 중 전송과 Stop의 마지막 전송 모두에서 요약이 거절 수를 반영하는지 검증한다. 개별 진단 상세는 기존 보관 한도를 따른다. [진단과 개인정보](../architecture.md#diagnostics-and-privacy)
- **Q7. Text Translation의 주소, 분할, 모델 ID.** Q7a는 발신 URL과 네이티브 TAB 문맥의 URL을 모두 확인할 때 프래그먼트만 제외한다. 확장 프로그램 ID, 정확한 페이지 경로, 최상위 프레임, 탭 및 문서 ID를 검증한다. Q7b는 새 번역을 `U+2029` 단락 경계에서 우선 분할하고, 보관본의 원문·분량 경계와 완료된 접두부를 검증해 완료 결과와 남은 분량의 대응을 보존한다. Q7c는 OpenAI 모델 ID의 앞뒤 공백을 제거한 값을 기본값 저장, 실행, 재개 비교에 공통으로 사용한다. OpenRouter의 유효 모델은 기존 고정 모델을 따른다. [Text Translation](../architecture.md#text-translation) · [재개 계약](../adr/0015-preserve-completed-text-translation-on-interruption.md)
- **Q8. 단축키의 설정 읽기 실패.** 패널을 연 뒤 설정 읽기에 실패하면 워커가 현재 문서의 Inline Translation Section에 고정된 오류를 표시한다. 독자가 다시 실행해 정상적으로 준비되면 기존 오류 제거 경로를 사용한다. [호출과 권한](../architecture.md#controls-and-authorization)
- **Q9. 유료 모델 비교의 완료와 비교 적합성.** 모델 품질 비교 CLI의 종료 상태는 실행과 정산의 완료를 나타낸다. 최상위 결과와 완료 기록에 `comparisonEligible`을 전달한다. 비교가 시작되지 않은 경우의 완료 기록에는 `null`을, 비교를 완료했으나 후보 입력이 다른 경우에는 `false`를 기록한다. [유료 모델 비교](../../tests/README.md#billed-model-comparison)
- **Q10. Inline 탐색의 작업 한도.** 요소 방문을 한도에 포함하고 넓은 형제 목록을 기존 이어가기 경로에서 나눠 처리한다. 문서 순서, 대기 배치의 발송 기회, 기사 루트 분리 시 자동 제출 정지를 검증한다. 별도의 클리핑 하위 탐색이 한도를 우회하는지도 점검한다. [페이지 변경과 탐색](../architecture.md#cache-and-page-changes)

## Q11. 확정한 구현과 검증 범위

구현 요청을 받은 뒤 전용 worktree 하나에서 다음 세 묶음을 순서대로 진행한다.

| 작업 범위 | 공개 검증 접점 |
| --- | --- |
| Inline Translation과 사이드 패널 8건 | 실제 탐색기에서 워커의 모의 공급자 호출까지 연결해 경로 중첩, 명령형 산문, 중첩 메뉴의 요청 내용을 확인한다. Stop과 **Original text**는 콘텐츠와 워커 메시지 경계에서, 단축키 설정 오류는 `onCommand`에서 패널 상태까지 확인한다. 진단은 저장된 요약 합계로 검증한다. 무과금 Chrome에서 텍스트가 거의 없는 넓은 DOM의 첫 탐색이 실행권을 돌려주고 이어지는 탐색이 마지막 대상에 도달하는지 확인하며, 탐색별 스타일·좌표 조회 횟수를 검사한다. |
| Options와 Text Translation 4건 | Options 저장에서 워커까지 연결해 등록 해제 실패와 광역 권한이 일부 남는 경우를 검증한다. 격리 Chrome에서 프래그먼트가 있는 주소를 열고, 합성 응답으로 `U+2029` 분할, 보관된 분량의 재개, 모델 ID 정규화를 확인한다. |
| 유료 모델 비교 도구 1건 | 합성 실행을 CLI 결과까지 연결한다. 후보 입력이 일치할 때와 다를 때 각각 종료 상태, `comparisonEligible`, 저장된 정산 기록을 확인한다. |

회귀 검사가 수정 전 결함을 잡는지 먼저 확인한 뒤 관련 무과금 Chrome 검사와 `npm run verify:local`을 실행한다. Standards와 Spec 리뷰의 비교 기준은 `1a5aec5f6a34423f2729d100ca510c205a993a27`이다. 구현 직전에 GitHub `main`을 다시 확인하고 관련 경로가 달라졌으면 기준을 재확인한다. 실서비스·유료 검증과 GitHub 게시는 별도 요청 범위다. [검사 선택과 로컬 검증 기록](../../tests/README.md)
