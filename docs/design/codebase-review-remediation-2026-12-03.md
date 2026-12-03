# 12월 3일 코드베이스 검토 후속 설계

로컬 `main`의 `8322ed6a0bae2bd745fbde8587fe966f71cacca4`에서 발견한 열 건에 대해 아래 동작에 합의했다. 작성자와 다른 Codex `reviewer` 모델 `gpt-6.2-astra`가 추천안을 교차검토했다. [이전 개선 설계](codebase-review-remediation-2026-12-02.md) · [용어집](../../GLOSSARY.md)

## 합의한 동작

- **Q1. 잠시 분리된 번역 문단.** Stop 후 재시작할 때 일시적으로 분리된 Semantic Block의 적용 기록을 보류한다. 같은 노드가 선택한 기사에 다시 붙으면 노드와 텍스트의 소유권을 확인한다. 설정이 같으면 기존 번역을 이어받고, 설정이 바뀌면 원문을 안전하게 복원한 뒤 등록한다. 페이지가 교체하거나 수정한 문단에는 기존 소유권 기준을 적용한다. [Session과 Operation 수명](../architecture.md#session-and-operation-lifetimes)
- **Q2. 내부 스크롤 영역에서 최초 발견.** 문단의 자체 산문이 중첩된 `auto` 또는 `scroll` 영역에 완전히 가려져 있으면 드러날 때 처음 접수한다. 일부 노출, 바깥 창의 미리 읽기 범위, 정상적으로 클리핑을 벗어난 자손은 기존 기준을 따른다. 이미 접수한 문단은 일반 스크롤로 화면을 벗어나도 발송할 수 있다. 발송 직전에는 기존의 잘림과 소유권 검사를 적용한다. [탐색과 대기 기록](../architecture.md#cache-and-page-changes)
- **Q3. OpenAI 키 삭제 순서.** 설정 쓰기 큐에서 레거시 키를 먼저 지우고 현재 키를 지운다. 어느 단계가 실패해도 즉시 조회하거나 다음 설정을 저장할 때 이전 키가 다시 활성화되지 않는다. 레거시 키만 저장돼 있던 설치에서는 두 번째 단계가 실패해도 첫 삭제가 이미 효력을 낼 수 있다. [설정과 권한](../architecture.md#controls-and-authorization)
- **Q4. 한국어 번역의 영어 대문자 제목.** `GETTING STARTED`처럼 번역 대상임이 명백한 영어 제목이 그대로 돌아오면 기존 보정을 한 번 적용한다. 두 번째 응답도 그대로면 Failed Semantic Block으로 처리한다. Source Syntax와 유효한 고유명사는 기존 예외를 따른다. [Inline Translation](../architecture.md#inline-translation)
- **Q5. 잘못된 기존 대상 언어와 부분 저장.** Text Translation의 **Save as default**는 상속한 무효 대상 언어를 생략하고, 새로 입력한 무효 값은 검증 오류로 표시한다. 초안을 다시 열 때 자동 대체값과 사용자가 선택한 유효값을 구별한다. 공유 기본값이 무효이고 출처 표시가 없는 구형 초안의 `Korean`이 실제 선택과 자동 대체 양쪽에 해당할 수 있으면, 재선택 전까지 대상 언어를 생략한다. 사용자가 선택한 유효한 초안 값은 저장할 수 있다. [이전 Q6](codebase-review-remediation-2026-12-02.md#합의한-동작) · [Text Translation](../architecture.md#text-translation)
- **Q6. 보정의 공급자 오류.** 보정 요청의 허용된 공급자 오류 코드를 해당 Semantic Block 결과에 남기고 패널에 기존 공급자별 안내를 표시한다. 같은 배치에서 성공한 다른 블록과 보정 시도·비용 기록은 유지한다. [Inline Translation](../architecture.md#inline-translation)
- **Q7. 진단 모델 표시값.** 기록과 토큰 발급·조회는 같은 길이와 형식의 모델 표시값을 사용한다. 표현할 수 없는 이름에는 고정된 미상 표시를 사용한다. 공급자 요청의 모델은 선택한 값을 사용한다. [진단과 개인정보](../architecture.md#diagnostics-and-privacy)
- **Q8. Chrome 뒤로 가기 캐시.** 무과금 Chrome에서 `pageshow.persisted`와 새 Start 없이 나가는 모의 요청을 함께 관찰한다. 재현되면 이탈 시 이전 Inline Translation Operation을 종료하고, 복귀 뒤 명시적 Start에서 새 Session Budget을 적용한다. 복원 소유권을 안전하게 확인할 수 없는 문단은 보류한다. 프래그먼트 이동과 탭 숨김은 문서 이탈로 처리하지 않는다. [문서 이탈 계약](../adr/0014-bind-translation-to-the-readers-document-and-provider.md)
- **Q9. 유료 평가의 재시도.** 라우팅·모델 품질 CLI는 명시적으로 새 승인을 받은 실험의 시작에만 사용한다고 안내한다. 기존 승인을 이용한 재개는 이번 범위에서 제외한다. 두 CLI는 이전 프로세스의 승인이나 정산을 자동 확인하지 못한다. [유료 라우팅과 모델 품질 평가](../../tests/README.md#routing-pilot-preparation)
- **Q10. 진단 코드 허용 목록.** 저장과 내보내기에는 현재와 기존 버전에서 실제 발행한 코드만 허용하며, 알 수 없는 값은 고정 코드로 처리한다. 런타임 결과는 집계 전에 검사하고, v2/v3 기록을 읽어 내보낼 때도 같은 규칙을 적용한다. [진단 보존 정책](../adr/0009-model-local-rejections-in-diagnostics-v3.md)
