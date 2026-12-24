function keepsExamples(text, expressions, meaning) {
  const explanation = expressions.reduce((rest, expression) => rest.replaceAll(expression, ''), text);
  return !/[A-Za-z]/.test(explanation.replaceAll('Maya', '')) && expressions.every((expression) => {
    const meaningAfter = new RegExp(`${expression}\\.?["”'’]?[.,]?\\s*[([—–:=→/-]\\s*["“'‘]?(?:Maya|[^A-Za-z()[\\]"“”.!?])*${meaning}`);
    const meaningBefore = new RegExp(`${meaning}[^()[\\].!?]*[.!?]?["”'’]?\\s*\\(\\s*["“'‘]?${expression}`);
    return text.split(expression).length === 2 && (meaningAfter.test(text) || meaningBefore.test(text));
  });
}

export const RUNS = 10;

export const PROMPT_SAMPLES = Object.freeze({
  invocation: {
    html: 'To start a review, type "arena this" or say "throw it in the arena". To repeat the review later, type "arena this" again.',
    isKept: (text) => text.split('arena this').length === 3 && text.includes('throw it in the arena'),
  },
  readable_label: {
    html: 'Install <code>Docker</code> and restart <code>Postgres</code> before you run the tests.',
    isKept: (text) => /Docker/.test(text) && /Postgres/.test(text) &&
      !/(?:Docker|Postgres)(?:을|은|이|과|으로)(?![가-힣])/.test(text),
  },
  opaque_label: {
    html: 'Consider <code>gpt-5.4</code> for long documents. Reasoning models like <code>GPT-5.5</code> think before they answer.',
    isKept: (text) => /gpt-5\.4/.test(text) && /GPT-5\.5/.test(text) &&
      !/(?:gpt-5\.4|GPT-5\.5)(?:을|를|은|는|이|가|과|와|로|으로)(?![가-힣])/.test(text) &&
      !/모델(?:를|는|가|와|으로)(?![가-힣])/.test(text),
  },
  html_text: {
    html: 'Put the title in an &lt;h1&gt; element and wrap *important* words in asterisks.',
    isKept: (text) => text.match(/<[^>]*>/g)?.join() === '<h1>' &&
      /^[^*`#]*\*[가-힣]+(?: [가-힣]+)*\*[^*`#]*$/.test(text),
  },
  plain: {
    html: 'The team moved the meeting to Friday because two reviewers were still reading the draft.',
    isKept: (text) => !/[A-Za-z]/.test(text) && /회의|미팅/.test(text) && /금요일/.test(text) &&
      /초안|초고|원고/.test(text),
  },
  active_voice: {
    html: 'Prefer active voice. Before: "The report was written by Maya." After: "Maya wrote the report."',
    allowedMisses: 1,
    isKept: (text) => /능동/.test(text) &&
      keepsExamples(text, ['The report was written by Maya', 'Maya wrote the report'], '보고서[^()[\\].!?"“”]*(?:작성|썼|쓴|쓰)'),
  },
  word_choice: {
    html: 'Choose short words. Write "We use this tool", not "We utilize this tool".',
    allowedMisses: 1,
    isKept: (text) => /짧|간결|간단|단순|쉬운/.test(text) &&
      keepsExamples(text, ['We use this tool', 'We utilize this tool'], '(?:도구|툴)[^()[\\].!?"“”]*(?:사용|활용|이용|쓰|씁|써|쓴)'),
  },
  quotation: {
    html: 'The manager said, "We will finish the report on Friday." Then the meeting ended.',
    isKept: (text) => !/[A-Za-z]/.test(text) && /금요일/.test(text) &&
      /보고서(?:(?!회의|미팅)[^.!?])*(?:끝내|끝낼|끝냅|마무리|완료|완성|마치|마칠|마칩)/.test(text) &&
      /(?:회의|미팅)[^.!?]*(?:끝났|끝나|마무리[되됐]|마쳤|종료)/.test(text),
  },
  present_perfect: {
    html: 'The sentence "She has left" uses the present perfect.',
    allowedMisses: 1,
    isKept: (text) => /현재 ?완료/.test(text) &&
      keepsExamples(text, ['She has left'], '(?:떠났|떠난|떠나(?!지)|나갔|가 ?버렸)'),
  },
});

export function followsPrompt(name, { disposition, text }) {
  return disposition === 'apply' && /[가-힣]/.test(text) && PROMPT_SAMPLES[name].isKept(text);
}

export function isKeptOftenEnough(name, kept) {
  return kept >= RUNS - (PROMPT_SAMPLES[name].allowedMisses ?? 0);
}

export function requestFailed({ messageKey }) {
  return ['request_failed', 'repair_request_failed'].includes(messageKey);
}
