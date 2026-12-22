const assert = require('node:assert/strict');
const { assessTranslationQuality } = require('../extension/inline-model-execution.js');

const CASES = 30000;
const EXPRESSIONS = [
  'please open the file', 'open the file', 'the file', 'file',
  'open file now please', 'open file now', 'now please',
  'go go go', 'go go', 'go',
];
const MEANINGS = ['파일', '파일을 열어 주세요', '가자', '가자 가자'];

function createRandom(seed) {
  let state = seed;
  const below = (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % limit;
  };
  return { below, pick: (items) => items[below(items.length)] };
}

function occurrences(text, value) {
  const spans = [];
  for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
    spans.push([start, start + value.length]);
  }
  return spans;
}

const wholeWords = (text, value) => occurrences(text, value).filter(([start, end]) =>
  !/[A-Za-z]/.test(text[start - 1] || '') && !/[A-Za-z]/.test(text[end] || ''));
const overlaps = (left, right) => left[0] < right[1] && right[0] < left[1];
const isFree = (span, taken) => !taken.some((other) => overlaps(other, span));

function isBeside(text, left, right) {
  const [first, second] = left[0] < right[0] ? [left, right] : [right, left];
  return /^[\s\p{P}\p{S}]*$/u.test(text.slice(first[1], second[0]));
}

// Tries every assignment instead of the matcher's longest-first, earliest-first order.
function hasValidAssignment(source, output, declarations) {
  const placeInSource = (index, taken) => index === declarations.length ||
    wholeWords(source, declarations[index].source).some((span) =>
      isFree(span, taken) && placeInSource(index + 1, [...taken, span]));

  const everyCopyIsDeclared = (copies) => declarations.every((declaration) =>
    wholeWords(output, declaration.source).every(([start, end]) =>
      copies.some((copy) => copy[0] <= start && end <= copy[1])));

  const placeInOutput = (index, taken, copies) => {
    if (index === declarations.length) return everyCopyIsDeclared(copies);
    const declaration = declarations[index];
    return wholeWords(output, declaration.source).some((copy) => isFree(copy, taken) &&
      occurrences(output, declaration.meaning).some((meaning) => isFree(meaning, [...taken, copy]) &&
        isBeside(output, copy, meaning) &&
        placeInOutput(index + 1, [...taken, copy, meaning], [...copies, copy])));
  };

  return placeInSource(0, []) && placeInOutput(0, [], []);
}

function createCase({ below, pick }) {
  const source = `${Array.from({ length: 1 + below(2) }, () => `“${pick(EXPRESSIONS)}”`).join(' then ')}.`;
  const declarations = [];
  let output = '';
  for (let remaining = 1 + below(3); remaining; remaining -= 1) {
    const expression = pick(EXPRESSIONS);
    const meaning = pick(MEANINGS);
    if (below(5)) declarations.push({ source: below(4) ? expression : pick(EXPRESSIONS), meaning });
    output += pick([`${expression}(${meaning})`, `${meaning}(${expression})`]) + pick([' ', ', ', ' 또는 ']);
    if (!below(6)) output += `${pick(EXPRESSIONS)} `;
  }
  return { source, output, declarations };
}

exports.name = 'preserved expressions property';
exports.tests = [{
  name: 'exempts English only when some assignment gives every copy its own source position and meaning',
  fn() {
    const random = createRandom(7);
    let exempted = 0;
    for (let index = 0; index < CASES; index += 1) {
      const { source, output, declarations } = createCase(random);
      const isComplete = (expressions) =>
        assessTranslationQuality(source, output, 'Korean', null, expressions).status === 'complete';
      if (isComplete([]) || !isComplete(declarations)) continue;
      exempted += 1;
      assert.ok(hasValidAssignment(source, output, declarations),
        `case ${index} exempts English without a valid assignment: ${JSON.stringify({ source, output, declarations })}`);
    }
    assert.ok(exempted > 1000, `only ${exempted} of ${CASES} cases reached an exemption`);
  },
}];
