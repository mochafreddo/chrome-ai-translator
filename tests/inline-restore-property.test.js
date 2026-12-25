const assert = require('node:assert/strict');
const codec = require('../extension/inline-block.js');
const { captureDomTree } = require('./dom-tree.js');
const { tests: codecTests } = require('./inline-block.test.js');

function setAttribute(node, name, value) {
  const previous = node.getAttribute(name);
  node.setAttribute(name, value);
  return () => {
    if (previous == null) node.attributes.delete(name);
    else node.setAttribute(name, previous);
  };
}

const HIDINGS = {
  hidden: (node) => setAttribute(node, 'hidden', ''),
  'aria-hidden': (node) => setAttribute(node, 'aria-hidden', 'true'),
  'display: none': (node) => {
    const previous = Object.getOwnPropertyDescriptor(node, 'computedStyle');
    Object.defineProperty(node, 'computedStyle', {
      configurable: true, writable: true, enumerable: true, value: { ...node.computedStyle, display: 'none' },
    });
    return () => {
      delete node.computedStyle;
      if (previous) Object.defineProperty(node, 'computedStyle', previous);
    };
  },
};

function elementsIn(block) {
  const nodes = [block];
  for (const node of nodes) nodes.push(...node.childNodes);
  return nodes.filter((node) => node.nodeType === 1);
}

function probe(serializeBlock, block, counts, failures) {
  if (!serializeBlock(block).ok) return;
  for (const node of elementsIn(block)) {
    for (const [hiding, hide] of Object.entries(HIDINGS)) {
      const place = `${hiding} on ${node === block ? 'the block' : node.tagName} in ${block.tagName}`;
      const original = captureDomTree(block);
      const { snapshot, template } = serializeBlock(block);
      const applied = codec.applyTranslatedTemplate(snapshot, template);
      if (!applied.ok) {
        failures.add(`${place}: not applied, ${applied.errorCode}`);
        return;
      }
      const show = hide(node);
      try {
        counts[hiding] += 1;
        if (!codec.restoreBlock(snapshot).ok || !original.matches()) failures.add(place);
      } finally {
        show();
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
