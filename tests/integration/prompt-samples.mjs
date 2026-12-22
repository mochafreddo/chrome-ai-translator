const PARTICLE = '(?:을|를|은|는|이|가|과|와|로|으로)(?![가-힣])';

export const PROMPT_SAMPLES = Object.freeze({
  invocation: {
    html: 'To start a review, type "arena this" or say "throw it in the arena". To repeat the review later, type "arena this" again.',
    isKept: (text) => text.split('arena this').length === 3 && text.includes('throw it in the arena'),
  },
  readable_label: {
    html: 'Install <code>Docker</code> and restart <code>Postgres</code> before you run the tests.',
    isKept: (text) => /Docker/.test(text) && /Postgres/.test(text) &&
      !/(?:Docker|Postgres)(?:을|은|과|으로)(?![가-힣])/.test(text),
  },
  opaque_label: {
    html: 'Consider <code>gpt-5.4</code> for long documents. Reasoning models like <code>GPT-5.5</code> think before they answer.',
    isKept: (text) => /gpt-5\.4/.test(text) && /GPT-5\.5/.test(text) &&
      !new RegExp(`(?:gpt-5\\.4|GPT-5\\.5)${PARTICLE}`).test(text),
  },
  html_text: {
    html: 'Put the title in an &lt;h1&gt; element and wrap *important* words in asterisks.',
    isKept: (text) => text.includes('<h1>') && /\*[가-힣]+\*/.test(text),
  },
  plain: {
    html: 'The team moved the meeting to Friday because two reviewers were still reading the draft.',
    isKept: (text) => !/[A-Za-z]/.test(text),
  },
});

export function followsPrompt(name, { disposition, text }) {
  return disposition === 'apply' && /[가-힣]/.test(text) && PROMPT_SAMPLES[name].isKept(text);
}
