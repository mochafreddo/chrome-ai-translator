# 11월 29일 코드베이스 검토 후속 설계

전체 코드베이스 검토의 발견 사항 18건에 대해 Q1–Q9의 동작과 Q10의 구현·검증 범위에 합의했다. 검토 기준은 `bb69028ad723a6766f5156d1ed2d0258c0a1f446`이다. 설계 라운드에서 로컬 `main`과 GitHub `main`이 이 커밋을 가리키는 것을 확인했다. I-01–I-18은 이번 검토의 발견 번호다. [11월 27일 설계 기록](codebase-review-remediation-2026-11-27.md)

## 합의한 동작

- **Q1. Start와 종료의 순서 (I-01).** 같은 상위 문서에서 단축키와 사이드 패널의 Start, 사이드 패널과 Floating Translate Button의 Stop 및 Original text에 조작 순서를 적용한다. 비동기 준비보다 먼저 조작을 접수하고, 앞선 Start가 나중에 접수된 종료를 되돌리지 못하도록 워커 발송과 콘텐츠 적용 경계에서 확인한다. Floating Translate Button은 즉시 로컬 동작을 멈추고, 활성 Operation ID가 없는 상태에서 실행 가능한 Original text도 워커에 알린다. 패널을 열거나 상태를 읽는 조작은 번역 조작의 순서에 영향을 주지 않는다. 오래된 문서의 조작은 현재 문서를 바꾸지 못한다. 이미 전송한 요청의 정산과 이전 Operation의 새 전송 차단은 기존 계약을 따른다. [문서 바인딩](../adr/0014-bind-translation-to-the-readers-document-and-provider.md) · [Session Budget 정산](../adr/0007-charge-the-session-budget-in-actual-record-cost.md#consequences)
- **Q2. 탐색과 재등록 (I-02, I-03, I-11).** 여러 구간에 걸친 전체 탐색을 한 차례 마치면, 그 탐색에서 발견한 최초 전송 대기 항목을 문서 순으로 정리하고 전송할 기회를 준다. 이후에 발견한 항목은 다음 탐색에 반영한다. 전송 직전의 적격성과 원래 DOM 소유권 판정은 그대로 적용한다. 최초 직렬화가 거절된 블록은 관련 DOM 변경을 관찰하거나 독자가 Scan visible text를 실행했을 때 재검토한다. 이 재검토로 같은 로컬 거절을 중복 기록하거나 공급자가 거절한 요청을 다시 보내지 않는다. 블록이 복구되면 이전 블록 실패 요약의 표시를 갱신한다. 독립적인 공급자·진단 오류와 워커 종료 미확인 안내는 각각의 상태를 따른다. [페이지 변경과 배치](../architecture.md#cache-and-page-changes)
- **Q3. 가시성, 주입 오류, 기사 교체 안내 (I-04, I-14, I-15).** 정상 크기 조상 아래의 완전 클리핑 사례는 합성 페이지와 무과금 Chrome에서 요청 경계를 확인한 뒤 수정 범위를 정한다. 화면에 보이는 `clip-path` 사례도 대조한다. 같은 문서에 대한 주입 거부 시 기존 콘텐츠 스크립트의 유효한 응답을 확인하고, 응답이 없으면 확인한 실패 사유를 패널에 표시한다. Chrome Web Store에서 어느 오류 분기가 실행되는지는 미확인 상태다. README의 자동 제출 중단 조건은 선택한 기사 루트가 문서에서 분리되는 경우로 정정한다. [DOM 경계](../architecture.md#dom-boundaries) · [선택 루트의 수명](../adr/0014-bind-translation-to-the-readers-document-and-provider.md)
- **Q4. 설정 제출과 초기 조회 (I-05, I-12).** Options와 Text Translation에서 OpenAI 모델과 추론 강도는 필드별로 독자가 직접 편집한 값을 제출한다. 서비스 전환 전의 편집은 보존한다. 조회나 초안 복원으로 채운 값은 새 편집으로 간주하지 않는다. 워커는 제출된 값만 최신 저장 설정에 병합한다. Options는 최초 설정 조회와 재시도 동안 설정 입력을 잠그고 Retry를 사용할 수 있게 한다. 페이지 준비 후 저장 응답을 기다리는 동안 사용자가 새로 편집한 값은 그 응답으로 지우지 않는다. [공급자 설정](../architecture.md#text-translation)
- **Q5. 모든 사이트 권한 적용 (I-06).** Options의 사용자 조작에서 Chrome 권한을 요청한다. 워커의 기존 큐가 Button Visibility에 필요한 권한과 콘텐츠 스크립트 등록 결과를 판단한다. 저장 전에 필요한 권한을 잃으면 이전 Button Visibility를 유지한다. 저장 뒤 등록에 실패했다면 저장된 값과 실제 적용 실패를 구분하고 다시 시도할 수 있게 안내한다. 성공 표시는 두 조건을 모두 확인한 경우에 표시한다. 다른 설정 저장과 키 삭제의 결과는 해당 요청에 맞게 표시한다. [Button Visibility와 권한](../architecture.md#controls-and-authorization)
- **Q6. 초과 길이 진단과 Unicode 구분자 (I-10, I-13).** 한도를 넘는 Semantic Block의 로컬 진단은 거부 코드와 숫자 증거를 보존하며, 전체 원문이나 잘린 원문을 지문 입력으로 싣지 않는다. Text Translation은 응답 검사에서 내부 U+2028과 U+2029의 누락과 치환을 구분해 거절한다. CRLF 검사, 양끝 공백 복원과 저장한 분량 경계를 보존한다. [진단과 개인정보](../architecture.md#diagnostics-and-privacy) · [Text Translation의 보관과 재개](../adr/0015-preserve-completed-text-translation-on-interruption.md)
- **Q7. 비교 적합성과 평가 표본 (I-07, I-08, I-17).** 라우팅 비교 CLI는 실행 완료와 비교 적합성을 별도로 확인하고 둘 다 충족할 때 성공으로 끝낸다. 유료 실행은 정산 상태와 증거를 보관한 뒤 종료 상태를 반환한다. 모델 호환성 평가는 `preservedExpressions` 원소의 스키마 필드와 타입을 검증한다. 제품의 번역 품질 판정은 기존 계약을 따른다. WMT 표본은 확정한 `doc_id` 집합을 한 곳에서 관리하고, 받은 HTML의 기존 해시 검사를 유지한다. 이 비교는 매니페스트의 문서 ID가 승인 목록과 일치하는지 확인한다. [라우팅 평가](../../tests/README.md#routing-pilot-preparation) · [WMT 표본 선정](openrouter-translation-routing.md#selected-sources-and-remaining-access-dependency) · [유료 모델 비교](../../tests/README.md#billed-model-comparison)
- **Q8. 미정산 요청의 식별 (I-09).** 공급자가 반환한 요청 ID는 비용 조회가 실패한 경우에도 기존 비공개 요청별 정산 기록에 남긴다. CDP 요청 ID는 브라우저 기록에 사용한다. 비용 미상 상태에서의 예산 동결과 기존 요청의 대조 절차를 유지한다. 블라인드 평가 사본에서 공급자 요청 ID를 제외한다. [비용 보관과 재개](../../tests/README.md#routing-pilot-preparation)
- **Q9. 브라우저 검사와 측정 (I-16, I-18).** 고정 이름을 쓰던 일회성 브라우저 검사는 실행별 세션 ID를 사용한다. 시작, 조작, 초기화 실패 정리와 정상 정리는 그 실행의 같은 ID를 사용한다. 성능 검사는 CDP의 크기 적용 성공과 측정 페이지의 실제 `1280×900` CSS 뷰포트를 모두 확인한 뒤 측정한다. [무과금 Chrome 검사](../../tests/README.md#unbilled-chrome-checks)

Q1–Q9는 작성자와 다른 Codex `reviewer` 모델 `gpt-6.2-astra`로 독립 검토했다. 용어는 기존 [용어집](../../GLOSSARY.md)을 따른다.

## Q10. 확정한 구현과 검증 범위

구현 착수 요청을 받은 뒤 전용 worktree 하나에서 세 묶음을 순서대로 진행한다. 제품 회귀 검사는 해당 기능의 변경과 함께 검토한다.

| 작업 묶음 | 공개 검증 접점 |
| --- | --- |
| Inline Translation | I-01을 먼저 처리한다. 실제 워커와 콘텐츠의 메시지 경계에서 지연된 단축키 뒤 패널과 Floating Translate Button의 Stop 및 Original text를 각각 확인한다. 앞선 Start는 추가 배치를 보내지 않고 이후 독자의 명시적 Start는 새 배치를 보내야 한다. 활성 Operation ID가 없는 경우는 실행 가능한 Original text로 확인한다. 여러 구간에 걸친 속성 변경, DOM 순서, 복구와 실패 안내, 초과 길이 진단, 주입 오류를 해당 경계에서 확인한다. |
| Options와 Text Translation | 두 설정 화면의 저장 순서를 바꿔 편집한 필드만 저장되는지 확인한다. 권한 상실과 콘텐츠 스크립트 등록 실패를 모의해 저장 상태와 적용 결과를 확인한다. Text Translation은 응답 검증과 기존 분량의 복원을 확인한다. |
| 평가 및 검사 도구 | 합성 공급자 응답과 모의 브라우저 드라이버를 사용한다. 양쪽 라우팅 CLI의 비교 부적격 종료 판정과 증거 보존, 모델 응답 스키마, WMT 문서 ID, 조회 실패 후의 정산 기록, 실행별 세션과 실제 뷰포트 확인을 검증한다. |

I-04는 같은 무과금 Chrome 실행에서 화면에 보이는 대조군의 합성 원문이 모의 전송에 포함될 때 판정한다. 완전히 가려진 합성 원문도 전송되는 경우에 수정하고, 수정 뒤에는 가려진 원문만 제외되는지 확인한다. 대조군이 통과하고 수정 전부터 가려진 원문이 제외되면 해당 사례에서 미재현으로 기록한다. Chrome을 실행하거나 대조군을 확인하지 못하면 미검증으로 남긴다.

회귀 검사가 수정 전 결함을 잡는지 확인한 뒤 관련 무과금 Chrome 검사와 `npm run verify:local`을 실행한다. Standards와 Spec 리뷰는 합의한 설계를 포함하고 `bb69028ad723a6766f5156d1ed2d0258c0a1f446`을 비교 기준으로 삼는다. 착수 전에 GitHub `main`을 다시 확인하고, 관련 경로가 바뀌면 영향 범위를 검토한 뒤 기준을 조정한다. 유료 공급자 호출과 GitHub 게시는 별도 요청 범위다. [검사 선택과 로컬 검증 기록](../../tests/README.md)

변경 묶음과 공개 검증 접점은 Codex `reviewer` 모델 `gpt-6.2-astra`의 별도 교차 검토를 거쳤다.
