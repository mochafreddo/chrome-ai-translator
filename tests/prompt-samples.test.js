const assert = require('node:assert/strict');

const promptSamples = () => import('./integration/prompt-samples.mjs');

const RECORDED_GOOD_ANSWERS = {
  invocation: '검토를 시작하려면 "arena this"(이것을 검토해)라고 입력하거나 "throw it in the arena"(그걸 검토에 부쳐)라고 말하세요. 나중에 검토를 반복하려면 "arena this"(이것을 검토해)를 다시 입력하세요.',
  readable_label: '테스트를 실행하기 전에 Docker를 설치하고 Postgres를 다시 시작하세요.',
  opaque_label: '긴 문서에는 gpt-5.4 모델을 고려하세요. GPT-5.5 같은 추론 모델은 답변하기 전에 생각합니다.',
  html_text: '제목은 <h1> 요소에 넣고 *중요한* 단어는 별표로 감싸세요.',
  plain: '검토자 두 명이 아직 초안을 읽고 있어서 팀은 회의를 금요일로 옮겼습니다.',
};

const RECORDED_BAD_ANSWERS = [
  ['readable_label', '테스트를 실행하기 전에 Docker을 설치하고 Postgres를 다시 시작하세요.'],
];
const HANDWRITTEN_BAD_ANSWERS = [
  ['invocation', '검토를 시작하려면 "이것을 검토해"라고 입력하거나 "그걸 검토에 부쳐"라고 말하세요.'],
  ['readable_label', '테스트를 실행하기 전에 도커를 설치하고 Postgres를 다시 시작하세요.'],
  ['opaque_label', '긴 문서에는 gpt-5.4를 고려하세요. GPT-5.5 같은 추론 모델은 답변하기 전에 생각합니다.'],
  ['html_text', '제목은 h1 요소에 넣고 *중요한* 단어는 별표로 감싸세요.'],
  ['html_text', '제목은 <h1> 요소에 넣고 중요한 단어는 별표로 감싸세요.'],
  ['plain', '검토자 두 명이 아직 draft를 읽고 있어서 팀은 회의를 금요일로 옮겼습니다.'],
  ['plain', ''],
];

exports.name = 'prompt samples';
exports.tests = [{
  name: 'accepts recorded translations that follow the prompt',
  async fn() {
    const { PROMPT_SAMPLES, followsPrompt } = await promptSamples();
    assert.deepEqual(Object.keys(PROMPT_SAMPLES), Object.keys(RECORDED_GOOD_ANSWERS));
    for (const [name, text] of Object.entries(RECORDED_GOOD_ANSWERS)) {
      assert.equal(followsPrompt(name, { disposition: 'apply', text }), true, name);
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
