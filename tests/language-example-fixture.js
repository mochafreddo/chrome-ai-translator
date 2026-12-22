const source = 'Prefer active voice. Before: "The report was written by Maya." After: "Maya wrote the report."';
const template = '능동태를 쓰세요. 이전: "The report was written by Maya."(마야가 보고서를 작성했다.) 이후: "Maya wrote the report."(마야가 보고서를 작성했다.)';

function activeVoiceFixture() {
  return { source, template, preservedExpressions: [
    { source: 'The report was written by Maya.', meaning: '마야가 보고서를 작성했다.' },
    { source: 'Maya wrote the report.', meaning: '마야가 보고서를 작성했다.' },
  ] };
}

module.exports = { activeVoiceFixture };
