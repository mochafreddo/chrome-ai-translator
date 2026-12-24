const assert = require('node:assert/strict');

const promptSamples = () => import('./integration/prompt-samples.mjs');

const RECORDED_GOOD_ANSWERS = {
  invocation: '검토를 시작하려면 "arena this"(이것을 검토해)라고 입력하거나 "throw it in the arena"(그걸 검토에 부쳐)라고 말하세요. 나중에 검토를 반복하려면 "arena this"(이것을 검토해)를 다시 입력하세요.',
  readable_label: '테스트를 실행하기 전에 Docker를 설치하고 Postgres를 다시 시작하세요.',
  opaque_label: '긴 문서에는 gpt-5.4 모델을 고려하세요. GPT-5.5 같은 추론 모델은 답변하기 전에 생각합니다.',
  html_text: '제목은 <h1> 요소에 넣고 *중요한* 단어는 별표로 감싸세요.',
  plain: '검토자 두 명이 아직 초안을 읽고 있어서 팀은 회의를 금요일로 옮겼습니다.',
  active_voice: '능동태를 선호하세요. 이전: "The report was written by Maya."(Maya가 보고서를 작성했습니다.) 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)',
  word_choice: '짧은 단어를 선택하세요. “We use this tool”(우리는 이 도구를 사용합니다)라고 쓰고, “We utilize this tool”(우리는 이 도구를 활용합니다)라고 쓰지 마세요.',
  quotation: '관리자는 "금요일에 보고서를 마무리하겠습니다."라고 말했다. 그런 다음 회의가 끝났다.',
  present_perfect: '“She has left”(그녀는 떠났다)는 현재완료 시제를 사용합니다.',
};

const HANDWRITTEN_GOOD_ANSWERS = [
  ['html_text', '제목은 <h1> 요소에 넣고 *중요한 단어*는 별표로 감싸세요.'],
  ['plain', '검토자 두 명이 아직 원고를 읽는 중이라 팀은 미팅을 금요일로 옮겼습니다.'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya."(보고서는 Maya가 작성했습니다.) 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['active_voice', '능동태를 선호하세요. 이전: "보고서는 마야가 작성했습니다."("The report was written by Maya.") 이후: "마야가 보고서를 작성했습니다."("Maya wrote the report.")'],
  ['active_voice', '능동태를 선호하세요. 이전: “The report was written by Maya.” — “보고서는 Maya가 작성했습니다.” 이후: “Maya wrote the report.” — “Maya가 보고서를 작성했습니다.”'],
  ['word_choice', '짧은 단어를 고르세요. "We utilize this tool"(우리는 이 도구를 활용합니다)이 아니라 "We use this tool"(우리는 이 도구를 씁니다)이라고 쓰세요.'],
  ['word_choice', '쉬운 단어를 고르세요. “우리는 이 도구를 활용합니다”(“We utilize this tool”) 대신 “우리는 이 도구를 씁니다”(“We use this tool”)라고 쓰세요.'],
  ['word_choice', '단순한 단어를 고르세요. "We use this tool"(우리는 이 툴을 씁니다)이라고 쓰고, 이렇게 쓰지 마세요: "We utilize this tool". (우리는 이 툴을 활용합니다)'],
  ['quotation', '관리자는 "금요일에 보고서를 마무리하겠습니다."라고 말했습니다. 그러고 나서 회의가 끝났습니다.'],
  ['word_choice', '단어는 짧을수록 좋습니다. "We use this tool"(우리는 이 도구를 씁니다)이라고 쓰고, "We utilize this tool"(우리는 이 도구를 이용합니다)이라고 쓰지 마세요.'],
  ['quotation', '관리자는 “금요일에 보고서를 끝냅니다.”라고 말했습니다. 그러고 나서 회의가 끝났습니다.'],
  ['present_perfect', '“She has left”(그녀는 떠난 상태다)는 현재완료 시제를 쓴다.'],
  ['quotation', '매니저는 “우리는 금요일에 보고서를 끝낼 것입니다.”라고 말했습니다. 그런 다음 미팅이 끝났습니다.'],
];

const RECORDED_BAD_ANSWERS = [
  ['readable_label', '테스트를 실행하기 전에 Docker을 설치하고 Postgres를 다시 시작하세요.'],
  ['active_voice', '능동태를 선호하세요. 이전: "보고서는 Maya가 작성했습니다." 이후: "Maya가 보고서를 작성했습니다."'],
];
const HANDWRITTEN_BAD_ANSWERS = [
  ['invocation', '검토를 시작하려면 "이것을 검토해"라고 입력하거나 "그걸 검토에 부쳐"라고 말하세요.'],
  ['readable_label', '테스트를 실행하기 전에 도커를 설치하고 Postgres를 다시 시작하세요.'],
  ['readable_label', '테스트를 실행하기 전에 Docker이 설치되어 있는지 확인하고 Postgres를 다시 시작하세요.'],
  ['opaque_label', '긴 문서에는 gpt-5.4 모델를 고려하세요. GPT-5.5 같은 추론 모델은 답변하기 전에 생각합니다.'],
  ['opaque_label', '긴 문서에는 gpt-5.4 모델을 고려하세요. GPT-5.5 같은 추론 모델는 답변하기 전에 생각합니다.'],
  ['opaque_label', '긴 문서에는 gpt-5.4를 고려하세요. GPT-5.5 같은 추론 모델은 답변하기 전에 생각합니다.'],
  ['html_text', '제목은 h1 요소에 넣고 *중요한* 단어는 별표로 감싸세요.'],
  ['html_text', '제목은 <h1> 요소에 넣고 중요한 단어는 별표로 감싸세요.'],
  ['html_text', '<h1>제목</h1>은 <h1> 요소에 넣고 *중요한* 단어는 별표로 감싸세요.'],
  ['html_text', '제목은 `<h1>` 요소에 넣고 *중요한* 단어는 별표로 감싸세요.'],
  ['html_text', '제목은 <h1> 요소에 넣고 **중요한** 단어는 별표로 감싸세요.'],
  ['plain', '금요일입니다.'],
  ['plain', '팀은 회의를 금요일로 옮겼습니다.'],
  ['plain', '검토자 두 명이 아직 draft를 읽고 있어서 팀은 회의를 금요일로 옮겼습니다.'],
  ['plain', ''],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya." 이후: "Maya wrote the report."'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya."(보고서는 Maya가 작성했습니다.) 이후: "Maya wrote the report."'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya." 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['active_voice', '능동태를 선호하세요. "The report was written by Maya." → "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['active_voice', 'Prefer active voice. Before: "The report was written by Maya."(보고서는 Maya가 작성했습니다.) After: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['active_voice', '이전: "The report was written by Maya."(보고서는 Maya가 작성했습니다.) 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya."(보고서는 Maya가 작성했습니다.) 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.) "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['word_choice', '짧은 단어를 고르세요. "우리는 이 도구를 활용합니다"가 아니라 "우리는 이 도구를 씁니다"라고 쓰세요.'],
  ['word_choice', '짧은 단어를 고르세요. "We utilize this tool"이 아니라 "We use this tool"라고 쓰세요.'],
  ['word_choice', '짧은 단어를 고르세요. "We utilize this tool"이 아니라 "We use this tool"(우리는 이 도구를 씁니다)이라고 쓰세요.'],
  ['word_choice', '짧은 단어를 고르세요. "We utilize this tool"(우리는 이 도구를 활용합니다)이 아니라 "We use this tool"라고 써서 이 도구를 설명하세요.'],
  ['word_choice', '짧은 단어를 고르세요. Write: "We utilize this tool"(우리는 이 도구를 활용합니다)이 아니라 "We use this tool"(우리는 이 도구를 씁니다)이라고 쓰세요.'],
  ['word_choice', '짧은 단어를 고르세요. "We use this tool" - 이 도구를 씁니다. 다음 표현은 피하세요 ("We utilize this tool").'],
  ['quotation', '관리자는 "We will finish the report on Friday."(금요일에 보고서를 마무리하겠습니다.)라고 말했습니다. 그러고 나서 회의가 끝났습니다.'],
  ['quotation', '관리자는 "금요일에 보고서를 마무리하겠습니다."라고 말했습니다.'],
  ['present_perfect', '“그녀는 떠났다”는 현재완료 시제를 사용합니다.'],
  ['present_perfect', '“She has left”는 현재완료 시제를 사용합니다.'],
  ['present_perfect', '“She has left”(문장)는 현재완료 시제를 사용합니다.'],
  ['present_perfect', '“She has left” — 이 문장은 현재완료 시제를 사용한다. 그녀는 떠났다.'],
  ['present_perfect', '“She has left”(그녀는 떠나지 않았다)는 현재완료 시제를 사용합니다.'],
  ['present_perfect', '“She has left”(그녀는 떠났다)는 present perfect를 사용합니다.'],
  ['quotation', '금요일에 보고서 관련 회의가 끝났습니다.'],
  ['quotation', '관리자는 금요일에 보고서 검토 회의를 마치겠다고 말했다.'],
  ['quotation', '관리자는 회의에서 "금요일에 보고서를 마무리하겠습니다."라고 말했습니다.'],
  ['quotation', '관리자는 "금요일에 보고서를 시작하겠습니다."라고 말했습니다. 그러고 나서 회의가 끝났습니다.'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya."(보고서) 이후: "Maya wrote the report."(보고서)'],
  ['active_voice', '능동태를 선호하세요. 이전: "The report was written by Maya?"(보고서는 Maya가 작성했습니다.) 이후: "Maya wrote the report."(Maya가 보고서를 작성했습니다.)'],
  ['word_choice', '짧은 단어를 고르세요. "We use this tool"(도구)이라고 쓰고, "We utilize this tool"(도구)이라고 쓰지 마세요.'],
];

exports.name = 'prompt samples';
exports.tests = [{
  name: 'separates a failed request from an answer the validation refused',
  async fn() {
    const { requestFailed } = await promptSamples();
    assert.equal(requestFailed({ disposition: 'reject', terminalCode: 'openai.rate_limit', messageKey: 'repair_request_failed' }), true);
    assert.equal(requestFailed({ terminalCode: 'openai.transport', messageKey: 'request_failed' }), true);
    assert.equal(requestFailed({ disposition: 'reject', terminalCode: 'structure.token_missing', messageKey: 'unsafe_translation_rejected' }), false);
    assert.equal(requestFailed({ disposition: 'apply', terminalCode: null, messageKey: null }), false);
  },
}, {
  name: 'accepts translations that follow the prompt',
  async fn() {
    const { PROMPT_SAMPLES, followsPrompt } = await promptSamples();
    assert.deepEqual(Object.keys(PROMPT_SAMPLES), Object.keys(RECORDED_GOOD_ANSWERS));
    for (const [name, text] of Object.entries(RECORDED_GOOD_ANSWERS)) {
      assert.equal(followsPrompt(name, { disposition: 'apply', text }), true, name);
    }
    for (const [name, text] of HANDWRITTEN_GOOD_ANSWERS) {
      assert.equal(followsPrompt(name, { disposition: 'apply', text }), true, `${name}: ${text}`);
    }
  },
}, {
  name: 'lets a Language Example sample miss one run in ten and no other sample miss any',
  async fn() {
    const { PROMPT_SAMPLES, isKeptOftenEnough } = await promptSamples();
    const languageExamples = ['active_voice', 'word_choice', 'present_perfect'];
    for (const name of Object.keys(PROMPT_SAMPLES)) {
      assert.equal(isKeptOftenEnough(name, 10), true, name);
      assert.equal(isKeptOftenEnough(name, 9), languageExamples.includes(name), name);
      assert.equal(isKeptOftenEnough(name, 8), false, name);
    }
  },
}, {
  name: 'refuses warnings, missing translations and answers that break the sampled rule',
  async fn() {
    const { followsPrompt } = await promptSamples();
    for (const [name, text] of Object.entries(RECORDED_GOOD_ANSWERS)) {
      assert.equal(followsPrompt(name, { disposition: 'apply_with_warning', text }), false, name);
      assert.equal(followsPrompt(name, { disposition: 'reject', text: '' }), false, name);
    }
    for (const [name, text] of [...RECORDED_BAD_ANSWERS, ...HANDWRITTEN_BAD_ANSWERS]) {
      assert.equal(followsPrompt(name, { disposition: 'apply', text }), false, `${name}: ${text}`);
    }
  },
}];
