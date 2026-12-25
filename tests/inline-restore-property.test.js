const assert = require('node:assert/strict');
const codec = require('../extension/inline-block.js');
const { tests: codecTests } = require('./inline-block.test.js');

const MAX_NODES = 100;

function setAttribute(node, name, value) {
  if (node.hasAttribute(name)) return null;
  node.setAttribute(name, value);
  return () => node.attributes.delete(name);
}

const HIDINGS = {
  hidden: (node) => setAttribute(node, 'hidden', ''),
  'aria-hidden': (node) => setAttribute(node, 'aria-hidden', 'true'),
  'display: none': (node) => {
    if (Object.getOwnPropertyDescriptor(node, 'computedStyle')?.get) return null;
    const { computedStyle } = node;
    node.computedStyle = { ...computedStyle, display: 'none' };
    return () => { node.computedStyle = computedStyle; };
  },
};

function nodesIn(block) {
  const nodes = [block];
  for (let index = 0; index < nodes.length && nodes.length <= MAX_NODES; index += 1) {
    nodes.push(...nodes[index].childNodes);
  }
  return nodes;
}

const captureGraph = (block) => nodesIn(block).flatMap((node) => [node, node.nodeValue, node.childNodes.length]);
const sameGraph = (left, right) => left.length === right.length &&
  left.every((item, index) => item === right[index]);

function probe(serializeBlock, block, counts, failures) {
  const nodes = nodesIn(block);
  if (nodes.length > MAX_NODES) return;
  const elements = nodes.filter((node) => node.nodeType === 1);
  for (const [hiding, hide] of Object.entries(HIDINGS)) {
    for (const node of elements) {
      const { ok, snapshot, template } = serializeBlock(block);
      if (!ok) return;
      const original = captureGraph(block);
      if (!codec.applyTranslatedTemplate(snapshot, template).ok) return;
      const show = hide(node);
      const result = codec.restoreBlock(snapshot);
      show?.();
      if (!show) continue;
      counts[hiding] += 1;
      if (!result.ok || !sameGraph(captureGraph(block), original)) {
        failures.add(`${hiding} on ${node === block ? 'the block' : node.tagName} in ${block.tagName}`);
        codec.restoreBlock(snapshot);
      }
    }
  }
}

module.exports = {
  name: 'inline restore property',
  tests: [{
    name: 'every block the codec tests admit is restored while any one of its elements is hidden',
    async fn() {
      const { serializeBlock } = codec;
      const counts = Object.fromEntries(Object.keys(HIDINGS).map((hiding) => [hiding, 0]));
      const failures = new Set();
      codec.serializeBlock = (block, ...args) => {
        if (block?.nodeType === 1) {
          try {
            probe(serializeBlock, block, counts, failures);
          } catch (error) {
            failures.add(`${block.tagName}: ${error.message}`);
          }
        }
        return serializeBlock(block, ...args);
      };
      try {
        for (const test of codecTests) {
          // The codec suite reports its own failures; it only supplies blocks here.
          try { await test.fn(); } catch {}
        }
      } finally {
        codec.serializeBlock = serializeBlock;
      }
      assert.deepEqual([...failures], []);
      for (const [hiding, count] of Object.entries(counts)) assert.ok(count > 0, `${hiding} was never tried`);
    },
  }],
};
