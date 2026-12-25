# 숨김과 편집 가능 판정 설계

2026-12-25 [#201](https://github.com/mochafreddo/chrome-ai-translator/issues/201)의 설계를 확정했다. 검토 기준은 `0769a53c263e05603d1c046f04da0af3151b8ea5`이다. 구현은 #202부터 #205까지 나누며, 이 문서는 전체 설계와 각 티켓에서 바뀌는 동작을 함께 기록한다. [용어집](../../GLOSSARY.md)

## 배경

숨김 판정은 루트 선택, 탐색, 구조 검사, 복원에 네 벌 있었고 조건이 서로 달랐다. 편집 가능 판정도 세 벌이었다. 그래서 보이지 않는 문단이 요청에 들어가고 보이는 문단이 번역에서 빠졌다.

다음은 기준 커밋의 실제 Session, Viewport, codec을 Chrome 160 헤드리스의 합성 페이지에서 실행해 **측정한** 결과다. 네트워크 요청은 보내지 않았다.

| 페이지 상태 | 기준 커밋의 결과 |
| --- | --- |
| 조상이 `content-visibility: hidden` | 전송 배치에 들어감. 이후 복원은 `restore_hidden`으로 보류됨 |
| 문단 자체가 `content-visibility: hidden` | Unsupported |
| 문단이나 조상이 `visibility: collapse` 또는 `font-size: 0` | Unsupported |
| 문단 자체가 `clip-path: inset(0 round 8px)` | Unsupported |
| 문단 안의 `em`에 효과 없는 `content-visibility: hidden` | Unsupported |
| `visibility: hidden`인 조상 안에서 다시 보이는 문단 | 집계 없이 건너뜀 |
| `visibility: hidden`, `opacity: 0`, `inset(50%)`, 편집 영역의 글과 그 안의 `contenteditable="false"` 섬 | 의도대로 건너뜀 |
| `content-visibility: auto`, 조상의 모서리 장식 | 전송 배치에 들어감 |

`content-visibility: hidden`은 `inline`, `contents`, 표의 행에서 효과가 없었고 `inline-block`과 표의 셀에서는 효과가 있었다. 이것도 같은 Chrome에서 측정했다. #203에서 다른 박스까지 넓혀 [다시 측정했다](#content-visibility가-효과를-내는-박스).

## 합의한 설계

codec이 두 판정을 소유한다. 페이지용 스크립트 목록은 여러 곳에 손으로 적혀 있고 관련 module이 이미 codec을 불러오므로 새 스크립트 파일은 만들지 않는다.

- **하위 트리 숨김.** `display: none`, `opacity: 0`, `hidden`, `aria-hidden="true"`, 효과가 있는 `content-visibility: hidden`, 완전히 비는 `inset`은 요소와 그 안의 모든 글을 숨긴다.
- **직접 든 글의 숨김.** `visibility`와 `font-size`는 자식이 되돌릴 수 있으므로 글을 직접 담은 요소의 계산값으로 판단한다.
- **편집 가능.** 가장 가까운 `contenteditable` 선언을 따른다. 탐색은 편집 영역 안의 `contenteditable="false"` 섬도 제외한다. 섬 자체를 루트로 고른 경우에만 섬 안의 글을 대상으로 삼는다.
- `clip-path`는 모든 변이 0이나 `%`인 `inset`만 계산한다. `circle`, `polygon`, 0이 아닌 길이 단위는 구조 검사에서 계속 거절한다. 접근성 전용 글을 숨기는 `clip` 판정도 유지한다.
- 보이는 문단에 숨은 글이 섞이면 문단 전체를 거절한다. 숨겨진 동안의 복원 보류와 재시도, 적용한 번역의 보존도 유지한다.
- 발견할 때와 전송 직전에 같은 판정을 쓴다. 탐색당 방문 한도와 이어가기, 한 탐색 안의 스타일 읽기 공유를 유지한다.
- 제외 태그와 역할 목록, 화면 위치와 스크롤 영역 계산, 페이지 밖 배치 검사는 합치지 않는다. 단계마다 묻는 내용이 다르다.
- 진단 스키마, 거절 코드, Session Budget 규칙은 바꾸지 않는다. 되돌리기 쉬운 변경이므로 ADR은 추가하지 않는다. 새 용어도 없다.

판정 함수는 요소와 스타일을 읽는 함수를 받는다. 읽은 값을 누가 얼마나 오래 공유할지는 호출하는 쪽이 정한다. Viewport는 탐색마다 쓰던 공유 값을 그대로 넘긴다.

## 티켓별 동작

#202는 판정을 옮기기만 하고 독자가 보는 동작을 바꾸지 않았다. 단계마다 다른 조건은 codec의 표에 잠시 남겼다. #203과 #205가 그 차이를 모두 없애 표와 단계 구분을 지웠고, 이제 모든 단계가 하위 트리 숨김을 똑같이 판단한다.

`visibility`를 묻는 대상은 아직 다르다. 탐색은 `visibility: hidden`인 조상에서 멈추고, 루트 선택은 `visibility`가 `hidden`이나 `collapse`인 조상에서 멈춘다. #204에서 바꾼다.

루트 선택은 `font-size`를 묻지 않는다. 의도한 차이다. 컨테이너는 배치를 위해 `font-size: 0`을 쓰고 그 안의 문단은 크기를 되돌리므로, 글이 보이는지는 문단마다 판단한다.

| 티켓 | 바뀌는 동작 |
| --- | --- |
| #203 | 통째로 숨겨진 문단을 방식과 관계없이 요청과 집계에서 제외한다. `content-visibility: hidden`은 효과가 있을 때만 숨김으로 본다. 탐색은 글을 직접 담은 요소에만 직접 든 글의 숨김을 물으므로, `visibility: collapse`나 `font-size: 0`인 조상 안에서 다시 보이는 문단은 계속 번역한다. 대문자가 섞인 `aria-hidden` 값도 모든 단계가 숨김으로 본다. |
| #204 | `visibility: hidden`인 조상 안에서 다시 보이는 문단을 번역한다. 탐색이 숨은 하위 트리의 안쪽도 살피고, 루트 선택도 후보 자신의 `visibility`를 기준으로 삼는다. |
| #205 | `inset`이 일부라도 남기는 문단을 번역한다. 완전히 비는 `inset`이 조상에 있으면 루트 선택과 복원도 하위 트리를 숨긴 것으로 본다. |

### #205의 `inset` 판정

Chrome 160 헤드리스에서 계산된 문자열을 **측정해** 테스트 입력으로 썼다. `0`은 `0px`로, `border-box`는 생략되어 나온다. `rect()`와 `xywh()`도 `inset(...)`으로 계산된다.

| 계산값 | 문단 자체의 판정 |
| --- | --- |
| 모든 변이 `0px`이나 `%`이고 마주 보는 두 변의 합이 100% 미만 | 번역. 둥근 모서리(`round`)는 영역을 비우지 못하므로 판정에 쓰지 않는다. |
| 마주 보는 두 변의 합이 100% 이상 | 숨김 |
| 합은 100% 미만이지만 한 변이 100% 이상(예: `inset(-50% 0px 120%)`) | 거절. 남는 영역이 상자 밖에 있어 글이 보이지 않는다. |
| 0이 아닌 길이, `calc()`나 `min()`, `padding-box` 같은 다른 기준 상자, `inset`이 아닌 모양 | 거절 |

- 문단 안의 하위 요소에 `none`이 아닌 `clip-path`가 있으면 `inset(0)`이나 모서리 장식이어도 지금처럼 문단 전체를 거절한다. 둥근 모서리도 글자를 가릴 수 있고, 가려진 단어가 보이는 문장에 섞여 전송되면 안 되기 때문이다. 셀의 글 전체를 감싼 `DIV`도 하위 요소로 다룬다.
- `clip-path`가 있는 가로세로 1px 이하의 문단은 계속 거절한다. `inset(0)`도 상자 밖으로 넘친 글을 가리기 때문이다.
- 일부만 잘린 문단은 잘린 글까지 포함해 전체를 번역한다. 얼마나 보이는지는 재지 않는다.

### `content-visibility`가 효과를 내는 박스

#203에서 Chrome 160 헤드리스로 **측정했다**. 같은 요소에 `content-visibility`를 `visible`과 `hidden`으로 준 뒤 글이 실제로 그려진 픽셀을 비교했다. `table-caption`에서는 `checkVisibility()`가 보인다고 답했지만 글이 그려지지 않아 픽셀을 기준으로 삼았다.

| 계산된 `display` | 결과 |
| --- | --- |
| `block`, `inline-block`, `flow-root`, `list-item`, `flow-root list-item`, `inline flow-root list-item`, `flex`, `inline-flex`, `grid`, `inline-grid`, `table-cell`, `table-caption`, `block ruby`, `math`, `block math`, `-webkit-box`, `-webkit-inline-box` | 숨김 |
| `inline`, `inline list-item`, `contents`, `table`, `inline-table`, `table-row-group`, `table-header-group`, `table-footer-group`, `table-row`, `ruby`, `ruby-text` | 효과 없음 |
| `table-column`, `table-column-group` | 스타일과 관계없이 글이 그려지지 않음 |

`fieldset`, `button`과 바깥 `svg`는 계산된 `display`가 효과 없는 값이어도 숨겨졌다. `contents`만 예외다. `display`가 `contents`인 `fieldset`과 `button`은 글을 그대로 보였고, 바깥 `svg`는 계산값이 `none`이 되었다. `html`과 `body`에서는 효과가 있었다. `svg` 안쪽의 `g`, `text`, `foreignObject`에서는 효과가 없었지만, 탐색이 `svg`를 제외하므로 따로 다루지 않는다.

codec은 효과가 없다고 측정한 값만 목록으로 두고, 목록에 없는 값은 숨김으로 본다. 모르는 박스의 글을 요청에 넣지 않기 위해서다. 다른 Chrome 버전에서는 측정하지 않았다.

## 가정과 한계

- `circle(0)`이 문단 자체에 있을 때의 거절과, `visibility: collapse`나 `font-size: 0`인 조상 안에서 다시 보이는 문단이 번역된다는 점은 설계할 때 코드로만 확인했다. #202에서 테스트용 DOM으로 고정했다.
- 접힌 표 행(`visibility: collapse`인 `tr`)에서는 칸을 `visibility: visible`로 되돌려도 글이 그려지지 않는 것을 Chrome 160에서 확인했다. 계산값만으로는 다시 보이는 글과 구별되지 않아 그 칸 안의 문단은 #203 전과 같이 번역 대상으로 남는다.
- 실제 웹페이지에서 각 사례가 얼마나 나오는지는 측정하지 않았다.
- 큰 숨은 메뉴가 있는 페이지의 탐색 비용은 측정하지 않았다. #204에서 측정하고, 눈에 띄게 나빠지면 숨은 하위 트리의 안쪽을 살피는 결정을 다시 검토한다.
- 스타일시트만 바뀌면 다음 스크롤, 크기 변경이나 관찰되는 DOM 변경 때 발견한다.

## 테스트 접점

codec의 공개 판정, Viewport의 발견부터 Session의 전송 배치까지, 콘텐츠 스크립트의 루트 선택, 무과금 Inline 동의 브라우저 검사의 모의 요청을 사용한다. 테스트용 DOM은 `visibility`와 `font-size`를 자식에게 물려준다. 성능 검사는 기준 커밋과 스타일·좌표 읽기 횟수를 비교한다.

이 설계는 자체 산문이 모두 가려진 블록을 적격성 검사에서 제외하기로 한 [12월 2일 설계](codebase-review-remediation-2026-12-02.md)의 원칙을 모든 숨김 방식에 적용한다.
