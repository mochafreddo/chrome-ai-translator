const assert = require('node:assert/strict');
const codec = require('../extension/inline-block.js');
const inlineTemplate = require('../extension/inline-template.js');

const LINGUISTIC_SLASH_PROSE = Object.freeze([
  'and/or',
  'his/her',
  'input/output',
  'yes/no',
  'he/she',
  'read/write',
  'he/she/they',
  'and/or/both',
  'input/output/error',
  'mattpocock/skills',
  'version1/version2',
  'input/output-v2/error',
  'alpha/beta2/gamma',
]);

function createTestDocument() {
  class TestNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument || this;
      this.parentNode = null;
      this.childNodes = [];
    }

    get parentElement() {
      return this.parentNode?.nodeType === 1 ? this.parentNode : null;
    }

    get nextSibling() {
      const siblings = this.parentNode?.childNodes || [];
      return siblings[siblings.indexOf(this) + 1] || null;
    }

    get isConnected() {
      let current = this;
      while (current?.parentNode) current = current.parentNode;
      return current?.nodeType === 9;
    }

    compareDocumentPosition(other) {
      const path = node => {
        const ancestors = [];
        for (; node; node = node.parentNode) ancestors.unshift(node);
        return ancestors;
      };
      const left = path(this);
      const right = path(other);
      if (left[0] !== right[0]) return 1;
      let index = 0;
      while (index < left.length && left[index] === right[index]) index += 1;
      if (index === left.length) return index === right.length ? 0 : 20;
      if (index === right.length) return 10;
      const siblings = left[index - 1].childNodes;
      return siblings.indexOf(left[index]) < siblings.indexOf(right[index]) ? 4 : 2;
    }

    get textContent() {
      if (this.nodeType === 3) return this.nodeValue;
      return this.childNodes.map((child) => child.textContent).join('');
    }

    set textContent(value) {
      this.replaceChildren(this.ownerDocument.createTextNode(value));
    }

    appendChild(node) {
      if (node.parentNode) node.parentNode.removeChild(node);
      this.childNodes.push(node);
      node.parentNode = this;
      return node;
    }

    insertBefore(node, reference) {
      if (reference == null) return this.appendChild(node);
      if (node.parentNode) node.parentNode.removeChild(node);
      const index = this.childNodes.indexOf(reference);
      if (index < 0) throw new Error('reference is not a child');
      this.childNodes.splice(index, 0, node);
      node.parentNode = this;
      return node;
    }

    removeChild(node) {
      const index = this.childNodes.indexOf(node);
      if (index < 0) throw new Error('node is not a child');
      this.childNodes.splice(index, 1);
      node.parentNode = null;
      return node;
    }

    replaceChildren(...nodes) {
      if (this.throwOnNextReplace) {
        this.throwOnNextReplace = false;
        throw new Error('synthetic replace failure');
      }
      for (const child of [...this.childNodes]) this.removeChild(child);
      for (const node of nodes) this.appendChild(node);
    }
  }

  class TestText extends TestNode {
    constructor(value, ownerDocument) {
      super(3, ownerDocument);
      this.nodeValue = String(value);
    }
  }

  class TestComment extends TestNode {
    constructor(value, ownerDocument) {
      super(8, ownerDocument);
      this.nodeValue = String(value);
    }
  }

  class TestElement extends TestNode {
    constructor(tagName, ownerDocument) {
      super(1, ownerDocument);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.hidden = false;
    }

    getAttribute(name) {
      return this.attributes.get(String(name).toLowerCase()) ?? null;
    }

    hasAttribute(name) {
      return this.attributes.has(String(name).toLowerCase());
    }

    getAttributeNames() {
      return Array.from(this.attributes.keys());
    }

    setAttribute(name, value) {
      this.attributes.set(String(name).toLowerCase(), String(value));
    }

    closest() {
      return null;
    }

    // CSSOM gives an element with no layout box, such as a detached one, an all-zero rect.
    getBoundingClientRect() {
      if (!this.isConnected) {
        return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
      }
      return this.rect || {
        top: 20,
        bottom: 44,
        left: 10,
        right: 300,
        width: 290,
        height: 24,
      };
    }
  }

  function inheritedStyle(node, name, initial) {
    for (let current = node; current; current = current.parentElement) {
      if (current.computedStyle?.[name]) return current.computedStyle[name];
    }
    return initial;
  }

  class TestDocument extends TestNode {
    constructor() {
      super(9, null);
      this.ownerDocument = this;
      this.defaultView = {
        getComputedStyle(node) {
          return {
            ...(node.computedStyle || {
              display: 'inline',
              opacity: '1',
              contentVisibility: 'visible',
            }),
            visibility: inheritedStyle(node, 'visibility', 'visible'),
            fontSize: inheritedStyle(node, 'fontSize', '16px'),
          };
        },
      };
      this.body = this.createElement('body');
      this.appendChild(this.body);
    }

    createElement(tagName) {
      return new TestElement(tagName, this);
    }

    createTextNode(value) {
      return new TestText(value, this);
    }

    createComment(value) {
      return new TestComment(value, this);
    }
  }

  const document = new TestDocument();
  const element = (tagName, ...children) => {
    const node = document.createElement(tagName);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const text = (value) => document.createTextNode(value);
  return { document, element, text };
}

function unsupportedBlock(reason, tag) {
  return {
    ok: false,
    errorCode: 'unsupported_block',
    localRejection: tag ? { reason, tag } : { reason },
  };
}

function assertReaderFacingUnsupported(result) {
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'unsupported_block');
}

function createReasoningFixture() {
  const { document, element, text } = createTestDocument();
  const strong = element('strong', text('Reasoning models'));
  const link = element('a', text('GPT-5.5'));
  link.setAttribute('href', '/api/docs/models/gpt-5.5');
  const block = element(
    'p',
    strong,
    text(' like '),
    link,
    text(' use internal reasoning tokens.')
  );
  document.body.appendChild(block);
  return { document, block, strong, link, serialized: codec.serializeBlock(block) };
}

function createPrydwenSkillFixture() {
  const { document, element, text } = createTestDocument();
  document.location = new URL('https://www.prydwen.gg/sword-x-staff/guides/build-guide-archmage');
  function skill(name) {
    const image = element('img');
    image.setAttribute('alt', name);
    const icon = element('span', image);
    const label = element('span', text(name));
    const group = element('span', icon, label);
    for (const node of [group, icon, label]) node.setAttribute('class', 'fixture');
    group.computedStyle = { display: 'inline-flex' };
    return { node: element('span', group), group, image, label };
  }
  const first = skill('First Skill');
  const second = skill('Second Skill');
  const block = element('p', text('Cast '), first.node, text(' before '), second.node, text('.'));
  document.body.appendChild(block);
  return { document, block, first, second, text };
}

function createHeadingControlFixture(trailing = false) {
  const { document, element, text } = createTestDocument();
  const icon = element('svg', element('path'));
  icon.setAttribute('aria-hidden', 'true');
  const link = element('a', text('\u200b'), element('div', icon));
  link.setAttribute('href', '#heading');
  link.setAttribute('aria-label', 'Navigate to header');
  link.computedStyle = { opacity: '0' };
  const control = element('div', link);
  control.rect = { top: 20, bottom: 44, left: 10, right: 10, width: 0, height: 24 };
  const prose = text('Visible heading');
  const block = element('h2', ...(trailing ? [prose, control] : [control, prose]));
  block.setAttribute('id', 'heading');
  document.body.appendChild(block);
  return { document, element, text, block, control, link, icon };
}

function createHeadingButtonFixture(trailing = true) {
  const { document, element, text } = createTestDocument();
  const icon = element('svg', element('path'));
  const button = element('button', icon);
  button.setAttribute('type', 'button');
  button.setAttribute('data-anchor-id', 'heading');
  button.setAttribute('aria-label', 'Copy link to visible heading');
  button.computedStyle = { opacity: '0' };
  const prose = text('Visible heading');
  const block = element('h3', ...(trailing ? [prose, button] : [button, prose]));
  block.setAttribute('id', 'heading');
  document.body.appendChild(block);
  return { element, text, block, button, icon };
}

function createMiseRecipeFixture() {
  const { document, element, text } = createTestDocument();
  document.location = new URL('https://mise.jdx.dev/');
  const labelText = text('Step 1');
  const label = element('span', labelText);
  const heading = element('h3', text('Install mise'));
  const paragraph = element('p', text('On macOS or Linux, install mise.'));
  const prose = element('div', label, heading, paragraph);
  prose.setAttribute('class', 'recipe-text');
  const command = element('div', element('span', text('$ ')), text('mise use node@24'));
  const output = element('div', text('v24.x.x'));
  const code = element('div', command, output);
  code.setAttribute('class', 'recipe-code terminal-lines');
  const whitespace = text('\n ');
  const block = element('li', whitespace, prose, text('\n '), code, text('\n'));
  block.setAttribute('class', 'recipe-row');
  document.body.appendChild(block);
  return { document, element, text, block, prose, label, labelText, heading, paragraph, code, command, output };
}

exports.name = 'inline block codec';
exports.tests = [
  {
    name: 'moves Prydwen skill names with their original icon and restores the exact paragraph',
    fn() {
      const { block, first, second } = createPrydwenSkillFixture();
      const children = [...block.childNodes];
      const source = codec.serializeBlock(block);
      assert.equal(source.ok, true);
      assert.deepEqual(source.atoms.map((atom) => atom.label), ['First Skill', 'Second Skill']);
      assert.doesNotMatch(source.template, /First Skill|Second Skill/);
      const [firstToken, secondToken] = source.atoms.map((atom) => atom.token);
      assert.equal(codec.applyTranslatedTemplate(source.snapshot, `${secondToken} 전에 ${firstToken}을 사용합니다.`).ok, true);
      assert.equal(block.textContent, 'Second Skill 전에 First Skill을 사용합니다.');
      assert.equal(block.childNodes[0], second.node);
      assert.equal(block.childNodes[2], first.node);
      for (const { node, image, label } of [first, second]) {
        assert.equal(node.childNodes[0].childNodes[0].childNodes[0], image);
        assert.equal(image.getAttribute('alt'), label.textContent);
      }
      assert.equal(codec.restoreBlock(source.snapshot).ok, true);
      assert.deepEqual(block.childNodes, children);
      assert.equal(block.textContent, 'Cast First Skill before Second Skill.');
    },
  },
  {
    name: 'rejects Prydwen skill groups outside their boundary and rechecks safety before apply and restore',
    fn() {
      const offSite = createPrydwenSkillFixture();
      offSite.document.location = new URL('https://example.com/sword-x-staff/guides/build-guide-archmage');
      assert.deepEqual(codec.serializeBlock(offSite.block), unsupportedBlock('unsupported_descendant', 'IMG'));
      const otherLayout = createPrydwenSkillFixture();
      otherLayout.first.group.computedStyle.display = 'inline';
      assert.deepEqual(codec.serializeBlock(otherLayout.block), unsupportedBlock('unsupported_descendant', 'IMG'));
      const { block, first, second } = createPrydwenSkillFixture();
      const source = codec.serializeBlock(block);
      assert.equal(source.ok, true);
      const [firstToken, secondToken] = source.atoms.map((atom) => atom.token);
      const translated = `${secondToken} 전에 ${firstToken}을 사용합니다.`;
      first.image.setAttribute('alt', 'Different Skill');
      assert.deepEqual(codec.applyTranslatedTemplate(source.snapshot, translated), { ok: false, errorCode: 'block_changed' });
      first.image.setAttribute('alt', 'First Skill');
      assert.equal(codec.applyTranslatedTemplate(source.snapshot, translated).ok, true);
      second.image.onclick = () => {};
      assert.deepEqual(codec.restoreBlock(source.snapshot), { ok: false, errorCode: 'block_changed' });
      delete second.image.onclick;
      second.image.setAttribute('src', '/current-icon.png');
      assert.equal(codec.restoreBlock(source.snapshot).ok, true);
      assert.equal(second.image.getAttribute('src'), '/current-icon.png');
    },
  },
  {
    name: 'rejects a Prydwen skill icon with a DOM-appended child',
    fn() {
      const { block, first, text } = createPrydwenSkillFixture();
      first.image.appendChild(text('Unexpected image child'));
      assert.equal(codec.serializeBlock(block).ok, false);
    },
  },
  {
    name: 'mise recipe admission uses the actual HTTPS homepage location rather than base URI',
    fn() {
      for (const url of ['https://mise.jdx.dev/', 'https://mise.jdx.dev/?theme=dark#recipes']) {
        const { document, block } = createMiseRecipeFixture();
        document.location = new URL(url);
        document.baseURI = 'https://other.example/guide';
        assert.equal(codec.serializeBlock(block).ok, true, url);
      }
      for (const url of ['https://other.example/', 'https://mise.jdx.dev.evil.example/',
        'https://docs.mise.jdx.dev/', 'https://mise.jdx.dev/guide/', 'https://mise.jdx.dev/index.html',
        'http://mise.jdx.dev/', 'https://mise.jdx.dev:8443/', null]) {
        const { document, block } = createMiseRecipeFixture();
        document.location = url ? new URL(url) : null;
        document.baseURI = 'https://mise.jdx.dev/';
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('unsupported_descendant', 'DIV'), url);
      }
    },
  },
  {
    name: 'mise recipe admission retains the exact sibling and prose wrapper boundary',
    fn() {
      for (const variant of ['wrong-root', 'row-class', 'prose-class', 'code-class', 'terminal-class',
        'reverse', 'extra-element', 'extra-text', 'comment', 'nested-div', 'nested-span-div',
        'role', 'aria-label', 'tabindex', 'hidden', 'lang', 'dir', 'contenteditable', 'onclick', 'title']) {
        const { document, block, prose, code, element, text } = createMiseRecipeFixture();
        let candidate = block;
        if (variant === 'wrong-root') {
          candidate = element('p', prose, code);
          candidate.setAttribute('class', 'recipe-row');
          document.body.appendChild(candidate);
        } else if (variant === 'row-class') block.setAttribute('class', 'recipe-row-other');
        else if (variant === 'prose-class') prose.setAttribute('class', 'other-recipe-text');
        else if (variant === 'code-class') code.setAttribute('class', 'terminal-lines');
        else if (variant === 'terminal-class') code.setAttribute('class', 'recipe-code');
        else if (variant === 'reverse') block.insertBefore(code, prose);
        else if (variant === 'extra-element') block.appendChild(element('span', text('More prose.')));
        else if (variant === 'extra-text') block.appendChild(text('More prose.'));
        else if (variant === 'comment') block.appendChild(document.createComment('separator'));
        else if (variant === 'nested-div') prose.appendChild(element('div', text('More prose.')));
        else if (variant === 'nested-span-div') prose.childNodes[0].appendChild(element('div', text('More prose.')));
        else prose.setAttribute(variant, variant === 'tabindex' ? '-1' : 'true');
        assert.equal(codec.serializeBlock(candidate).ok, false, variant);
      }
      const { block, prose } = createMiseRecipeFixture();
      for (const [name, value] of [['id', 'step-1'], ['style', 'display: block'], ['data-step', '1']]) {
        prose.setAttribute(name, value);
      }
      assert.equal(codec.serializeBlock(block).ok, true);
    },
  },
  {
    name: 'mise recipe preserves current terminal content through translation and restoration',
    fn() {
      const { block, prose, code, command, output, element, text } = createMiseRecipeFixture();
      const parent = codec.serializeBlock(block);
      assert.equal(parent.ok, true);
      const entry = parent.contract.entries[0];
      command.replaceChildren(element('span', text('$ ')), text('mise use node@25'));
      output.textContent = `⟦${parent.contract.namespace}:ATOM:A1⟧`;
      const updated = codec.serializeBlock(block);
      assert.equal(updated.ok, true);
      assert.equal(updated.originalSignature, parent.originalSignature);
      assert.equal(updated.cacheKey, parent.cacheKey);
      assert.deepEqual(updated.contract, parent.contract);
      assert.equal(codec.applyTranslatedTemplate(parent.snapshot, `${entry.openToken}1단계${entry.closeToken}`).ok, true);
      assert.equal(command.textContent, '$ mise use node@25');
      assert.equal(output.textContent, `⟦${parent.contract.namespace}:ATOM:A1⟧`);
      command.replaceChildren(element('span', text('$ mise run build')));
      output.replaceChildren(element('span', text('development')));
      const commandChildren = [...command.childNodes];
      const outputChildren = [...output.childNodes];
      const outer = [...block.childNodes];
      assert.equal(codec.restoreBlock(parent.snapshot).ok, true);
      assert.deepEqual(block.childNodes, outer);
      assert.equal(block.childNodes[1], prose);
      assert.equal(block.childNodes[3], code);
      assert.deepEqual(command.childNodes, commandChildren);
      assert.deepEqual(output.childNodes, outputChildren);
      assert.equal(command.textContent, '$ mise run build');
      assert.equal(output.textContent, 'development');
    },
  },
  {
    name: 'mise recipe refuses changed site containers and terminal boundaries before apply and restore',
    fn() {
      for (const applied of [false, true]) {
        for (const mutation of ['host', 'path', 'protocol', 'replace-code', 'replace-prose', 'move-code',
          'remove-code', 'move-heading', 'replace-heading', 'own-text', 'row-class', 'prose-class',
          'code-class', 'terminal-class', 'prose-attribute', 'extra-element', 'extra-text', 'code-hidden',
          'code-event', 'code-editable', 'code-role', 'code-tabindex', 'descendant-event', 'descendant-hidden',
          'descendant-interactive', 'descendant-semantic']) {
          const { document, block, prose, label, code, output, heading, element, text } = createMiseRecipeFixture();
          const parent = codec.serializeBlock(block);
          assert.equal(parent.ok, true);
          const entry = parent.contract.entries[0];
          const translated = `${entry.openToken}1단계${entry.closeToken}`;
          if (applied) assert.equal(codec.applyTranslatedTemplate(parent.snapshot, translated).ok, true);
          if (mutation === 'host') document.location = new URL('https://other.example/');
          else if (mutation === 'path') document.location = new URL('https://mise.jdx.dev/guide/');
          else if (mutation === 'protocol') document.location = new URL('http://mise.jdx.dev/');
          else if (mutation === 'replace-code') {
            const replacement = element('div', element('div', text('development')));
            replacement.setAttribute('class', 'recipe-code terminal-lines');
            block.insertBefore(replacement, code);
            block.removeChild(code);
          } else if (mutation === 'replace-prose') {
            const replacement = element('div', text('Step 1'), heading);
            replacement.setAttribute('class', 'recipe-text');
            block.insertBefore(replacement, prose);
            block.removeChild(prose);
          } else if (mutation === 'move-code') block.insertBefore(code, prose);
          else if (mutation === 'remove-code') document.body.appendChild(code);
          else if (mutation === 'move-heading') prose.insertBefore(heading, label);
          else if (mutation === 'replace-heading') {
            prose.insertBefore(element('h3', text('Install mise')), heading);
            prose.removeChild(heading);
          } else if (mutation === 'own-text') label.childNodes[0].nodeValue = 'New step label';
          else if (mutation === 'row-class') block.setAttribute('class', 'other');
          else if (mutation === 'prose-class') prose.setAttribute('class', 'other');
          else if (mutation === 'code-class') code.setAttribute('class', 'terminal-lines');
          else if (mutation === 'terminal-class') code.setAttribute('class', 'recipe-code');
          else if (mutation === 'prose-attribute') prose.setAttribute('aria-label', 'Description');
          else if (mutation === 'extra-element') block.appendChild(element('span', text('New prose.')));
          else if (mutation === 'extra-text') block.appendChild(text('New prose.'));
          else if (mutation === 'code-hidden') code.hidden = true;
          else if (mutation === 'code-event') code.setAttribute('onkeydown', 'pageHandler()');
          else if (mutation === 'code-editable') code.setAttribute('contenteditable', 'true');
          else if (mutation === 'code-role') code.setAttribute('role', 'button');
          else if (mutation === 'code-tabindex') code.setAttribute('tabindex', '0');
          else if (mutation === 'descendant-event') output.setAttribute('onmouseover', 'pageHandler()');
          else if (mutation === 'descendant-hidden') output.computedStyle = { visibility: 'hidden' };
          else if (mutation === 'descendant-interactive') output.appendChild(element('button', text('Run')));
          else if (mutation === 'descendant-semantic') {
            const span = element('span', text('Independent prose.'));
            span.setAttribute('data-as', 'p');
            output.appendChild(span);
          }
          const outer = [...block.childNodes];
          const proseChildren = [...prose.childNodes];
          const codeChildren = [...code.childNodes];
          const contents = document.body.textContent;
          const result = applied ? codec.restoreBlock(parent.snapshot) : codec.applyTranslatedTemplate(parent.snapshot, translated);
          assert.deepEqual(result, { ok: false, errorCode: 'block_changed' }, `${mutation}, applied=${applied}`);
          assert.deepEqual(block.childNodes, outer);
          assert.deepEqual(prose.childNodes, proseChildren);
          assert.deepEqual(code.childNodes, codeChildren);
          assert.equal(document.body.textContent, contents);
        }
      }
    },
  },
  {
    name: 'mise recipe refuses terminal subtrees outside visible noninteractive DIV SPAN and text',
    fn() {
      for (const variant of ['a', 'button', 'input', 'p', 'code', 'svg', 'custom-code', 'comment',
        'semantic-span', 'contenteditable', 'ancestor-editable', 'hidden', 'aria-hidden', 'display',
        'onclick', 'onkeydown', 'handler-property', 'tabindex', 'autofocus', 'role', 'deep', 'wide']) {
        for (const atRoot of [true, false]) {
          const { block, code, output, element, text, document } = createMiseRecipeFixture();
          const target = atRoot ? code : output;
          if (['a', 'button', 'input', 'p', 'code', 'svg', 'custom-code'].includes(variant)) {
            target.appendChild(element(variant, text('Terminal control.')));
          } else if (variant === 'comment') target.appendChild(document.createComment('Not observed.'));
          else if (variant === 'semantic-span') {
            const span = element('span', text('Independent prose.'));
            span.setAttribute('data-as', 'p');
            target.appendChild(span);
          } else if (variant === 'display') target.computedStyle = { display: 'none' };
          else if (variant === 'handler-property') target.onkeydown = () => {};
          else if (variant === 'ancestor-editable') block.setAttribute('contenteditable', 'true');
          else if (variant === 'deep') {
            let nested = target;
            for (let index = 0; index < 257; index += 1) nested = nested.appendChild(element('span'));
            nested.appendChild(text('development'));
          } else if (variant === 'wide') {
            for (let index = 0; index < 4096; index += 1) target.appendChild(text('output'));
          } else target.setAttribute(variant, variant === 'role' ? 'checkbox' : variant === 'tabindex' ? '-1' : 'true');
          assert.equal(codec.serializeBlock(block).ok, false, `${variant}, root=${atRoot}`);
        }
      }
    },
  },
  {
    name: 'mise homepage recipe translates step prose independently of headings paragraphs and terminal output',
    fn() {
      for (const childFirst of [true, false]) {
        for (const restoreChildFirst of [true, false]) {
          const { block, prose, label, labelText, heading, paragraph, code, command, output } = createMiseRecipeFixture();
          const outer = [...block.childNodes];
          const parent = codec.serializeBlock(block);
          assert.equal(parent.ok, true);
          const entry = parent.contract.entries[0];
          assert.equal(parent.template, `${entry.openToken}Step 1${entry.closeToken}`);
          assert.deepEqual(parent.atoms, []);
          const headingRecord = codec.serializeBlock(heading);
          const paragraphRecord = codec.serializeBlock(paragraph);
          const parentJob = [parent, `${entry.openToken}1단계${entry.closeToken}`];
          const childJobs = [[headingRecord, 'mise 설치'], [paragraphRecord, 'macOS나 Linux에서 mise를 설치합니다.']];
          for (const [record, translated] of childFirst ? [...childJobs, parentJob] : [parentJob, ...childJobs]) {
            assert.equal(inlineTemplate.validateTranslatedTemplate(translated, record.contract).ok, true);
            assert.equal(codec.applyTranslatedTemplate(record.snapshot, translated).ok, true);
          }
          assert.deepEqual(block.childNodes, outer);
          assert.deepEqual(prose.childNodes, [label, heading, paragraph]);
          assert.deepEqual(code.childNodes, [command, output]);
          assert.equal(label.textContent, '1단계');
          assert.equal(heading.textContent, 'mise 설치');
          assert.equal(paragraph.textContent, 'macOS나 Linux에서 mise를 설치합니다.');
          assert.equal(code.textContent, '$ mise use node@24v24.x.x');
          const children = [headingRecord, paragraphRecord];
          for (const record of restoreChildFirst ? [...children, parent] : [parent, ...children]) {
            assert.equal(codec.restoreBlock(record.snapshot).ok, true);
          }
          assert.deepEqual(block.childNodes, outer);
          assert.deepEqual(prose.childNodes, [label, heading, paragraph]);
          assert.deepEqual(label.childNodes, [labelText]);
          assert.equal(label.textContent, 'Step 1');
          assert.equal(heading.textContent, 'Install mise');
          assert.equal(paragraph.textContent, 'On macOS or Linux, install mise.');
          assert.deepEqual(code.childNodes, [command, output]);
        }
      }
    },
  },
  {
    name: 'translates prose around an intact button and restores its original graph',
    fn() {
      const { document, element, text } = createTestDocument();
      const label = element('span', element('strong', text('Lapse')));
      const button = element('button', label);
      button.setAttribute('type', 'button');
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('tabindex', '0');
      button.setAttribute('onclick', 'void 0');
      const block = element('p', text('You also get '), button, text(', an animation tool.'));
      document.body.appendChild(block);
      const original = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.equal(serialized.atoms[0].label, 'Lapse');
      assert.equal(serialized.atoms[0].preserveText, true);
      assert.equal(serialized.template.includes('Lapse'), false);
      button.setAttribute('disabled', '');
      const token = serialized.atoms[0].token;
      assert.equal(inlineTemplate.validateTranslatedTemplate('애니메이션 도구를 받습니다.', serialized.contract).ok, false);
      assert.equal(inlineTemplate.validateTranslatedTemplate(`${token}${token} 도구`, serialized.contract).ok, false);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, `${token} 애니메이션 도구도 받습니다.`).ok, true);
      assert.equal(block.childNodes[0], button);
      assert.equal(button.childNodes[0], label);
      assert.equal(button.textContent, 'Lapse');
      assert.equal(button.hasAttribute('disabled'), true);
      button.setAttribute('aria-expanded', 'true');
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, original);
      assert.equal(button.getAttribute('aria-expanded'), 'true');
      assert.equal(button.hasAttribute('disabled'), true);
    },
  },
  {
    name: 'rejects unsafe button forms and rechecks support before apply and restore',
    fn() {
      const make = () => {
        const { document, element, text } = createTestDocument();
        const button = element('button', element('span', text('Lapse')));
        button.setAttribute('type', 'button');
        const block = element('p', text('Read about '), button, text(' here.'));
        document.body.appendChild(block);
        return { document, element, text, button, block };
      };
      const changes = [
        ({ button }) => button.setAttribute('type', 'submit'),
        ({ button }) => button.setAttribute('type', 'reset'),
        ({ button }) => button.setAttribute('type', ''),
        ({ button }) => button.setAttribute('role', 'checkbox'),
        ({ button }) => button.setAttribute('contenteditable', 'true'),
        ({ button }) => button.setAttribute('hidden', ''),
        ({ button }) => button.setAttribute('aria-hidden', 'true'),
        ({ button, element }) => button.appendChild(element('input')),
        ({ button, element, text }) => button.appendChild(element('a', text('link'))),
        ({ button }) => button.childNodes[0].setAttribute('tabindex', '0'),
        ({ button }) => button.childNodes[0].setAttribute('tabindex', '-1'),
        ({ button }) => button.childNodes[0].setAttribute('role', 'link'),
        ({ button }) => button.childNodes[0].setAttribute('onclick', 'void 0'),
        ({ button }) => button.childNodes[0].setAttribute('onkeydown', 'void 0'),
        ({ button }) => { button.childNodes[0].onclick = () => {}; },
        ({ button }) => button.childNodes[0].setAttribute('data-as', 'p'),
        ({ button }) => button.childNodes[0].setAttribute('hidden', ''),
      ];
      for (const change of changes) {
        const unsafe = make();
        change(unsafe);
        assertReaderFacingUnsupported(codec.serializeBlock(unsafe.block));
        for (const applied of [false, true]) {
          const fixture = make();
          const serialized = codec.serializeBlock(fixture.block);
          assert.equal(serialized.ok, true);
          if (applied) assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, serialized.template).ok, true);
          change(fixture);
          const before = [...fixture.block.childNodes];
          const result = applied ? codec.restoreBlock(serialized.snapshot) :
            codec.applyTranslatedTemplate(serialized.snapshot, serialized.template);
          assert.deepEqual(result, { ok: false, errorCode: 'block_changed' });
          assert.deepEqual(fixture.block.childNodes, before);
        }
      }
      for (const applied of [false, true]) {
        for (const change of [
          ({ button }) => { button.childNodes[0].childNodes[0].nodeValue = 'Updated'; },
          ({ button, block }) => block.appendChild(button),
          ({ button, text }) => button.replaceChildren(text('Lapse')),
        ]) {
          const fixture = make();
          const serialized = codec.serializeBlock(fixture.block);
          if (applied) assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, serialized.template).ok, true);
          change(fixture);
          const result = applied ? codec.restoreBlock(serialized.snapshot) :
            codec.applyTranslatedTemplate(serialized.snapshot, serialized.template);
          assert.deepEqual(result, { ok: false, errorCode: 'block_changed' });
        }
      }
    },
  },
  {
    name: 'translates a whole table-cell DIV without losing its container or original graph',
    fn() {
      for (const tag of ['td', 'th']) {
        const { document, element, text } = createTestDocument();
        const code = element('code', text('README.md'));
        const link = element('a', text('the guide'));
        link.setAttribute('href', '/guide');
        const wrapper = element('div', text('Read '), code, text(' and '), link, text('.'));
        wrapper.setAttribute('dir', 'auto');
        const cell = element(tag, text('\n'), wrapper, text(' '));
        document.body.appendChild(cell);
        const graph = [];
        const capture = (node) => {
          graph.push({ node, children: [...node.childNodes], value: node.nodeValue });
          node.childNodes.forEach(capture);
        };
        capture(cell);
        const serialized = codec.serializeBlock(cell);
        assert.equal(serialized.ok, true, tag);
        assert.equal(codec.isSemanticBlockElement(wrapper), false);
        const translated = serialized.template.replace('Read ', '읽으세요: ')
          .replace(' and ', ' 및 ').replace('the guide', '안내서');
        const missingContainer = translated.replace(/⟦[^⟧]+:(?:OPEN|CLOSE):W1⟧/g, '');
        assert.equal(inlineTemplate.validateTranslatedTemplate(missingContainer, serialized.contract).ok, false);
        assert.equal(inlineTemplate.validateTranslatedTemplate(`빠져나온 본문${translated}`, serialized.contract).ok, false);
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
        assert.equal(cell.childNodes[1], wrapper);
        assert.equal(wrapper.childNodes.includes(code), true);
        assert.equal(wrapper.childNodes.includes(link), true);
        assert.equal(wrapper.getAttribute('dir'), 'auto');
        assert.equal(link.getAttribute('href'), '/guide');
        assert.equal(code.textContent, 'README.md');
        assert.match(wrapper.textContent, /읽으세요: README.md 및 안내서/);
        assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
        for (const original of graph) {
          assert.deepEqual(original.node.childNodes, original.children);
          assert.equal(original.node.nodeValue, original.value);
        }
      }
    },
  },
  {
    name: 'a whole-cell DIV that becomes transparent invalidates its earlier translation contract',
    fn() {
      const { document, element, text } = createTestDocument();
      const wrapper = element('div', text('Cell prose.'));
      wrapper.setAttribute('dir', 'auto');
      const block = element('td', wrapper);
      document.body.appendChild(block);
      const { template, snapshot } = codec.serializeBlock(block);
      wrapper.attributes.delete('dir');
      assert.equal(codec.applyTranslatedTemplate(snapshot, template.replace('Cell prose.', '내용.')).ok, false);
      assert.equal(block.textContent, 'Cell prose.');
    },
  },
  {
    name: 'keeps mixed table-cell DIV layouts and unsafe descendants unsupported',
    fn() {
      for (const variant of ['before', 'after', 'multiple', 'nested', 'semantic', 'hidden', 'interactive', 'editable']) {
        const { document, element, text } = createTestDocument();
        const wrapper = element('div', text('Cell prose.'));
        const cell = element('td', wrapper);
        if (variant === 'before') cell.insertBefore(text('Other prose.'), wrapper);
        if (variant === 'after') cell.appendChild(text('Other prose.'));
        if (variant === 'multiple') cell.appendChild(element('div', text('Other prose.')));
        if (variant === 'nested') wrapper.appendChild(element('div', text('Nested prose.')));
        if (variant === 'semantic') {
          wrapper.appendChild(element('p', text('Separate paragraph.')));
          wrapper.appendChild(text('Prose after the interior paragraph.'));
        }
        if (variant === 'hidden') wrapper.hidden = true;
        if (variant === 'interactive') wrapper.appendChild(element('input'));
        if (variant === 'editable') wrapper.setAttribute('contenteditable', 'true');
        document.body.appendChild(cell);
        assertReaderFacingUnsupported(codec.serializeBlock(cell));
      }
    },
  },
  {
    name: 'translates ordinary dotted abbreviations while protecting real filenames and paths',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Examples, e.g. this one, i.e. a guide in README.md.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const translated = '예를 들면 이것이며, 즉 README.md 안내서입니다.';
      assert.equal(inlineTemplate.validateTranslatedTemplate(translated, serialized.contract).ok, true);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.equal(block.textContent, 'Examples, e.g. this one, i.e. a guide in README.md.');
      for (const source of ['a.b', 'docs/e.g', './i.e', 'README.md']) {
        const file = element('p', text(`Read ${source}.`));
        document.body.appendChild(file);
        const record = codec.serializeBlock(file);
        assert.equal(record.ok, true);
        assert.deepEqual(inlineTemplate.validateTranslatedTemplate('안내서를 읽으세요.', record.contract),
          { ok: false, errorCode: 'source_syntax_changed' }, source);
      }
      for (const abbreviation of ['e.g.', 'i.e.', 'E.g.', 'I.E.']) {
        const prose = element('p', text(`An example (${abbreviation} this one).`));
        document.body.appendChild(prose);
        const record = codec.serializeBlock(prose);
        assert.equal(inlineTemplate.validateTranslatedTemplate('예를 들면 이것입니다.', record.contract).ok, true, abbreviation);
      }
    },
  },
  {
    name: 'translates the reported bold and inline-code introduction without a token for its nested list',
    fn() {
      const { document, element, text } = createTestDocument();
      const strong = element('strong', text('Yes'));
      const code = element('code', text('/to-spec'));
      const nestedText = text('Nested child prose has a separate owner.');
      const child = element('li', nestedText);
      const list = element('ul', child);
      const block = element('li', strong, text(' → '), code,
        text(' Then work the tickets one of two ways:'), list);
      document.body.appendChild(block);
      const original = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.deepEqual(serialized.contract.entries.map((entry) => entry.tagName), ['STRONG', 'CODE']);
      assert.deepEqual(serialized.atoms.map((atom) => [atom.kind, atom.label]), [['code', '/to-spec']]);
      assert.equal(serialized.template.includes('Nested child prose'), false);
      assert.equal(serialized.template.match(/⟦[^⟧]+⟧/g).length, 3);
      const translated = serialized.template.replace('Yes', '예')
        .replace('Then work the tickets one of two ways:', '이후 티켓을 두 가지 방법 중 하나로 처리합니다:');
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(strong.textContent, '예');
      assert.equal(code.textContent, '/to-spec');
      assert.equal(block.childNodes.at(-1), list);
      assert.deepEqual(child.childNodes, [nestedText]);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, original);
      assert.equal(strong.textContent, 'Yes');
      assert.equal(code.textContent, '/to-spec');
    },
  },
  {
    name: 'accepts each allowed Block Child at either own-prose edge',
    fn() {
      for (const tag of ['ul', 'ol', 'dl', 'table', 'blockquote', 'pre', 'details', 'figure',
        'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'dt', 'dd', 'th', 'td', 'span']) {
        for (const leading of [true, false]) {
          const { document, element, text } = createTestDocument();
          const childText = text('Child content remains excluded.');
          const child = element(tag, childText);
          if (tag === 'span') child.setAttribute('data-as', 'p');
          const prose = text(' Parent own prose. ');
          const block = element('li', text('\n'), ...(leading ? [child, prose] : [prose, child]), text('\n'));
          document.body.appendChild(block);
          const original = [...block.childNodes];
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true, `${tag}, leading=${leading}`);
          assert.equal(serialized.template.trim(), 'Parent own prose.');
          assert.deepEqual(serialized.atoms, []);
          assert.deepEqual(serialized.contract.entries, []);
          assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '부모 본문입니다.').ok, true);
          assert.equal(leading ? block.childNodes[0] : block.childNodes.at(-1), child);
          assert.deepEqual(child.childNodes, [childText]);
          assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
          assert.deepEqual(block.childNodes, original);
          assert.equal(childText.nodeValue, 'Child content remains excluded.');
        }
      }
    },
  },
  {
    name: 'sole generic DIV keeps recipe prose and Block Children independent in either order',
    fn() {
      for (const childFirst of [true, false]) {
        for (const restoreChildFirst of [true, false]) {
          const { document, element, text } = createTestDocument();
          const labelText = text('Step 1');
          const label = element('span', labelText);
          const headingText = text('Install mise');
          const heading = element('h3', headingText);
          const paragraphText = text('On macOS or Linux, install mise.');
          const paragraph = element('p', paragraphText);
          const wrapper = element('div', label, heading, paragraph);
          for (const [name, value] of [['class', 'recipe-text'], ['id', 'step'],
            ['style', 'display: block'], ['data-step', '1']]) wrapper.setAttribute(name, value);
          const whitespace = text('\n ');
          const block = element('li', whitespace, wrapper);
          document.body.appendChild(block);
          const parent = codec.serializeBlock(block);
          assert.equal(parent.ok, true);
          const entry = parent.contract.entries[0];
          assert.equal(parent.template, `${entry.openToken}Step 1${entry.closeToken}`);
          assert.deepEqual(parent.atoms, []);
          const nested = [codec.serializeBlock(heading), codec.serializeBlock(paragraph)];
          const parentJob = [parent, `${entry.openToken}1단계${entry.closeToken}`];
          const childJobs = [[nested[0], 'mise 설치'], [nested[1], 'macOS나 Linux에서 mise를 설치합니다.']];
          const jobs = childFirst ? [...childJobs, parentJob] : [parentJob, ...childJobs];
          for (const [serialized, translated] of jobs) {
            assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
          }
          assert.deepEqual(block.childNodes, [whitespace, wrapper]);
          assert.deepEqual(wrapper.childNodes, [label, heading, paragraph]);
          assert.equal(block.textContent, '\n 1단계mise 설치macOS나 Linux에서 mise를 설치합니다.');
          const order = restoreChildFirst ? [...nested, parent] : [parent, ...nested];
          for (const serialized of order) assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
          assert.deepEqual(block.childNodes, [whitespace, wrapper]);
          assert.deepEqual(wrapper.childNodes, [label, heading, paragraph]);
          assert.deepEqual(label.childNodes, [labelText]);
          assert.deepEqual(heading.childNodes, [headingText]);
          assert.deepEqual(paragraph.childNodes, [paragraphText]);
        }
      }
    },
  },
  {
    name: 'nested DIVs preserve independent edge Block Children in either translation and restore order',
    fn() {
      for (const childFirst of [true, false]) {
        for (const restoreChildFirst of [true, false]) {
          const { document, element, text } = createTestDocument();
          const leading = element('h3', text('Heading'));
          const intro = text('Introduction.');
          const reply = element('p', text('Reply.'));
          const inner = element('div', leading, intro, reply);
          const outer = element('div', inner);
          const block = element('li', outer);
          document.body.appendChild(block);
          const parent = codec.serializeBlock(block);
          const child = codec.serializeBlock(reply);
          assert.equal(parent.template, 'Introduction.');
          const jobs = [[parent, '도입부.'], [child, '답글.']];
          if (childFirst) jobs.reverse();
          for (const [record, translated] of jobs) {
            assert.equal(codec.applyTranslatedTemplate(record.snapshot, translated).ok, true);
          }
          assert.equal(inner.textContent, 'Heading도입부.답글.');
          assert.equal(inner.childNodes[0], leading);
          assert.equal(inner.childNodes.at(-1), reply);
          const [first, last] = restoreChildFirst ? [child, parent] : [parent, child];
          assert.equal(codec.restoreBlock(first.snapshot).ok, true);
          assert.equal(inner.textContent, restoreChildFirst ? 'Heading도입부.Reply.' : 'HeadingIntroduction.답글.');
          assert.equal(codec.restoreBlock(last.snapshot).ok, true);
          assert.deepEqual(block.childNodes, [outer]);
          assert.deepEqual(outer.childNodes, [inner]);
          assert.deepEqual(inner.childNodes, [leading, intro, reply]);
        }
      }
    },
  },
  {
    name: 'counts the whole transparent DIV chain against the structure limits',
    fn() {
      for (const [depth, spaces] of [[256, 0], [2, codec.MAX_STRUCTURE_NODES - 4]]) {
        const { document, element, text } = createTestDocument();
        let child = text('Introduction.');
        for (let i = 0; i < depth; i += 1) child = element('div', child);
        for (let i = 0; i < spaces; i += 1) child.appendChild(text(' '));
        const block = element('li', child);
        document.body.appendChild(block);
        assert.equal(codec.serializeBlock(block).template, 'Introduction.');
        block.replaceChildren(element('div', child));
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('structure_limit_exceeded', 'LI'));
      }
    },
  },
  {
    name: 'checks every DIV in the chain before serialization, application and restoration',
    fn() {
      for (const stage of ['serialize', 'apply', 'restore']) {
        for (const change of ['hidden', 'editable', 'role', 'replace', 'order', 'text']) {
          const { document, element, text } = createTestDocument();
          const reply = element('p', text('Reply.'));
          const inner = element('div', text('Introduction.'), reply);
          const middle = element('div', inner);
          const outer = element('div', middle);
          const block = element('li', outer);
          document.body.appendChild(block);
          const { snapshot } = codec.serializeBlock(block);
          if (stage === 'restore') assert.equal(codec.applyTranslatedTemplate(snapshot, '도입부.').ok, true);
          if (change === 'hidden') middle.computedStyle = { display: 'none' };
          else if (change === 'editable') middle.isContentEditable = true;
          else if (change === 'role') middle.setAttribute('role', 'button');
          else if (stage === 'serialize') continue;
          else if (change === 'replace') outer.replaceChildren(element('div', inner));
          else if (change === 'order') inner.insertBefore(reply, inner.childNodes[0]);
          else inner.childNodes[0].nodeValue = 'Page edit.';
          const before = block.textContent;
          const result = stage === 'serialize' ? codec.serializeBlock(block) :
            stage === 'apply' ? codec.applyTranslatedTemplate(snapshot, '도입부.') : codec.restoreBlock(snapshot);
          assert.equal(result.ok, false, `${stage} ${change}`);
          assert.equal(block.textContent, before);
        }
      }
    },
  },
  {
    name: 'sole DIV rejects semantic attributes nesting and siblings',
    fn() {
      for (const variant of ['role', 'aria-label', 'tabindex', 'hidden', 'lang', 'dir',
        'contenteditable', 'onclick', 'title', 'nested', 'sibling', 'text', 'comment']) {
        const { document, element, text } = createTestDocument();
        const wrapper = element('div', text('Step 1'), element('h3', text('Install mise')));
        const block = element('li', wrapper);
        if (variant === 'nested') wrapper.appendChild(element('div', text('Nested prose.')));
        else if (variant === 'sibling') block.appendChild(element('span', text('Sibling.')));
        else if (variant === 'text') block.appendChild(text('Sibling prose.'));
        else if (variant === 'comment') block.appendChild(document.createComment('separator'));
        else wrapper.setAttribute(variant, variant === 'tabindex' ? '-1' : 'value');
        document.body.appendChild(block);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('unsupported_descendant', 'DIV'), variant);
      }
    },
  },
  {
    name: 'sole DIV excludes Block Child subtrees from request identity and parent snapshots',
    fn() {
      const { document, element, text } = createTestDocument();
      const child = element('p', text('Child prose.'));
      const wrapper = element('div', text('Step 1'), child);
      const block = element('li', wrapper);
      document.body.appendChild(block);
      const parent = codec.serializeBlock(block);
      assert.equal(parent.ok, true);
      child.textContent = `⟦${parent.contract.namespace}:ATOM:A1⟧`;
      const after = codec.serializeBlock(block);
      assert.equal(after.originalSignature, parent.originalSignature);
      assert.equal(after.cacheKey, parent.cacheKey);
      assert.deepEqual(after.contract, parent.contract);
      assert.equal(codec.applyTranslatedTemplate(parent.snapshot, '1단계').ok, true);
      child.replaceChildren(element('strong', text('Changed child prose.')));
      const children = [...child.childNodes];
      assert.equal(codec.restoreBlock(parent.snapshot).ok, true);
      assert.deepEqual(child.childNodes, children);
      assert.equal(wrapper.childNodes[1], child);
    },
  },
  {
    name: 'sole DIV rechecks wrapper ownership before apply and restore',
    fn() {
      for (const applied of [true, false]) {
        for (const mutation of ['role', 'aria-label', 'tabindex', 'hidden', 'lang',
          'replace', 'sibling', 'text', 'move-child', 'replace-child', 'own-text']) {
          const { document, element, text } = createTestDocument();
          const child = element('p', text('Child prose.'));
          const wrapper = element('div', text('Step 1'), child);
          const block = element('li', wrapper);
          document.body.appendChild(block);
          const parent = codec.serializeBlock(block);
          assert.equal(parent.ok, true);
          if (applied) assert.equal(codec.applyTranslatedTemplate(parent.snapshot, '1단계').ok, true);
          if (mutation === 'replace') block.replaceChildren(element('div', text('Step 1'), child));
          else if (mutation === 'sibling') block.appendChild(element('span', text('Sibling.')));
          else if (mutation === 'text') block.appendChild(text('New prose.'));
          else if (mutation === 'move-child') wrapper.insertBefore(child, wrapper.childNodes[0]);
          else if (mutation === 'replace-child') wrapper.replaceChildren(wrapper.childNodes[0], element('p', text('Child prose.')));
          else if (mutation === 'own-text') wrapper.childNodes[0].nodeValue = 'Updated prose.';
          else wrapper.setAttribute(mutation, 'value');
          const graph = [...block.childNodes];
          const contents = block.textContent;
          const result = applied ? codec.restoreBlock(parent.snapshot) :
            codec.applyTranslatedTemplate(parent.snapshot, '1단계');
          const errorCode = applied && mutation === 'hidden' ? 'restore_hidden' : 'block_changed';
          assert.deepEqual(result, { ok: false, errorCode }, `${mutation}, applied=${applied}`);
          assert.deepEqual(block.childNodes, graph);
          assert.equal(block.textContent, contents);
        }
      }
    },
  },
  {
    name: 'keeps interior Block Children and generic DIV outside supported own prose',
    fn() {
      for (const [tag, reason] of [['ul', 'unsupported_descendant'], ['pre', 'unsupported_descendant'],
        ['p', 'nested_semantic_block'], ['li', 'nested_semantic_block'], ['span', 'nested_semantic_block']]) {
        const { document, element, text } = createTestDocument();
        const child = element(tag, text('Child content.'));
        if (tag === 'span') child.setAttribute('data-as', 'p');
        const block = element('li', text('Before the child.'), child, text('After the child.'));
        document.body.appendChild(block);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock(reason, tag.toUpperCase()));
      }
      for (const leading of [true, false]) {
        const { document, element, text } = createTestDocument();
        const child = element('div', text('Generic container.'));
        const block = element('li', ...(leading ? [child, text('Own prose.')] : [text('Own prose.'), child]));
        document.body.appendChild(block);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('unsupported_descendant', 'DIV'));
      }
      const { document, element, text } = createTestDocument();
      const block = element('li', element('span', text('Own prose.'), element('ul', element('li', text('Nested prose.')))));
      document.body.appendChild(block);
      assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('unsupported_descendant', 'UL'));
    },
  },
  {
    name: 'refuses removed replaced or moved Block Children before apply and restore',
    fn() {
      for (const applied of [false, true]) {
        for (const mutation of ['remove', 'replace', 'move-edge', 'reorder-edge', 'move-whitespace', 'lose-boundary']) {
          const { document, element, text } = createTestDocument();
          const child = element('span', text('Nested paragraph.'));
          child.setAttribute('data-as', 'p');
          const other = element('pre', text('source code'));
          const whitespace = text('\n');
          const block = element('li', text('Parent own prose.'), child, whitespace, other);
          document.body.appendChild(block);
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true);
          const translatedTemplate = '부모 본문입니다.';
          if (applied) assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
          if (mutation === 'remove') block.removeChild(child);
          else if (mutation === 'replace') {
            const replacement = element('span', text('Nested paragraph.'));
            replacement.setAttribute('data-as', 'p');
            block.insertBefore(replacement, child);
            block.removeChild(child);
          } else if (mutation === 'move-edge') block.insertBefore(child, block.childNodes[0]);
          else if (mutation === 'reorder-edge') block.appendChild(child);
          else if (mutation === 'move-whitespace') block.insertBefore(text('\n'), child);
          else child.setAttribute('data-as', 'span');
          const children = [...block.childNodes];
          const value = block.textContent;
          assert.equal(applied ? codec.matchesAppliedOwnership(serialized.snapshot) :
            codec.matchesOriginalOwnership(serialized.snapshot), false, mutation);
          assert.deepEqual(applied ? codec.restoreBlock(serialized.snapshot) : codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate),
            { ok: false, errorCode: 'block_changed' }, `${mutation}, applied=${applied}`);
          assert.deepEqual(block.childNodes, children);
          assert.equal(block.textContent, value);
        }
      }
    },
  },
  {
    name: 'parent and nested Semantic Blocks apply and restore independently in either order',
    fn() {
      for (const childFirst of [true, false]) {
        for (const restoreChildFirst of [true, false]) {
          const { document, element, text } = createTestDocument();
          const parentText = text('Parent original prose.');
          const childText = text('Nested original prose.');
          const child = element('li', childText);
          const list = element('ul', child);
          const block = element('li', parentText, list);
          document.body.appendChild(block);
          const parent = codec.serializeBlock(block);
          const nested = codec.serializeBlock(child);
          assert.equal(parent.ok, true);
          assert.equal(nested.ok, true);
          const parentTemplate = '부모 번역입니다.';
          const childTemplate = '자식 번역입니다.';
          const applyOrder = childFirst ? [[nested, childTemplate], [parent, parentTemplate]] :
            [[parent, parentTemplate], [nested, childTemplate]];
          for (const [serialized, translatedTemplate] of applyOrder) {
            assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
          }
          assert.equal(block.textContent, '부모 번역입니다.자식 번역입니다.');
          assert.equal(codec.matchesAppliedOwnership(parent.snapshot), true);
          assert.equal(codec.matchesAppliedOwnership(nested.snapshot), true);
          const restoreOrder = restoreChildFirst ? [nested, parent] : [parent, nested];
          assert.equal(codec.restoreBlock(restoreOrder[0].snapshot).ok, true);
          assert.equal(codec.matchesAppliedOwnership(restoreOrder[1].snapshot), true);
          assert.equal(codec.restoreBlock(restoreOrder[1].snapshot).ok, true);
          assert.deepEqual(block.childNodes, [parentText, list]);
          assert.deepEqual(list.childNodes, [child]);
          assert.deepEqual(child.childNodes, [childText]);
        }
      }
    },
  },
  {
    name: 'restoring either half-translated nested structure leaves the other record valid',
    fn() {
      for (const translateChild of [true, false]) {
        const { document, element, text } = createTestDocument();
        const ownText = text('Parent own prose.');
        const childText = text('Nested own prose.');
        const child = element('li', childText);
        const list = element('ul', child);
        const block = element('li', ownText, list);
        document.body.appendChild(block);
        const parent = codec.serializeBlock(block);
        const nested = codec.serializeBlock(child);
        const translated = translateChild ? nested : parent;
        const pending = translateChild ? parent : nested;
        assert.equal(codec.applyTranslatedTemplate(translated.snapshot, '번역된 본문입니다.').ok, true);
        assert.equal(codec.matchesOriginalOwnership(pending.snapshot), true);
        assert.equal(codec.restoreBlock(translated.snapshot).ok, true);
        assert.equal(codec.matchesOriginalOwnership(pending.snapshot), true);
        assert.deepEqual(block.childNodes, [ownText, list]);
        assert.deepEqual(child.childNodes, [childText]);
      }
    },
  },
  {
    name: 'retains adjacent Block Children in order at both edges around own prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const leading = [element('pre', text('source code')), element('ul', element('li', text('Leading item.')))];
      const trailing = [element('blockquote', text('Quotation.')), element('ol', element('li', text('Trailing item.')))];
      const block = element('li', text('\n'), leading[0], text('\n '), leading[1],
        text(' Own prose. '), trailing[0], text('\n '), trailing[1], text('\n'));
      document.body.appendChild(block);
      const original = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.equal(serialized.template.trim(), 'Own prose.');
      assert.deepEqual(serialized.atoms, []);
      assert.deepEqual(serialized.contract.entries, []);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '부모 본문입니다.').ok, true);
      assert.deepEqual(block.childNodes.slice(0, 2), leading);
      assert.deepEqual(block.childNodes.slice(-2), trailing);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, original);
    },
  },
  {
    name: 'parent ownership and request identity exclude Block Child subtree changes',
    fn() {
      const { document, element, text } = createTestDocument();
      const child = element('li', text('Nested source prose.'));
      const list = element('ul', child);
      const block = element('li', text('Parent source prose.'), list);
      document.body.appendChild(block);
      const parent = codec.serializeBlock(block);
      assert.equal(parent.ok, true);
      child.textContent = '자식이 먼저 번역되었습니다.';
      assert.equal(codec.matchesOriginalOwnership(parent.snapshot), true);
      const afterChild = codec.serializeBlock(block);
      assert.equal(afterChild.originalSignature, parent.originalSignature);
      assert.equal(afterChild.cacheKey, parent.cacheKey);
      assert.deepEqual(afterChild.contract, parent.contract);
      child.textContent = `⟦${parent.contract.namespace}:ATOM:A1⟧`;
      assert.deepEqual(codec.serializeBlock(block).contract, parent.contract);
      child.textContent = 'Excluded nested prose. '.repeat(10000);
      assert.equal(codec.serializeBlock(block).ok, true);
      assert.equal(codec.matchesOriginalOwnership(parent.snapshot), true);
      assert.equal(codec.applyTranslatedTemplate(parent.snapshot, '부모가 번역되었습니다.').ok, true);
      child.replaceChildren(element('strong', text('Nested page update.')));
      assert.equal(codec.matchesAppliedOwnership(parent.snapshot), true);
      const nestedChildren = [...child.childNodes];
      assert.equal(codec.restoreBlock(parent.snapshot).ok, true);
      assert.equal(block.childNodes.at(-1), list);
      assert.deepEqual(child.childNodes, nestedChildren);
      assert.equal(child.textContent, 'Nested page update.');
    },
  },
  {
    name: 'translates a list item own prose while retaining its trailing Block Child',
    fn() {
      const { document, element, text } = createTestDocument();
      const prose = text('First line introduces a nested list.');
      const nestedText = text('Nested item keeps its own prose.');
      const nestedItem = element('li', nestedText);
      const list = element('ul', nestedItem);
      const block = element('li', prose, list);
      document.body.appendChild(block);
      const originalChildren = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.equal(serialized.template, 'First line introduces a nested list.');
      assert.deepEqual(serialized.atoms, []);
      assert.deepEqual(serialized.contract.entries, []);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '중첩 목록을 소개하는 첫 줄입니다.').ok, true);
      assert.equal(block.childNodes.at(-1), list);
      assert.deepEqual(list.childNodes, [nestedItem]);
      assert.deepEqual(nestedItem.childNodes, [nestedText]);
      assert.equal(nestedText.nodeValue, 'Nested item keeps its own prose.');
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, originalChildren);
      assert.equal(prose.nodeValue, 'First line introduces a nested list.');
      assert.deepEqual(nestedItem.childNodes, [nestedText]);
    },
  },
  {
    name: 'refuses apply and restore when data-as changes Semantic Block ownership',
    fn() {
      for (const stage of ['apply', 'restore']) {
        for (const target of ['root', 'descendant']) {
          const { document, element, text } = createTestDocument();
          const wrapper = element('span', text('A paragraph with an inline wrapper.'));
          const block = element('span', wrapper);
          block.setAttribute('data-as', 'p');
          document.body.appendChild(block);
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true);
          const entry = serialized.contract.entries[0];
          const translatedTemplate = `${entry.openToken}번역된 문단${entry.closeToken}`;
          if (stage === 'restore') assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
          if (target === 'root') block.setAttribute('data-as', 'div');
          else wrapper.setAttribute('data-as', 'p');
          const children = [...block.childNodes];
          const content = block.textContent;
          if (stage === 'apply') {
            assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).errorCode, 'block_changed');
          } else {
            assert.equal(codec.restoreBlock(serialized.snapshot).errorCode, 'block_changed');
          }
          assert.deepEqual(block.childNodes, children);
          assert.equal(block.textContent, content);
        }
      }
    },
  },
  {
    name: 'keeps heading copy buttons at either edge outside the translation request',
    fn() {
      for (const trailing of [false, true]) {
        const { block, button, icon } = createHeadingButtonFixture(trailing);
        const original = [...block.childNodes];
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        assert.equal(serialized.template, 'Visible heading');
        assert.deepEqual(serialized.atoms, []);
        assert.deepEqual(serialized.contract.entries, []);
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '번역된 제목').ok, true);
        assert.equal(block.childNodes[trailing ? 1 : 0], button);
        assert.equal(button.childNodes[0], icon);
        assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
        assert.deepEqual(block.childNodes, original);
      }
    },
  },
  {
    name: 'rejects unrelated, interior, editable or interactive heading icons',
    fn() {
      for (const mutate of [
        ({ block }) => { block.tagName = 'P'; },
        ({ block, text }) => block.appendChild(text(' more prose')),
        ({ block, element, text }) => {
          const child = element('span', text('Separate paragraph'));
          child.setAttribute('data-as', 'p');
          block.appendChild(child);
        },
        ({ button }) => button.setAttribute('type', 'submit'),
        ({ button }) => button.setAttribute('type', ''),
        ({ button }) => button.setAttribute('data-anchor-id', 'other'),
        ({ button }) => button.setAttribute('aria-label', ' '),
        ({ button }) => button.setAttribute('contenteditable', 'true'),
        ({ button, text }) => button.appendChild(text('Hidden prose')),
        ({ icon, element }) => icon.appendChild(element('a')),
        ({ icon }) => icon.setAttribute('tabindex', '0'),
        ({ icon }) => icon.setAttribute('aria-label', 'Other content'),
      ]) {
        const fixture = createHeadingButtonFixture();
        mutate(fixture);
        assertReaderFacingUnsupported(codec.serializeBlock(fixture.block));
      }
    },
  },
  {
    name: 'leaves changed heading buttons untouched during apply and restore',
    fn() {
      for (const afterApply of [false, true]) {
        const { block, button } = createHeadingButtonFixture();
        const { snapshot } = codec.serializeBlock(block);
        if (afterApply) assert.equal(codec.applyTranslatedTemplate(snapshot, '번역된 제목').ok, true);
        button.setAttribute('data-anchor-id', 'other');
        const result = afterApply ? codec.restoreBlock(snapshot) : codec.applyTranslatedTemplate(snapshot, '번역된 제목');
        assert.equal(result.ok, false);
        assert.equal(block.textContent, afterApply ? '번역된 제목' : 'Visible heading');
        assert.equal(button.getAttribute('data-anchor-id'), 'other');
      }
    },
  },
  {
    name: 'pins trailing heading controls while preserving their original objects',
    fn() {
      const { block, control, link } = createHeadingControlFixture(true);
      const original = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.equal(serialized.template, 'Visible heading');
      assert.deepEqual(serialized.atoms, []);
      assert.deepEqual(serialized.contract.entries, []);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '번역된 제목').ok, true);
      assert.equal(block.childNodes.at(-1), control);
      assert.equal(control.childNodes[0], link);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, original);
    },
  },
  {
    name: 'does not let heading controls bypass hidden prose or interactive exclusions',
    fn() {
      const mutations = [
        ({ control, element, text }) => { const hidden = element('span', text('Secret prose')); hidden.hidden = true; control.appendChild(hidden); },
        ({ link, text }) => link.appendChild(text('Ordinary prose link')),
        ({ control }) => control.setAttribute('contenteditable', 'true'),
        ({ control, element }) => control.appendChild(element('button')),
        ({ control, element }) => { const interactive = element('span'); interactive.setAttribute('role', 'checkbox'); control.appendChild(interactive); },
        ({ link }) => link.setAttribute('href', '#another-heading'),
        ({ link }) => link.setAttribute('href', '#%broken'),
        ({ link }) => link.setAttribute('aria-label', ''),
        ({ control, element }) => control.appendChild(element('my-control')),
        ({ block, element, text }) => { const hidden = element('span', text('Hidden heading prose')); hidden.hidden = true; block.appendChild(hidden); },
        ({ block, control, text }) => block.insertBefore(text('Interior '), control),
        ({ block }) => { block.tagName = 'P'; },
      ];
      for (const mutate of mutations) {
        const fixture = createHeadingControlFixture();
        mutate(fixture);
        assertReaderFacingUnsupported(codec.serializeBlock(fixture.block));
      }
    },
  },
  {
    name: 'rejects changed heading control ownership before apply and restore',
    fn() {
      for (const afterApply of [false, true]) {
        for (const change of ['replace-control', 'replace-icon', 'hidden-prose', 'editable', 'destination']) {
          const fixture = createHeadingControlFixture();
          const { block, control, link, icon, element, text } = fixture;
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true);
          const translatedTemplate = '번역된 제목';
          if (afterApply) assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
          if (change === 'replace-control') {
            const replacement = createHeadingControlFixture().control;
            block.insertBefore(replacement, control);
            block.removeChild(control);
          } else if (change === 'replace-icon') {
            icon.replaceChildren(element('path'));
          } else if (change === 'hidden-prose') {
            const hidden = element('span', text('New hidden prose')); hidden.hidden = true; link.appendChild(hidden);
          } else if (change === 'editable') {
            link.setAttribute('contenteditable', 'true');
          } else {
            link.setAttribute('href', '#different');
          }
          const changedChildren = [...block.childNodes];
          const changedText = block.textContent;
          const result = afterApply ? codec.restoreBlock(serialized.snapshot) : codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate);
          assert.deepEqual(result, { ok: false, errorCode: 'block_changed' }, `${change}, applied=${afterApply}`);
          assert.deepEqual(block.childNodes, changedChildren);
          assert.equal(block.textContent, changedText);
        }
      }
    },
  },
  {
    name: 'names every local preflight rejection with a safe tag only',
    fn() {
      const { document, element, text } = createTestDocument();

      const invalidRoot = element('div', text('Not a semantic block.'));
      document.body.appendChild(invalidRoot);
      assert.deepEqual(
        codec.serializeBlock(invalidRoot),
        unsupportedBlock('invalid_root', 'DIV')
      );

      const hidden = element('p', text('Hidden article prose.'));
      hidden.hidden = true;
      document.body.appendChild(hidden);
      assert.deepEqual(
        codec.serializeBlock(hidden),
        unsupportedBlock('hidden_content', 'P')
      );

      const editable = element('p', text('Draft article prose.'));
      editable.setAttribute('contenteditable', 'true');
      document.body.appendChild(editable);
      assert.deepEqual(
        codec.serializeBlock(editable),
        unsupportedBlock('editable_content', 'P')
      );

      const interactive = element(
        'p',
        text('Press '),
        element('button', text('Save')),
        text('.')
      );
      document.body.appendChild(interactive);
      assert.deepEqual(
        codec.serializeBlock(interactive),
        unsupportedBlock('interactive_content', 'BUTTON')
      );

      const custom = document.createElement('my-widget');
      custom.appendChild(text('Custom widget copy.'));
      const withCustom = element('p', text('See '), custom, text('.'));
      document.body.appendChild(withCustom);
      assert.deepEqual(
        codec.serializeBlock(withCustom),
        unsupportedBlock('custom_element')
      );
      assert.equal(
        JSON.stringify(codec.serializeBlock(withCustom)).includes('MY-WIDGET'),
        false
      );

      const nested = element(
        'li',
        text('Outer item text.'),
        element('p', text('Nested paragraph text.')),
        text(' More outer item text.')
      );
      document.body.appendChild(nested);
      assert.deepEqual(
        codec.serializeBlock(nested),
        unsupportedBlock('nested_semantic_block', 'P')
      );

      const descendant = element(
        'p',
        text('Leading '),
        element('div', text('boxed')),
        text(' text.')
      );
      document.body.appendChild(descendant);
      assert.deepEqual(
        codec.serializeBlock(descendant),
        unsupportedBlock('unsupported_descendant', 'DIV')
      );

      let child = text('Deep article text.');
      for (let index = 0; index < 12000; index += 1) {
        child = element('span', child);
      }
      const limited = element('p', child);
      document.body.appendChild(limited);
      assert.deepEqual(
        codec.serializeBlock(limited),
        unsupportedBlock('structure_limit_exceeded', 'P')
      );

      const empty = element('p', text('   '));
      document.body.appendChild(empty);
      assert.deepEqual(
        codec.serializeBlock(empty),
        unsupportedBlock('empty_content', 'P')
      );
    },
  },
  {
    name: 'preserves React separator comments through apply and restore',
    fn() {
      const { document, element, text } = createTestDocument();
      const directComment = document.createComment(' ');
      const codeComment = document.createComment(' ');
      const code = element('code', text('/'), codeComment, text('skill'));
      const block = element(
        'p',
        text('Run '),
        directComment,
        code,
        text('.')
      );
      document.body.appendChild(block);
      const originalChildren = [...block.childNodes];
      const originalCodeChildren = [...code.childNodes];

      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const translated = `실행 ${serialized.contract.entries
        .map((entry) => entry.token)
        .filter(Boolean)
        .join('')}.`;
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(directComment.parentNode, block);
      assert.equal(codeComment.parentNode, code);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, originalChildren);
      assert.deepEqual(code.childNodes, originalCodeChildren);
    },
  },
  {
    name: 'keeps translated title prose inside the original BDI',
    fn() {
      const { document, element, text } = createTestDocument();
      const bdi = element('bdi', text('Read this guide'));
      const heading = element('h1', bdi);
      document.body.appendChild(heading);
      const { snapshot, contract } = codec.serializeBlock(heading);
      const [label] = contract.entries;
      const outside = `${label.openToken}${label.closeToken}안내서 읽기`;
      assert.equal(codec.applyTranslatedTemplate(snapshot, outside).ok, false);
      assert.equal(bdi.textContent, 'Read this guide');
      const inside = `${label.openToken}안내서 읽기${label.closeToken}`;
      assert.equal(codec.applyTranslatedTemplate(snapshot, inside).ok, true);
      assert.equal(bdi.textContent, '안내서 읽기');
      assert.equal(codec.restoreBlock(snapshot).ok, true);
      assert.equal(bdi.textContent, 'Read this guide');
    },
  },
  {
    name: 'refuses stale title edits when the page replaces a BDI or changes its direction',
    fn() {
      for (const stage of ['apply', 'restore']) {
        for (const change of ['replace', 'direction']) {
          const { document, element, text } = createTestDocument();
          const bdi = element('bdi', text('Read this guide'));
          bdi.setAttribute('dir', 'rtl');
          const heading = element('h1', bdi);
          document.body.appendChild(heading);
          const { snapshot, template } = codec.serializeBlock(heading);
          const apply = () => codec.applyTranslatedTemplate(snapshot, template.replace('Read this guide', '안내서 읽기'));
          if (stage === 'restore') assert.equal(apply().ok, true);
          const before = bdi.textContent;
          const current = change === 'replace' ? element('bdi', text(before)) : bdi;
          current.setAttribute('dir', change === 'replace' ? 'rtl' : 'ltr');
          if (current !== bdi) heading.replaceChildren(current);
          const result = stage === 'apply' ? apply() : codec.restoreBlock(snapshot);
          assert.equal(result.ok, false, `${stage} after ${change}`);
          assert.equal(heading.childNodes[0], current);
          assert.equal(current.textContent, before);
        }
      }
    },
  },
  {
    name: 'preserves text-free image and SVG decorations but rejects hidden prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const image = element('img');
      image.setAttribute('alt', '');
      const heading = element('h1', image, text('Title'));
      const icon = element('svg', element('path'));
      icon.setAttribute('aria-hidden', 'true');
      const paragraph = element('p', icon, text('Privacy'));
      document.body.appendChild(heading);
      document.body.appendChild(paragraph);

      for (const [block, decoration] of [
        [heading, image],
        [paragraph, icon],
      ]) {
        const originalChildren = [...block.childNodes];
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        const atom = serialized.contract.entries.find(
          (entry) => entry.kind === 'atom'
        );
        assert.ok(atom);
        const translatedTemplate = `${atom.token} 번역`;
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
        assert.equal(decoration.parentNode, block);
        assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
        assert.deepEqual(block.childNodes, originalChildren);
      }

      const hidden = element('span', text('Hidden prose'));
      hidden.setAttribute('aria-hidden', 'true');
      const unsafe = element('p', text('Visible prose'), hidden);
      document.body.appendChild(unsafe);
      assert.deepEqual(
        codec.serializeBlock(unsafe),
        unsupportedBlock('hidden_content', 'SPAN')
      );
    },
  },
  {
    name: 'preserves aria-hidden symbol decorations through apply and restore',
    fn() {
      for (const symbol of ['·', '→', '|']) {
        const { document, element, text } = createTestDocument();
        const decoration = element('span', text(symbol));
        decoration.setAttribute('aria-hidden', 'true');
        const link = element('a', text('Installing on Windows?'));
        link.setAttribute('href', '/installing-mise.html#windows');
        const block = element('p', text(' macOS & Linux '), decoration, link);
        document.body.appendChild(block);
        const originalChildren = [...block.childNodes];
        const originalDecorationChildren = [...decoration.childNodes];

        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true, JSON.stringify(serialized.localRejection));
        const atom = serialized.contract.entries.find((entry) => entry.kind === 'atom');
        assert.ok(atom);
        assert.equal(serialized.template.includes(symbol), false);
        const translated = serialized.template
          .replace('macOS & Linux', '맥OS 및 리눅스')
          .replace('Installing on Windows?', '윈도에 설치하시나요?');
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
        assert.equal(block.childNodes[1], decoration);
        assert.equal(block.childNodes[2], link);
        assert.deepEqual(decoration.childNodes, originalDecorationChildren);
        assert.equal(decoration.textContent, symbol);
        assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
        assert.deepEqual(block.childNodes, originalChildren);
        assert.deepEqual(decoration.childNodes, originalDecorationChildren);
        assert.equal(block.textContent, ` macOS & Linux ${symbol}Installing on Windows?`);
      }
    },
  },
  {
    name: 'rejects aria-hidden letters and numbers as hidden content',
    fn() {
      for (const label of ['New', 'v2', '한', '字', '٢', 'Ⅷ', '· New']) {
        const { document, element, text } = createTestDocument();
        const hidden = element('span', text(label));
        hidden.setAttribute('aria-hidden', 'true');
        const block = element('p', text('Visible prose '), hidden);
        document.body.appendChild(block);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'SPAN'));
      }
    },
  },
  {
    name: 'rejects aria-hidden symbols with accessible or interactive semantics',
    fn() {
      for (const [name, value] of [
        ['role', 'none'], ['tabindex', '-1'], ['aria-label', 'Separator'],
        ['aria-label', ''], ['aria-hidden', 'false'], ['title', 'Separator'], ['onclick', 'openMenu()'],
      ]) {
        const { document, element, text } = createTestDocument();
        const decoration = element('span', text('·'));
        decoration.setAttribute('aria-hidden', 'true');
        decoration.setAttribute(name, value);
        const block = element('p', text('Visible prose '), decoration);
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        if (name === 'aria-hidden') {
          assert.equal(serialized.ok, true);
          assert.equal(serialized.contract.entries.some((entry) => entry.kind === 'atom'), false);
        } else {
          assert.deepEqual(serialized, unsupportedBlock('hidden_content', 'SPAN'));
        }
      }
    },
  },
  {
    name: 'rejects symbol decorations hidden by layout or containing unsupported structure',
    fn() {
      for (const configure of [
        (node) => node.setAttribute('hidden', ''),
        (node) => { node.computedStyle = { display: 'none' }; },
        (node, element) => node.appendChild(element('my-decoration')),
        (node, element) => node.appendChild(element('p')),
      ]) {
        const { document, element, text } = createTestDocument();
        const decoration = element('span', text('·'));
        decoration.setAttribute('aria-hidden', 'true');
        configure(decoration, element);
        const block = element('p', text('Visible prose '), decoration);
        document.body.appendChild(block);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'SPAN'));
      }
    },
  },
  {
    name: 'rejects symbol-bearing SVG decorations hidden by layout',
    fn() {
      for (const configure of [
        (node) => node.setAttribute('hidden', ''),
        (node) => { node.computedStyle = { display: 'none' }; },
        (node) => node.childNodes[0].setAttribute('hidden', ''),
      ]) {
        const { document, element, text } = createTestDocument();
        const decoration = element('svg', element('text', text('·')));
        decoration.setAttribute('aria-hidden', 'true');
        configure(decoration);
        const block = element('p', text('Visible prose '), decoration);
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, false);
        assert.deepEqual(serialized.localRejection, { reason: 'hidden_content', tag: 'SVG' });
      }
    },
  },
  {
    name: 'leaves prose alone when an SVG descendant is replaced or gains an action',
    fn() {
      for (const stage of ['apply', 'restore']) {
        for (const change of ['replace', 'xlink:href', 'accesskey']) {
          const { document, element, text } = createTestDocument();
          const path = element('path');
          const icon = element('svg', path);
          const block = element('p', text('Read this guide'), icon);
          document.body.appendChild(block);
          const { snapshot, template } = codec.serializeBlock(block);
          const apply = () => codec.applyTranslatedTemplate(snapshot, template.replace('Read this guide', '안내서 읽기'));
          if (stage === 'restore') assert.equal(apply().ok, true);
          const before = block.textContent;
          if (change === 'replace') icon.replaceChildren(element('path'));
          else path.setAttribute(change, change === 'accesskey' ? 'a' : '#target');
          const current = icon.childNodes[0];
          const result = stage === 'apply' ? apply() : codec.restoreBlock(snapshot);
          assert.equal(result.ok, false, `${stage} after ${change}`);
          assert.equal(icon.childNodes[0], current);
          assert.equal(block.textContent, before);
        }
      }
    },
  },
  {
    name: 'rejects image and SVG nodes that are not inert',
    fn() {
      for (const makeDecoration of [
        ({ element }) => {
          const image = element('img');
          image.setAttribute('alt', 'Architecture diagram');
          return image;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('aria-label', 'Open menu');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('aria-hidden', 'false');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('tabindex', '0');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('tabindex', '-1');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('focusable', 'true');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('focusable', 'false');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('aria-valuetext', 'Half');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('onclick', 'openMenu()');
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.onclick = () => {};
          return icon;
        },
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('role', 'link');
          return icon;
        },
        ...['img', 'presentation', 'none', 'generic'].map((role) =>
          ({ element }) => {
            const icon = element('svg', element('path'));
            icon.setAttribute('role', role);
            return icon;
          }
        ),
        ({ element }) => {
          const icon = element('svg', element('path'));
          icon.setAttribute('onkeydown', 'openMenu()');
          return icon;
        },
        ({ element }) => {
          const editable = element('span');
          editable.setAttribute('contenteditable', 'true');
          return element('svg', editable);
        },
      ]) {
        const { document, element, text } = createTestDocument();
        const block = element(
          'p',
          makeDecoration({ element }),
          text('Visible prose')
        );
        document.body.appendChild(block);
        assertReaderFacingUnsupported(codec.serializeBlock(block));
      }
    },
  },
  {
    name: 'preserves linked account identifiers through reordering and exact restoration',
    fn() {
      const { document, element, text } = createTestDocument();
      const account = element('a', element('span', text('@dev_1-name')));
      account.setAttribute('href', 'https://example.org/dev_1-name');
      const title = element('a', text('release notes'));
      title.setAttribute('href', '/releases');
      const block = element('p', text('Thanks '), account, text('. Read the '), title, text('.'));
      document.body.appendChild(block);
      const children = [...block.childNodes];
      const labelNode = account.childNodes[0].childNodes[0];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.deepEqual(serialized.atoms.map(({ label }) => label), ['@dev_1-name']);
      const wrapper = serialized.contract.entries.find((entry) => entry.kind === 'wrapper');
      const translated = `${wrapper.openToken}릴리스 노트${wrapper.closeToken}를 읽으세요. ${serialized.atoms[0].token}님 감사합니다.`;
      assert.equal(inlineTemplate.validateTranslatedTemplate(translated, serialized.contract).ok, true);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(block.textContent, '릴리스 노트를 읽으세요. @dev_1-name님 감사합니다.');
      assert.equal(account.getAttribute('href'), 'https://example.org/dev_1-name');
      assert.equal(account.childNodes[0].childNodes[0], labelNode);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, children);
      assert.equal(block.textContent, 'Thanks @dev_1-name. Read the release notes.');
      assert.equal(account.childNodes[0].childNodes[0], labelNode);
    },
  },
  {
    name: 'keeps display names and account descriptions translatable',
    fn() {
      for (const label of ['Alice Smith', '@alice profile', 'Contact @alice', '@', '@-']) {
        const { document, element, text } = createTestDocument();
        const link = element('a', text(label));
        link.setAttribute('href', 'https://example.org/alice');
        const block = element('p', link);
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        assert.equal(serialized.atoms.length, 0, label);
        const [wrapper] = serialized.contract.entries;
        assert.equal(inlineTemplate.validateTranslatedTemplate(
          `${wrapper.openToken}사용자 소개${wrapper.closeToken}`, serialized.contract
        ).ok, true, label);
      }
    },
  },
  {
    name: 'classifies protected technical link labels conservatively',
    fn() {
      assert.equal(codec.isProtectedAtomicLinkLabel('GPT-5.5'), true);
      assert.equal(codec.isProtectedAtomicLinkLabel('Responses API'), true);
      assert.equal(codec.isProtectedAtomicLinkLabel('Codex CLI'), true);
      assert.equal(codec.isProtectedAtomicLinkLabel('ChatGPT'), true);
      assert.equal(codec.isProtectedAtomicLinkLabel('API reference'), false);
      assert.equal(codec.isProtectedAtomicLinkLabel('learn more'), false);
      assert.equal(codec.isProtectedAtomicLinkLabel('Read 2 examples'), false);
      assert.equal(codec.isProtectedAtomicLinkLabel('Version 5 overview'), false);
      assert.equal(codec.isProtectedAtomicLinkLabel('Model o3'), true);
    },
  },
  {
    name: 'preserves Source Syntax while allowing linguistic slash prose to translate',
    fn() {
      const { document, element, text } = createTestDocument();
      const repositoryLink = element('a', text('mattpocock/skills'));
      repositoryLink.setAttribute(
        'href',
        'https://github.com/mattpocock/skills'
      );
      const repository = element('dd', repositoryLink);
      document.body.appendChild(repository);
      const serialized = codec.serializeBlock(repository);
      assert.equal(serialized.ok, true);
      const link = serialized.contract.entries.find(
        (entry) => entry.tagName === 'A'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${link.openToken}저장소 mattpocock/skills${link.closeToken}`,
          serialized.contract
        ).ok,
        true
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${link.openToken}mattpocock/skills는 저장소${link.closeToken}`,
          serialized.contract
        ).ok,
        true
      );
      assert.deepEqual(
        inlineTemplate.validateTranslatedTemplate(
          `${link.openToken}저장소 other/project${link.closeToken}`,
          serialized.contract
        ),
        { ok: false, errorCode: 'source_syntax_changed' }
      );

      for (const [source, changedValues] of [
        [
          '/usr/local/bin',
          ['usr/local/bin', '/usr/local/bin-old', '/usr/local/bin/extra'],
        ],
        ['./docs/guide.md', ['docs/guide.md']],
        ['문서/안내.md', ['docs/guide.md']],
        ['README.md', ['README.txt', 'README.md-old']],
      ]) {
        const syntax = element('p', text(source));
        document.body.appendChild(syntax);
        const syntaxRecord = codec.serializeBlock(syntax);
        assert.equal(syntaxRecord.ok, true);
        for (const changed of changedValues) {
          assert.deepEqual(
            inlineTemplate.validateTranslatedTemplate(
              changed,
              syntaxRecord.contract
            ),
            { ok: false, errorCode: 'source_syntax_changed' },
            `${source} -> ${changed}`
          );
        }
      }

      const punctuatedPath = element('p', text('Run /usr/local/bin.'));
      document.body.appendChild(punctuatedPath);
      const punctuatedRecord = codec.serializeBlock(punctuatedPath);
      assert.equal(punctuatedRecord.ok, true);
      assert.deepEqual(punctuatedRecord.contract.sourceSyntax, [
        { value: '/usr/local/bin', count: 1 },
      ]);

      for (const source of LINGUISTIC_SLASH_PROSE) {
        const prose = element('p', text(`Choose ${source}.`));
        document.body.appendChild(prose);
        const proseRecord = codec.serializeBlock(prose);
        assert.equal(proseRecord.ok, true);
        assert.equal(
          inlineTemplate.validateTranslatedTemplate(
            '하나를 선택하세요.',
            proseRecord.contract
          ).ok,
          true,
          source
        );
      }
    },
  },
  {
    name: 'serializes the reported reasoning sentence as one protected template',
    fn() {
      const { block, strong, link, serialized: result } = createReasoningFixture();

      assert.equal(result.ok, true);
      assert.match(result.template, /OPEN/);
      assert.match(result.template, /Reasoning models/);
      assert.match(result.template, /CLOSE/);
      assert.match(result.template, / like /);
      assert.match(result.template, /ATOM/);
      assert.match(result.template, / use internal reasoning tokens\./);
      assert.equal(result.template.includes('GPT-5.5'), false);
      assert.deepEqual(result.atoms, [
        {
          token: result.contract.entries.find((entry) => entry.kind === 'atom')
            .token,
          kind: 'protected-link',
          label: 'GPT-5.5',
          preserveText: true,
        },
      ]);
      assert.equal(result.snapshot.blockElement, block);
      assert.equal(result.snapshot.entries.get('W1').node, strong);
      assert.equal(result.snapshot.entries.get('A1').node, link);
    },
  },
  {
    name: 'accepts grammatical sibling token reordering',
    fn() {
      const { serialized } = createReasoningFixture();
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translated = `${atom.token}와 같은 ${wrapper.openToken}추론 모델${wrapper.closeToken}은 내부 추론 토큰을 사용합니다.`;

      const result = inlineTemplate.validateTranslatedTemplate(
        translated,
        serialized.contract
      );

      assert.equal(result.ok, true);
      assert.equal(result.tree.children[0].id, atom.id);
      assert.equal(result.tree.children[1].type, 'text');
      assert.equal(result.tree.children[2].id, wrapper.id);
    },
  },
  {
    name: 'rejects missing duplicate unknown and unbalanced tokens',
    fn() {
      const { serialized } = createReasoningFixture();
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );

      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          serialized.template.replace(atom.token, ''),
          serialized.contract
        ).errorCode,
        'token_missing'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${serialized.template}${atom.token}`,
          serialized.contract
        ).errorCode,
        'token_duplicate'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          serialized.template.replace(
            atom.token,
            `⟦${serialized.contract.namespace}:ATOM:A999⟧`
          ),
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${serialized.template}⟦${serialized.contract.namespace}:BOGUS:X1⟧`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          serialized.template
            .replace(wrapper.openToken, '')
            .replace(wrapper.closeToken, `${wrapper.closeToken}${wrapper.openToken}`),
          serialized.contract
        ).errorCode,
        'token_nesting_invalid'
      );
    },
  },
  {
    name: 'applies an answer that dropped a whole emphasis pair and restores it',
    fn() {
      const { document, element, text } = createTestDocument();
      const em = element('em', text('what'));
      const block = element(
        'p',
        text("Docker Sandbox doesn't restrict "),
        em,
        text(' commands Claude can run.')
      );
      document.body.appendChild(block);
      const originalChildren = [...block.childNodes];
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const translated = 'Docker Sandbox는 Claude가 실행할 수 있는 명령을 제한하지 않습니다.';

      const validated = inlineTemplate.validateTranslatedTemplate(translated, serialized.contract);
      assert.equal(validated.ok, true);
      assert.deepEqual(validated.droppedWrappers, ['W1']);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(block.textContent, translated);
      assert.equal(em.parentNode, null);
      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.deepEqual(block.childNodes, originalChildren);
      assert.equal(em.textContent, 'what');
    },
  },
  {
    name: 'still requires links, icons, half-dropped pairs, and emphasis around other tokens',
    fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('Sandbox'));
      link.setAttribute('href', '/ai-coding-dictionary/sandbox');
      const em = element('em', text('what'));
      const strong = element('strong', text('run '), element('code', text('git push')));
      const icon = element('i');
      icon.setAttribute('class', 'fa fa-check');
      const block = element('p', icon, text('Docker '), link, text(' limits '), em, text(' you '), strong, text('.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const byTag = (tag) => serialized.contract.entries.find((entry) => entry.tagName === tag);
      const without = (...tokens) =>
        tokens.reduce((value, token) => value.split(token).join(''), serialized.template);
      const validate = (value) => inlineTemplate.validateTranslatedTemplate(value, serialized.contract);

      assert.equal(validate(without(byTag('A').openToken, byTag('A').closeToken)).errorCode, 'token_missing');
      assert.equal(validate(without(byTag('EM').closeToken)).errorCode, 'token_missing');
      assert.equal(
        validate(without(byTag('STRONG').openToken, byTag('STRONG').closeToken, byTag('CODE').token)).errorCode,
        'token_missing'
      );
      assert.equal(validate(without(byTag('I').openToken, byTag('I').closeToken)).errorCode, 'token_missing');
      assert.deepEqual(validate(without(byTag('EM').openToken, byTag('EM').closeToken)).droppedWrappers, [byTag('EM').id]);
    },
  },
  {
    name: 'rejects unterminated active and injected foreign tokens',
    fn() {
      const { serialized } = createReasoningFixture();

      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${serialized.template}⟦${serialized.contract.namespace}:ATOM:A999`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${serialized.template}⟦FORGED:ATOM:X1⟧`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${serialized.template}⟦FORGED:ATOM:X1`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
    },
  },
  {
    name: 'allows token-shaped literals that were present in source text',
    fn() {
      const { document, element, text } = createTestDocument();
      const literal = 'Literal ⟦FORGED:ATOM:X1⟧ remains text.';
      const block = element('p', text(literal));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);

      assert.equal(serialized.ok, true);
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(literal, serialized.contract).ok,
        true
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${literal} ⟦FORGED:ATOM:X1⟧`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
    },
  },
  {
    name: 'allows only source-owned unterminated token-shaped literals',
    fn() {
      const { document, element, text } = createTestDocument();
      const literal = 'Literal ⟦FORGED:ATOM:X1 remains text.';
      const block = element('p', text(literal));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);

      assert.equal(serialized.ok, true);
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(literal, serialized.contract).ok,
        true
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${literal} ⟦FORGED:ATOM:X1 remains text.`,
          serialized.contract
        ).errorCode,
        'token_unknown'
      );
    },
  },
  {
    name: 'rejects moving a nested wrapper outside its original parent',
    fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('documentation guide'));
      const strong = element('strong', text('Read the '), link);
      const block = element('p', strong, text(' before continuing.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      const outer = serialized.contract.entries.find(
        (entry) => entry.parentId === 'ROOT' && entry.kind === 'wrapper'
      );
      const inner = serialized.contract.entries.find(
        (entry) => entry.parentId === outer.id
      );
      const translated = `${outer.openToken}문서를 읽으세요${outer.closeToken}${inner.openToken}가이드${inner.closeToken}`;

      assert.equal(
        inlineTemplate.validateTranslatedTemplate(translated, serialized.contract)
          .errorCode,
        'token_parent_changed'
      );
    },
  },
  {
    name: 'rejects translated templates beyond the record output budget',
    fn() {
      const { serialized } = createReasoningFixture();
      const translated = `${serialized.template}${'x'.repeat(
        serialized.contract.maxOutputChars
      )}`;

      assert.equal(
        inlineTemplate.validateTranslatedTemplate(translated, serialized.contract)
          .errorCode,
        'output_too_long'
      );
    },
  },
  {
    name: 'rejects empty translated content outside protected tokens',
    fn() {
      const { document, element, text } = createTestDocument();
      const plainBlock = element('p', text('Translate this paragraph.'));
      document.body.appendChild(plainBlock);
      const plain = codec.serializeBlock(plainBlock);
      const { serialized } = createReasoningFixture();
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );

      assert.equal(
        inlineTemplate.validateTranslatedTemplate('', plain.contract).errorCode,
        'output_parse_failed'
      );
      assert.equal(
        inlineTemplate.validateTranslatedTemplate(
          `${atom.token}${wrapper.openToken}${wrapper.closeToken}`,
          serialized.contract
        ).errorCode,
        'output_parse_failed'
      );
    },
  },
  {
    name: 'reorders existing elements and restores the exact original node graph',
    fn() {
      const { block, strong, link, serialized } = createReasoningFixture();
      const originalBlockChildren = [...block.childNodes];
      const originalStrongChildren = [...strong.childNodes];
      const originalLinkChildren = [...link.childNodes];
      const listenerIdentity = {};
      link.listenerIdentity = listenerIdentity;
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translated = `${atom.token}와 같은 ${wrapper.openToken}추론 모델${wrapper.closeToken}은 내부 추론 토큰을 사용합니다.`;

      const applied = codec.applyTranslatedTemplate(serialized.snapshot, translated);

      assert.equal(applied.ok, true);
      assert.equal(block.childNodes[0], link);
      assert.equal(block.childNodes[2], strong);
      assert.equal(link.textContent, 'GPT-5.5');
      assert.equal(strong.textContent, '추론 모델');
      assert.equal(link.getAttribute('href'), '/api/docs/models/gpt-5.5');
      assert.equal(link.listenerIdentity, listenerIdentity);

      const restored = codec.restoreBlock(serialized.snapshot);

      assert.equal(restored.ok, true);
      assert.deepEqual(block.childNodes, originalBlockChildren);
      assert.deepEqual(strong.childNodes, originalStrongChildren);
      assert.deepEqual(link.childNodes, originalLinkChildren);
      assert.equal(block.textContent, 'Reasoning models like GPT-5.5 use internal reasoning tokens.');
    },
  },
  {
    name: 'rejects page-owned replacements made while translated nodes are prepared',
    fn() {
      const { document, block, link, serialized } = createReasoningFixture();
      const pageOwnedText = document.createTextNode('GPT-5.5');
      const originalChildren = [...block.childNodes];
      const createTextNode = document.createTextNode;
      let mutated = false;
      document.createTextNode = function (value) {
        if (!mutated) {
          mutated = true;
          link.replaceChildren(pageOwnedText);
        }
        return createTextNode.call(this, value);
      };
      let applied;
      try {
        applied = codec.applyTranslatedTemplate(serialized.snapshot, serialized.template);
      } finally {
        document.createTextNode = createTextNode;
      }
      assert.deepEqual(applied, { ok: false, errorCode: 'block_changed' });
      assert.equal(link.childNodes[0], pageOwnedText);
      assert.deepEqual(block.childNodes, originalChildren);
      assert.equal(block.textContent, 'Reasoning models like GPT-5.5 use internal reasoning tokens.');
    },
  },
  {
    name: 'rolls back the original graph when synchronous application fails',
    fn() {
      const { block, strong, serialized } = createReasoningFixture();
      const originalBlockChildren = [...block.childNodes];
      const originalStrongChildren = [...strong.childNodes];
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translatedTemplate = `${atom.token} ${wrapper.openToken}번역${wrapper.closeToken}`;
      block.throwOnNextReplace = true;

      const applied = codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate);

      assert.deepEqual(applied, { ok: false, errorCode: 'apply_failed' });
      assert.deepEqual(block.childNodes, originalBlockChildren);
      assert.deepEqual(strong.childNodes, originalStrongChildren);
      assert.equal(block.textContent, 'Reasoning models like GPT-5.5 use internal reasoning tokens.');
    },
  },
  {
    name: 'refuses restore after equivalent text is replaced by page-owned nodes',
    fn() {
      const { document, block, serialized } = createReasoningFixture();
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translatedTemplate = `${atom.token}와 같은 ${wrapper.openToken}추론 모델${wrapper.closeToken}`;
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
      const translatedText = block.childNodes[1];
      const pageOwnedCopy = document.createTextNode(translatedText.nodeValue);
      block.childNodes.splice(1, 1, pageOwnedCopy);
      translatedText.parentNode = null;
      pageOwnedCopy.parentNode = block;

      const restored = codec.restoreBlock(serialized.snapshot);

      assert.deepEqual(restored, { ok: false, errorCode: 'block_changed' });
      assert.equal(block.childNodes[1], pageOwnedCopy);
    },
  },
  ...['reparented text', 'changed detached text', 'reparented dropped wrapper', 'changed dropped wrapper'].map(change => ({
    name: `preserves page reuse of original nodes after translation: ${change}`,
    fn() {
      const { document, element, text } = createTestDocument();
      const originalText = text('Original prose ');
      const emphasis = element('em', text('what'));
      const block = element('p', originalText, emphasis, text(' to translate.'));
      const elsewhere = element('div', text('Page content.'));
      document.body.appendChild(block);
      document.body.appendChild(elsewhere);
      const serialized = codec.serializeBlock(block);
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, '번역한 문장입니다.').ok, true);
      if (change === 'reparented text') elsewhere.appendChild(originalText);
      if (change === 'changed detached text') originalText.nodeValue = 'Page edited this detached node.';
      if (change === 'reparented dropped wrapper') elsewhere.appendChild(emphasis);
      if (change === 'changed dropped wrapper') emphasis.replaceChildren(text('Page edited emphasis.'));
      const before = {
        block: [...block.childNodes], elsewhere: [...elsewhere.childNodes],
        originalValue: originalText.nodeValue, wrapperChildren: [...emphasis.childNodes],
      };
      assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: false, errorCode: 'block_changed' });
      assert.deepEqual(block.childNodes, before.block);
      assert.deepEqual(elsewhere.childNodes, before.elsewhere);
      assert.equal(originalText.nodeValue, before.originalValue);
      assert.deepEqual(emphasis.childNodes, before.wrapperChildren);
    },
  })),
  {
    name: 'rejects equivalent page-owned replacements inside atoms before apply',
    fn() {
      const { document, link, serialized } = createReasoningFixture();
      link.replaceChildren(document.createTextNode('GPT-5.5'));

      assert.deepEqual(
        codec.applyTranslatedTemplate(serialized.snapshot, serialized.template),
        { ok: false, errorCode: 'block_changed' }
      );
    },
  },
  {
    name: 'refuses restore after equivalent page-owned replacements inside atoms',
    fn() {
      const { document, link, serialized } = createReasoningFixture();
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translatedTemplate = `${atom.token} ${wrapper.openToken}번역${wrapper.closeToken}`;
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
      const pageOwnedText = document.createTextNode('GPT-5.5');
      link.replaceChildren(pageOwnedText);

      assert.deepEqual(codec.restoreBlock(serialized.snapshot), {
        ok: false,
        errorCode: 'block_changed',
      });
      assert.equal(link.childNodes[0], pageOwnedText);
    },
  },
  {
    name: 'rejects apply and restore after classification state changes',
    fn() {
      const firstFixture = createReasoningFixture();
      const firstRecord = firstFixture.serialized;
      firstFixture.strong.hidden = true;

      assert.deepEqual(
        codec.applyTranslatedTemplate(
          firstRecord.snapshot,
          firstRecord.template
        ),
        { ok: false, errorCode: 'block_changed' }
      );

      const secondFixture = createReasoningFixture();
      const wrapper = secondFixture.serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = secondFixture.serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translatedTemplate = `${atom.token} ${wrapper.openToken}번역${wrapper.closeToken}`;
      assert.equal(
        codec.applyTranslatedTemplate(secondFixture.serialized.snapshot, translatedTemplate).ok,
        true
      );
      secondFixture.strong.setAttribute('contenteditable', 'true');

      assert.deepEqual(codec.restoreBlock(secondFixture.serialized.snapshot), {
        ok: false,
        errorCode: 'block_changed',
      });
    },
  },
  {
    name: 'detects editable ancestor changes before apply and restore',
    fn() {
      const beforeApply = createReasoningFixture();
      beforeApply.document.body.setAttribute('contenteditable', 'true');
      assert.deepEqual(
        codec.applyTranslatedTemplate(
          beforeApply.serialized.snapshot,
          beforeApply.serialized.template
        ),
        { ok: false, errorCode: 'block_changed' }
      );

      const beforeRestore = createReasoningFixture();
      const wrapper = beforeRestore.serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const atom = beforeRestore.serialized.contract.entries.find(
        (entry) => entry.kind === 'atom'
      );
      const translatedTemplate = `${atom.token} ${wrapper.openToken}번역${wrapper.closeToken}`;
      assert.equal(
        codec.applyTranslatedTemplate(beforeRestore.serialized.snapshot, translatedTemplate).ok,
        true
      );
      beforeRestore.document.body.setAttribute('contenteditable', 'true');

      assert.deepEqual(codec.restoreBlock(beforeRestore.serialized.snapshot), {
        ok: false,
        errorCode: 'block_changed',
      });
    },
  },
  {
    name: 'the test DOM inherits visibility and font size until a child sets its own',
    fn() {
      const { document, element, text } = createTestDocument();
      const inherits = element('em', text('inherits'));
      const resets = element('em', text('resets'));
      resets.computedStyle = { visibility: 'visible', fontSize: '16px' };
      const parent = element('div', element('p', inherits, resets));
      parent.computedStyle = { visibility: 'hidden', fontSize: '0px' };
      document.body.appendChild(parent);
      const read = node => {
        const { visibility, fontSize } = document.defaultView.getComputedStyle(node);
        return [visibility, fontSize];
      };
      assert.deepEqual(read(document.body), ['visible', '16px']);
      assert.deepEqual(read(inherits), ['hidden', '0px']);
      assert.deepEqual(read(resets), ['visible', '16px']);
    },
  },
  {
    name: 'judges whether an element hides its whole subtree',
    fn() {
      const style = computedStyle => node => { node.computedStyle = computedStyle; };
      for (const [label, hide, hidden] of [
        ['nothing', () => {}, false],
        ['hidden', node => node.setAttribute('hidden', ''), true],
        ['aria-hidden="true"', node => node.setAttribute('aria-hidden', 'true'), true],
        ['aria-hidden="false"', node => node.setAttribute('aria-hidden', 'false'), false],
        ['aria-hidden="TRUE"', node => node.setAttribute('aria-hidden', 'TRUE'), true],
        ['display', style({ display: 'none' }), true],
        ['opacity: 0', style({ opacity: '0' }), true],
        ['opacity: 0.01', style({ opacity: '0.01' }), false],
        ['content-visibility: hidden', style({ contentVisibility: 'hidden' }), true],
        ['content-visibility: auto', style({ contentVisibility: 'auto' }), false],
        ['visibility: hidden', style({ visibility: 'hidden' }), false],
        ['visibility: collapse', style({ visibility: 'collapse' }), false],
        ['font-size: 0', style({ fontSize: '0px' }), false],
        ...['inset(50%)', 'inset(100% 0px 0px)', 'inset(0px 40% 0px 60%)', 'inset(50% round 8px)', 'inset(50%) border-box']
          .map(clipPath => [clipPath, style({ clipPath }), true]),
        ...['none', 'inset(0px)', 'inset(0px round 8px)', 'inset(0px 5% 0px 0px)', 'inset(49%)', 'inset(500px)',
          'inset(calc(50% + 1px))', 'circle(0px at 50% 50%)', 'polygon(0px 0px)']
          .map(clipPath => [clipPath, style({ clipPath }), false]),
        ['empty inset without a box', style({ display: 'contents', clipPath: 'inset(50%)' }), false],
      ]) {
        const { document, element, text } = createTestDocument();
        const node = element('div', element('p', text('Prose.')));
        document.body.appendChild(node);
        hide(node);
        assert.equal(codec.hidesSubtree(node, codec.createStyleReader()), hidden, label);
      }
    },
  },
  {
    name: 'content-visibility hides a subtree only on the boxes where Chrome skips the contents',
    fn() {
      // Painted pixels in headless Chrome 160, compared with the same box without the style.
      const skips = ['block', 'inline-block', 'flow-root', 'list-item', 'flow-root list-item', 'inline flow-root list-item',
        'flex', 'inline-flex', 'grid', 'inline-grid', 'table-cell', 'table-caption', 'block ruby', 'math', 'block math',
        '-webkit-box', '-webkit-inline-box'];
      const paints = ['inline', 'inline list-item', 'contents', 'table', 'inline-table', 'table-row-group',
        'table-header-group', 'table-footer-group', 'table-row', 'ruby', 'ruby-text'];
      const judge = (tag, display) => {
        const { document, element, text } = createTestDocument();
        const node = element(tag, text('Prose.'));
        node.computedStyle = { display, contentVisibility: 'hidden' };
        document.body.appendChild(node);
        return codec.hidesSubtree(node, codec.createStyleReader());
      };
      for (const display of skips) assert.equal(judge('div', display), true, display);
      for (const display of paints) assert.equal(judge('div', display), false, display);
      for (const tag of ['fieldset', 'button', 'svg']) {
        for (const display of paints.filter(value => value !== 'contents')) {
          assert.equal(judge(tag, display), true, `${tag} ${display}`);
        }
      }
      for (const tag of ['fieldset', 'button']) assert.equal(judge(tag, 'contents'), false, `${tag} contents`);
      assert.equal(judge('div', 'an unmeasured display'), true);
    },
  },
  {
    name: 'visibility: collapse hides a subtree only on the table boxes Chrome leaves out',
    fn() {
      // Painted pixels in headless Chrome 160 for a child set back to visible.
      const hides = ['table-row', 'table-row-group', 'table-header-group', 'table-footer-group',
        'table-column', 'table-column-group'];
      const paints = ['block', 'inline', 'inline-block', 'contents', 'flex', 'grid', 'list-item', 'ruby',
        'table-cell', 'table-caption'];
      const judge = (display, visibility) => {
        const { document, element, text } = createTestDocument();
        const child = element('p', text('Prose.'));
        child.computedStyle = { visibility: 'visible' };
        const node = element('div', child);
        node.computedStyle = { display, visibility };
        document.body.appendChild(node);
        return codec.hidesSubtree(node, codec.createStyleReader());
      };
      for (const display of hides) assert.equal(judge(display, 'collapse'), true, display);
      for (const display of paints) assert.equal(judge(display, 'collapse'), false, display);
      for (const visibility of ['hidden', 'visible']) assert.equal(judge('table-row', visibility), false, visibility);
    },
  },
  {
    name: 'judges directly held text by its inherited visibility and font size',
    fn() {
      const reshow = { visibility: 'visible', fontSize: '16px' };
      for (const [label, computedStyle, hidden] of [
        ['visible', {}, false],
        ['visibility: hidden', { visibility: 'hidden' }, true],
        ['visibility: collapse', { visibility: 'collapse' }, true],
        ['font-size: 0', { fontSize: '0px' }, true],
        ['font-size: 0.5px', { fontSize: '0.5px' }, false],
        ['opacity: 0', { opacity: '0' }, false],
      ]) {
        const { document, element, text } = createTestDocument();
        const inherits = element('p', text('Prose.'));
        const reshown = element('p', text('Prose.'));
        reshown.computedStyle = reshow;
        const parent = element('div', inherits, reshown);
        parent.computedStyle = computedStyle;
        document.body.appendChild(parent);
        assert.equal(codec.hidesDirectText(inherits, codec.createStyleReader()), hidden, label);
        assert.equal(codec.hidesDirectText(reshown, codec.createStyleReader()), false, `${label} reset by the child`);
      }
    },
  },
  {
    name: 'prose that only reset children hold is translated and restored under a concealing element',
    fn() {
      const reshow = { visibility: 'visible', fontSize: '16px' };
      for (const concealed of [{ visibility: 'hidden' }, { visibility: 'collapse' }, { fontSize: '0px' }]) {
        for (const place of ['block', 'inline element']) {
          const label = `${JSON.stringify(concealed)} on the ${place}`;
          const { document, element, text } = createTestDocument();
          const shown = element('b', text('Shown words'));
          shown.computedStyle = reshow;
          const span = element('span', text('\n '), shown, text(' '));
          const block = place === 'block' ? element('p', span) : element('p', text('Read '), span);
          (place === 'block' ? block : span).computedStyle = concealed;
          if (place === 'block') span.computedStyle = {};
          document.body.appendChild(block);
          const original = block.textContent;
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true, label);
          const translated = serialized.template.replace('Shown words', '보이는 글');
          assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true, label);
          assert.equal(shown.textContent, '보이는 글', label);
          assert.equal(codec.matchesAppliedOwnership(serialized.snapshot), true, label);
          shown.computedStyle = {};
          assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: false, errorCode: 'restore_hidden' }, label);
          shown.computedStyle = reshow;
          assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true }, label);
          assert.equal(block.textContent, original, label);
          span.appendChild(text('hidden words'));
          assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'SPAN'), `${label} with hidden words`);
          span.replaceChildren(shown);
          shown.computedStyle = {};
          assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'B'), `${label} without the reset`);
          shown.computedStyle = reshow;
          for (const clipPath of ['circle(0px at 50% 50%)', 'inset(5px)']) {
            document.body.computedStyle = { clipPath };
            assert.deepEqual(codec.serializeBlock(block),
              unsupportedBlock('hidden_content', place === 'block' ? 'P' : 'SPAN'), `${label} in ${clipPath}`);
          }
        }
      }
      for (const [computedStyle, ok] of [[{ visibility: 'hidden' }, false], [{ fontSize: '0px' }, true]]) {
        const { document, element, text } = createTestDocument();
        const holder = element('span', element('img'));
        holder.computedStyle = computedStyle;
        const block = element('p', text('Prose beside an image '), holder);
        document.body.appendChild(block);
        assert.equal(codec.serializeBlock(block).ok, ok, `${JSON.stringify(computedStyle)} without text`);
      }
    },
  },
  {
    name: 'content kept as one unit never carries hidden text past a reset child',
    fn() {
      const hidden = { visibility: 'hidden' };
      const reshow = { visibility: 'visible' };
      const units = {
        code: ({ element }, ...children) => [element('code', ...children)],
        button: ({ element }, ...children) => {
          const button = element('button', ...children);
          button.setAttribute('type', 'button');
          return [button];
        },
        'protected link': ({ element }, ...children) => {
          const link = element('a', ...children);
          link.setAttribute('href', '/api');
          return [link];
        },
        'responsive label': ({ element, text }, ...children) => {
          const visible = element('span', ...children);
          visible.setAttribute('class', 'min-[901px]:hidden');
          const alternative = element('span', text('Longer label'));
          alternative.setAttribute('class', 'hidden min-[901px]:inline');
          alternative.computedStyle = { display: 'none' };
          return [visible, element('span', visible, alternative)];
        },
        'whole-cell wrapper': ({ element }, ...children) => [element('div', ...children)],
      };
      for (const [name, create] of Object.entries(units)) {
        const build = (words, styles) => {
          const fixture = createTestDocument();
          const { document, element, text } = fixture;
          const [first, second] = [element('span', text('GPT-5.5')), element('span', text('GPT-4.1'))];
          const [unit, outer = unit] = create(fixture, first, second, ...words.map(word => text(word)));
          unit.computedStyle = hidden;
          [first, second].forEach((node, index) => { node.computedStyle = styles[index]; });
          const block = name === 'whole-cell wrapper' ? element('td', outer) : element('p', text('Prose about '), outer);
          document.body.appendChild(block);
          return codec.serializeBlock(block);
        };
        assert.equal(build([], [reshow, reshow]).ok, true, `${name} with only reset text`);
        assertReaderFacingUnsupported(build([], [reshow, {}]));
        assertReaderFacingUnsupported(build(['hidden words'], [reshow, reshow]));
      }
      const skill = createPrydwenSkillFixture();
      skill.first.node.computedStyle = hidden;
      assertReaderFacingUnsupported(codec.serializeBlock(skill.block));
      skill.first.label.computedStyle = skill.first.image.computedStyle = reshow;
      assertReaderFacingUnsupported(codec.serializeBlock(skill.block));
      const { document, element, text } = createTestDocument();
      const symbol = element('b', text('·'));
      const decoration = element('span', symbol);
      decoration.setAttribute('aria-hidden', 'true');
      decoration.computedStyle = hidden;
      const block = element('p', text('Visible prose '), decoration);
      document.body.appendChild(block);
      assertReaderFacingUnsupported(codec.serializeBlock(block));
      symbol.computedStyle = reshow;
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      assert.equal(serialized.template.includes('·'), false);
    },
  },
  {
    name: 'hiding content kept as one unit defers Original text until it shows again',
    fn() {
      for (const [tag, href] of [['code'], ['a', '/api']]) {
        for (const place of ['unit', 'block']) {
          for (const concealed of [{ visibility: 'hidden' }, { visibility: 'collapse' }, { fontSize: '0px' }]) {
            const label = `${JSON.stringify(concealed)} on the ${place} with ${tag}`;
            const { document, element, text } = createTestDocument();
            const unit = element(tag, element('span', text('GPT-5.5')));
            if (href) unit.setAttribute('href', href);
            const block = element('p', element('em', text('Read')), text(' '), unit);
            document.body.appendChild(block);
            const serialized = codec.serializeBlock(block);
            assert.equal(serialized.ok, true, label);
            const translated = serialized.template.replace('Read', '읽기');
            assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true, label);
            const target = place === 'unit' ? unit : block;
            target.computedStyle = concealed;
            assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: false, errorCode: 'restore_hidden' }, label);
            target.computedStyle = {};
            assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true }, label);
            assert.equal(block.textContent, 'Read GPT-5.5', label);
          }
        }
      }
    },
  },
  {
    name: 'a dropped emphasis that empties a concealing element is refused and the original kept',
    fn() {
      for (const nested of [false, true]) {
        const { document, element, text } = createTestDocument();
        const shown = element('em', text('these instructions'));
        shown.computedStyle = { visibility: 'visible' };
        const concealing = element('span', nested ? element('b', shown) : shown);
        concealing.computedStyle = { visibility: 'hidden' };
        const block = element('p', text('Read '), concealing);
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        const emphasis = serialized.template.match(/⟦[^⟧]*⟧these instructions⟦[^⟧]*⟧/);
        assert.ok(emphasis, serialized.template);
        const translated = serialized.template.replace(emphasis[0], '').replace('Read ', '이 안내를 읽으세요 ');
        assert.deepEqual(codec.applyTranslatedTemplate(serialized.snapshot, translated),
          { ok: false, errorCode: 'apply_failed' }, translated);
        assert.equal(block.textContent, 'Read these instructions');
        assert.equal(codec.serializeBlock(block).ok, true);
      }
    },
  },
  {
    name: 'a translation that would land in a concealing element is refused and the original kept',
    fn() {
      const reshow = { visibility: 'visible', fontSize: '16px' };
      for (const concealed of [{ visibility: 'hidden' }, { fontSize: '0px' }]) {
        const { document, element, text } = createTestDocument();
        const shown = element('em', text('Only this shows'));
        shown.computedStyle = reshow;
        const block = element('p', shown);
        block.computedStyle = concealed;
        document.body.appendChild(block);
        for (const move of [
          template => `앞말 ${template}`,
          () => '강조를 뺀 번역',
        ]) {
          const serialized = codec.serializeBlock(block);
          const translated = move(serialized.template);
          assert.deepEqual(codec.applyTranslatedTemplate(serialized.snapshot, translated),
            { ok: false, errorCode: 'apply_failed' }, translated);
          assert.equal(block.childNodes[0], shown);
          assert.equal(block.textContent, 'Only this shows');
        }
      }
      const { document, element, text } = createTestDocument();
      const shown = element('b', text('shown words'));
      shown.computedStyle = reshow;
      const span = element('span', shown);
      span.computedStyle = { visibility: 'hidden' };
      const block = element('p', text('Read the '), span);
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      const emptied = serialized.template.replace('shown words', '').replace('Read the', '보이는 글을 읽으세요');
      assert.deepEqual(codec.applyTranslatedTemplate(serialized.snapshot, emptied), { ok: false, errorCode: 'apply_failed' });
      assert.equal(block.textContent, 'Read the shown words');
    },
  },
  {
    name: 'visibility judgments read a style only when needed and share it through the reader',
    fn() {
      const { document, element, text } = createTestDocument();
      const node = element('p', text('Prose.'));
      document.body.appendChild(node);
      const getComputedStyle = document.defaultView.getComputedStyle;
      let reads = 0;
      document.defaultView.getComputedStyle = target => { reads += 1; return getComputedStyle(target); };
      const readStyle = codec.createStyleReader();
      assert.equal(codec.hidesSubtree(node, readStyle), false);
      assert.equal(codec.hidesDirectText(node, readStyle), false);
      assert.equal(reads, 1);
      node.hidden = true;
      assert.equal(codec.hidesSubtree(node, codec.createStyleReader()), true);
      assert.equal(reads, 1);
    },
  },
  {
    name: 'judges editing by the nearest declaration and keeps islands inside their editor',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Published reference text.'));
      const island = element('div', block);
      const editor = element('div', island);
      const root = element('div', editor);
      document.body.appendChild(root);
      assert.deepEqual([codec.isEffectivelyEditable(block), codec.isInsideEditor(block, root)], [false, false]);
      for (const value of ['true', '', 'plaintext-only']) {
        editor.setAttribute('contenteditable', value);
        assert.deepEqual([codec.isEffectivelyEditable(block), codec.isInsideEditor(block, root)], [true, true], value);
        assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('editable_content', 'P'), value);
      }
      island.setAttribute('contenteditable', 'FALSE');
      assert.equal(codec.isEffectivelyEditable(block), false);
      assert.equal(codec.serializeBlock(block).ok, true);
      assert.equal(codec.isInsideEditor(block, root), true);
      assert.equal(codec.isInsideEditor(block, editor), true);
      assert.equal(codec.isInsideEditor(block, island), false);
      island.setAttribute('contenteditable', 'true');
      block.setAttribute('contenteditable', 'false');
      assert.equal(codec.isInsideEditor(block, block), false);
      const readOnly = element('p', text('Read-only text.'));
      const styledEditor = element('div', readOnly);
      styledEditor.isContentEditable = true;
      document.body.appendChild(styledEditor);
      assert.equal(codec.isEffectivelyEditable(styledEditor), true);
      assert.equal(codec.isEffectivelyEditable(readOnly), false);
      assert.equal(codec.isInsideEditor(readOnly, document.body), true);
    },
  },
  {
    name: 'restoration waits only for the hidden states it recognizes today',
    fn() {
      const style = computedStyle => node => { node.computedStyle = computedStyle; };
      for (const [label, hide, self, ancestor] of [
        ['hidden', node => node.setAttribute('hidden', ''), 'restore_hidden', 'restore_hidden'],
        ['aria-hidden', node => node.setAttribute('aria-hidden', 'TRUE'), 'restore_hidden', 'restore_hidden'],
        ['display', style({ display: 'none' }), 'restore_hidden', 'restore_hidden'],
        ['opacity', style({ opacity: '0' }), 'restore_hidden', 'restore_hidden'],
        ['content-visibility', style({ contentVisibility: 'hidden' }), 'restore_hidden', 'restore_hidden'],
        ['ineffective content-visibility', style({ contentVisibility: 'hidden', display: 'contents' }), 'restored', 'restored'],
        ['visibility: hidden', style({ visibility: 'hidden' }), 'restore_hidden', 'restore_hidden'],
        ['visibility: collapse', style({ visibility: 'collapse' }), 'restore_hidden', 'restore_hidden'],
        ['font-size', style({ fontSize: '0px' }), 'restore_hidden', 'restore_hidden'],
        ['empty inset', style({ clipPath: 'inset(50%)' }), 'restore_hidden', 'restore_hidden'],
        ['rounded inset', style({ clipPath: 'inset(0px round 8px)' }), 'restored', 'restored'],
        ['circle', style({ clipPath: 'circle(0px at 50% 50%)' }), 'restore_hidden', 'restored'],
      ]) {
        for (const [place, expected] of [['self', self], ['ancestor', ancestor]]) {
          const { document, block, serialized } = createReasoningFixture();
          const section = document.createElement('section');
          document.body.appendChild(section);
          section.appendChild(block);
          assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, serialized.template).ok, true);
          hide(place === 'self' ? block : section);
          const result = codec.restoreBlock(serialized.snapshot);
          assert.equal(result.ok ? 'restored' : result.errorCode, expected, `${label} on ${place}`);
        }
      }
      const { document, block, serialized } = createReasoningFixture();
      document.body.computedStyle = { visibility: 'hidden', fontSize: '0px' };
      block.computedStyle = { visibility: 'visible', fontSize: '16px' };
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, serialized.template).ok, true);
      assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true });
    },
  },
  {
    name: 'accepts a paragraph only when its computed inset certainly leaves part of its box',
    fn() {
      const serialize = (computedStyle, rect) => {
        const { document, element, text } = createTestDocument();
        const block = element('p', text('Decorated release notes.'));
        block.computedStyle = computedStyle;
        if (rect) block.rect = rect;
        document.body.appendChild(block);
        return codec.serializeBlock(block);
      };
      // The strings Chrome 160 reports for getComputedStyle().clipPath.
      for (const clipPath of [
        'none', 'inset(0px)', 'inset(0%)', 'inset(0px round 8px)', 'inset(0px round 50%)', 'inset(0px round 8px 0px / 4px)',
        'inset(0px 5% 0px 0px)', 'inset(0px 5% 0% 0px)', 'inset(0px 5%)', 'inset(0.5%)', 'inset(49%)', 'inset(5% round 8px)',
        'inset(-10%)', 'inset(-50% 0px 40%)', 'inset(0px 0% 0% 0px round 8px)',
      ]) assert.equal(serialize({ clipPath }).ok, true, clipPath);
      for (const clipPath of [
        'inset(50%)', 'inset(50% round 8px)', 'inset(100% 0px 0px)', 'inset(0px 40% 0px 60%)', 'inset(3.40282e+38%)',
        'inset(-50% 0px 120%)', 'inset(120% 0px -50%)', 'inset(0px 120% 0px -50%)', 'inset(0px -50% 0px 120%)',
        'inset(5px)', 'inset(-20px)', 'inset(16px)', 'inset(0px 5px 0px 0px)', 'inset(1e-07%)',
        'inset(calc(5% + 1px))', 'inset(min(5%, 10px))', 'inset(0px round calc(5% + 1px))',
        'inset(0px) padding-box', 'inset(5%) content-box', 'inset(5%) fill-box', 'inset(5%) view-box', 'border-box',
        'circle(0px)', 'circle(50%)', 'ellipse(0px 0px)', 'polygon(0px 0px)', 'polygon(0px 0px, 0px 0px, 0px 0px)',
        'path("M 0 0")', 'url("#x")',
      ]) assert.deepEqual(serialize({ clipPath }), unsupportedBlock('hidden_content', 'P'), clipPath);
      const pixel = { top: 20, bottom: 21, left: 10, right: 11, width: 1, height: 1 };
      assert.deepEqual(serialize({ clipPath: 'inset(0px)' }, pixel), unsupportedBlock('hidden_content', 'P'));
      assert.deepEqual(serialize({ clipPath: 'inset(0px)', clip: 'rect(0px, 0px, 0px, 0px)' }),
        unsupportedBlock('hidden_content', 'P'));
    },
  },
  {
    name: 'translates and restores a decorated paragraph but refuses any clip on its descendants',
    fn() {
      for (const clipPath of ['inset(0px round 8px)', 'inset(0px 5% 0px 0px)']) {
        const { document, element, text } = createTestDocument();
        const emphasis = element('em', text('carefully'));
        const block = element('p', text('Read this '), emphasis, text('.'));
        block.computedStyle = { clipPath };
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true, clipPath);
        const translated = serialized.template.replace('Read this', '읽으세요');
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true, clipPath);
        assert.equal(codec.matchesAppliedOwnership(serialized.snapshot), true, clipPath);
        assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true }, clipPath);
        assert.equal(block.textContent, 'Read this carefully.');
        for (const descendantClip of [clipPath, 'inset(0px)', 'inset(50%)']) {
          emphasis.computedStyle = { clipPath: descendantClip };
          assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'EM'), descendantClip);
        }
      }
      const cell = createTestDocument();
      const wrapper = cell.element('div', cell.text('Whole cell prose.'));
      const block = cell.element('td', wrapper);
      cell.document.body.appendChild(block);
      assert.equal(codec.serializeBlock(block).ok, true);
      wrapper.computedStyle = { clipPath: 'inset(0px round 8px)' };
      assert.deepEqual(codec.serializeBlock(block), unsupportedBlock('hidden_content', 'DIV'));
      const { strong, serialized } = createReasoningFixture();
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, serialized.template).ok, true);
      strong.computedStyle = { clipPath: 'inset(0px 5% 0px 0px)' };
      assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: false, errorCode: 'restore_hidden' });
      strong.computedStyle = {};
      assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true });
    },
  },
  {
    name: 'restores the original once an emptying clip on the block or an ancestor is gone',
    fn() {
      for (const place of ['self', 'ancestor']) {
        const { document, block, serialized } = createReasoningFixture();
        const original = block.textContent;
        const translated = serialized.template.replace('use internal reasoning tokens', '내부 추론 토큰을 사용합니다');
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
        const clipped = place === 'self' ? block : document.body;
        clipped.computedStyle = { clipPath: 'inset(50%)' };
        assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: false, errorCode: 'restore_hidden' }, place);
        assert.match(block.textContent, /내부 추론/, place);
        clipped.computedStyle = { clipPath: 'none' };
        assert.deepEqual(codec.restoreBlock(serialized.snapshot), { ok: true }, place);
        assert.equal(block.textContent, original, place);
      }
    },
  },
  {
    name: 'rejects CSS-hidden descendants instead of serializing hidden text',
    fn() {
      const { document, element, text } = createTestDocument();
      const hidden = element('span', text('hidden diagnostic value'));
      hidden.computedStyle = {
        display: 'none',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
      };
      const block = element(
        'p',
        text('Visible documentation text. '),
        hidden
      );
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'preserves a CSS-hidden responsive alternative label outside the model template',
    fn() {
      for (const hiddenLabel of ['short', 'long']) {
        const { document, element, text } = createTestDocument();
        const shortText = text('/implement');
        const short = element('span', shortText);
        short.setAttribute('class', 'mobile-label min-[901px]:hidden');
        const longText = text('The /implement Skill');
        const long = element('span', longText);
        long.setAttribute(
          'class',
          'desktop-label hidden min-[901px]:inline'
        );
        const hidden = hiddenLabel === 'short' ? short : long;
        const visible = hiddenLabel === 'short' ? long : short;
        hidden.computedStyle = {
          display: 'none',
          visibility: 'visible',
          opacity: '1',
          contentVisibility: 'visible',
        };
        visible.computedStyle = {
          display: 'inline',
          visibility: 'visible',
          opacity: '1',
          contentVisibility: 'visible',
        };
        const labels = element('span', short, long);
        const block = element('p', labels);
        document.body.appendChild(block);
        const originalBlockChildren = [...block.childNodes];
        const originalLabelChildren = [...labels.childNodes];
        const hiddenChildren = [...hidden.childNodes];
        const hiddenClass = hidden.getAttribute('class');

        const serialized = codec.serializeBlock(block);

        assert.equal(serialized.ok, true, hiddenLabel);
        assert.equal(serialized.template.includes(visible.textContent), true);
        assert.equal(
          serialized.template.split(hidden.textContent).length - 1,
          visible.textContent.includes(hidden.textContent) ? 1 : 0
        );
        const hiddenEntry = serialized.contract.entries.find(
          (entry) => entry.kind === 'atom' && entry.tagName === 'SPAN'
        );
        assert.ok(hiddenEntry);
        assert.equal(hiddenEntry.atomKind, 'responsive-label');
        assert.equal(serialized.atoms.find(
          (atom) => atom.token === hiddenEntry.token
        )?.preserveText, false);

        const translatedTemplate = serialized.template.replace(
          visible.textContent,
          hiddenLabel === 'short'
            ? '번역된 /implement 스킬'
            : '/implement 번역'
        );
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
        assert.equal(hidden.parentNode, labels);
        assert.equal(hidden.childNodes[0], hiddenChildren[0]);
        assert.equal(hidden.getAttribute('class'), hiddenClass);
        assert.equal(hidden.textContent, hiddenLabel === 'short'
          ? '/implement'
          : 'The /implement Skill');

        assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
        assert.deepEqual(block.childNodes, originalBlockChildren);
        assert.deepEqual(labels.childNodes, originalLabelChildren);
        assert.deepEqual(hidden.childNodes, hiddenChildren);
        assert.equal(short.childNodes[0], shortText);
        assert.equal(long.childNodes[0], longText);
      }
    },
  },
  {
    name: 'does not treat unsafe hidden prose as a responsive alternative label',
    fn() {
      const unsafeMutations = [
        ({ hidden }) => hidden.setAttribute('aria-label', 'Accessible label'),
        ({ hidden }) => hidden.setAttribute('contenteditable', 'true'),
        ({ hidden, element }) => hidden.appendChild(element('button')),
        ({ hidden, element }) => {
          const action = element('span');
          action.setAttribute('onclick', 'run()');
          hidden.appendChild(action);
        },
      ];
      for (const mutate of unsafeMutations) {
        const { document, element, text } = createTestDocument();
        const visible = element('span', text('The /implement Skill'));
        visible.setAttribute('class', 'hidden min-[901px]:inline');
        const hidden = element('span', text('/implement'));
        hidden.setAttribute('class', 'min-[901px]:hidden');
        hidden.computedStyle = {
          display: 'none',
          visibility: 'visible',
          opacity: '1',
          contentVisibility: 'visible',
        };
        mutate({ hidden, element });
        const block = element('p', element('span', hidden, visible));
        document.body.appendChild(block);

        assertReaderFacingUnsupported(codec.serializeBlock(block));
      }

      const { document, element, text } = createTestDocument();
      const hiddenProse = element('span', text('Unrelated private prose'));
      hiddenProse.computedStyle = {
        display: 'none',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
      };
      const arbitrary = element(
        'p',
        text('Visible documentation text. '),
        hiddenProse
      );
      document.body.appendChild(arbitrary);
      assertReaderFacingUnsupported(codec.serializeBlock(arbitrary));

      const pairedVisible = element('span', text('Visible label'));
      const pairedHidden = element('span', text('Unrelated private prose'));
      pairedHidden.computedStyle = {
        display: 'none',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
      };
      const arbitraryPair = element(
        'p',
        element('span', pairedHidden, pairedVisible)
      );
      document.body.appendChild(arbitraryPair);
      assertReaderFacingUnsupported(codec.serializeBlock(arbitraryPair));
    },
  },
  {
    name: 'rejects hidden descendants inside atomic code elements',
    fn() {
      const { document, element, text } = createTestDocument();
      const hidden = element('span', text('SECRET_ACCOUNT_123'));
      hidden.hidden = true;
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects aria-hidden descendants inside protected links',
    fn() {
      const { document, element, text } = createTestDocument();
      const hidden = element('span', text('SECRET'));
      hidden.setAttribute('aria-hidden', 'true');
      const link = element('a', text('GPT-5.5'), hidden);
      const block = element('p', text('Use '), link, text(' today.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects clipped accessibility-only descendants inside atoms',
    fn() {
      const { document, element, text } = createTestDocument();
      const hidden = element('span', text('SCREEN_READER_SECRET'));
      hidden.computedStyle = {
        display: 'inline',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'absolute',
        overflow: 'hidden',
        clip: 'rect(0px, 0px, 0px, 0px)',
        clipPath: 'none',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 0,
        bottom: 1,
        left: 0,
        right: 1,
        width: 1,
        height: 1,
      };
      const code = element('code', text('public-value'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects zero-area transformed descendants inside atoms',
    fn() {
      const { document, element, text } = createTestDocument();
      const hidden = element('span', text('SECRET_SCALE'));
      hidden.computedStyle = {
        display: 'inline',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(0, 0, 0, 0, 0, 0)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 20,
        left: 10,
        right: 10,
        width: 0,
        height: 0,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects transformed descendants wholly outside the viewport',
    fn() {
      const { document, element, text } = createTestDocument();
      document.defaultView.innerWidth = 500;
      document.defaultView.innerHeight = 300;
      const hidden = element('span', text('SECRET_TRANSLATE'));
      hidden.computedStyle = {
        display: 'inline',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, -10000, 0)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 44,
        left: -10000,
        right: -9900,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'serializes a block that is only scrolled out of the viewport',
    fn() {
      const { document, element, text } = createTestDocument();
      document.defaultView.innerWidth = 500;
      document.defaultView.innerHeight = 300;
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const block = element('p', text('Run '), element('code', text('npm i')), text(' now.'));
      block.rect = {
        top: 613,
        bottom: 637,
        left: 10,
        right: 300,
        width: 290,
        height: 24,
      };
      document.body.appendChild(block);

      assert.equal(codec.serializeBlock(block).ok, true);

      document.defaultView.scrollY = 2000;
      block.rect = {
        top: -1387,
        bottom: -1363,
        left: 10,
        right: 300,
        width: 290,
        height: 24,
      };

      assert.equal(codec.serializeBlock(block).ok, true);
    },
  },
  {
    name: 'rejects transformed descendants beyond the document right edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 10100,
        scrollHeight: 5000,
        offsetWidth: 1000,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_TRANSLATE_RIGHT'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, 10000, 0)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 44,
        left: 10000,
        right: 10100,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'serializes normal content inside a horizontally scrollable document',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 3000,
        scrollHeight: 5000,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const block = element('p', text('Scrollable document content.'));
      block.computedStyle = {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, 0, 0)',
        fontSize: '16px',
      };
      block.rect = {
        top: 20,
        bottom: 44,
        left: 2000,
        right: 2300,
        width: 300,
        height: 24,
      };
      document.body.appendChild(block);

      assert.equal(codec.serializeBlock(block).ok, true);

      document.defaultView.scrollX = 1720;
      block.rect = {
        top: 20,
        bottom: 44,
        left: 280,
        right: 580,
        width: 300,
        height: 24,
      };

      assert.equal(codec.serializeBlock(block).ok, true);
    },
  },
  {
    name: 'rejects individual CSS translate beyond the document right edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 10100,
        scrollHeight: 5000,
        offsetWidth: 1000,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_INDIVIDUAL_RIGHT'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'none',
        translate: '10000px',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 44,
        left: 10000,
        right: 10100,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects transformed descendants beyond the document bottom edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 1000,
        scrollHeight: 10024,
        offsetWidth: 1000,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_TRANSLATE_BOTTOM'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, 0, 10000)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 10000,
        bottom: 10024,
        left: 10,
        right: 110,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects percentage translate beyond the document right edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 10100,
        scrollHeight: 5000,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_PERCENT_RIGHT'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'none',
        translate: '10000%',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 44,
        left: 10000,
        right: 10100,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'serializes normal content inside an RTL horizontal document',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        dir: 'rtl',
        clientWidth: 1280,
        scrollWidth: 3000,
        scrollHeight: 5000,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.innerWidth = 1280;
      document.defaultView.innerHeight = 577;
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const block = element('p', text('RTL scrollable document content.'));
      block.rect = {
        top: 20,
        bottom: 44,
        left: -1720,
        right: -1499,
        width: 221,
        height: 24,
      };
      document.body.appendChild(block);

      assert.equal(codec.serializeBlock(block).ok, true);

      document.defaultView.scrollX = -1720;
      block.rect = {
        top: 20,
        bottom: 44,
        left: 0,
        right: 221,
        width: 221,
        height: 24,
      };

      assert.equal(codec.serializeBlock(block).ok, true);
    },
  },
  {
    name: 'rejects individual CSS translate beyond the document bottom edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 1000,
        scrollHeight: 10024,
        offsetWidth: 1000,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_INDIVIDUAL_BOTTOM'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'none',
        translate: '0px 10000px',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 10000,
        bottom: 10024,
        left: 10,
        right: 110,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects rightward transforms beyond an RTL document edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        dir: 'rtl',
        clientWidth: 1280,
        scrollWidth: 3000,
        scrollHeight: 5000,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.innerWidth = 1280;
      document.defaultView.innerHeight = 577;
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_RTL_TRANSLATE_RIGHT'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, 10000, 0)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 20,
        bottom: 44,
        left: 11218,
        right: 11318,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects percentage translate beyond the document bottom edge',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 1280,
        scrollHeight: 10100,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const hidden = element('span', text('SECRET_PERCENT_BOTTOM'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'none',
        translate: '0px 10000%',
        fontSize: '16px',
      };
      hidden.rect = {
        top: 10000,
        bottom: 10100,
        left: 10,
        right: 110,
        width: 100,
        height: 100,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'rejects fixed descendants outside the viewport after page scrolling',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 29984,
        scrollHeight: 29984,
        offsetWidth: 29984,
        offsetHeight: 29984,
      };
      document.defaultView.innerWidth = 1280;
      document.defaultView.innerHeight = 577;
      document.defaultView.scrollX = 20000;
      document.defaultView.scrollY = 20000;
      const hidden = element('span', text('SECRET_FIXED_TRANSLATE'));
      hidden.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'fixed',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, -10000, -10000)',
        fontSize: '16px',
      };
      hidden.rect = {
        top: -10000,
        bottom: -9976,
        left: -10000,
        right: -9900,
        width: 100,
        height: 24,
      };
      const code = element('code', text('public-'), hidden);
      const block = element('p', text('Run '), code, text(' now.'));
      document.body.appendChild(block);

      assertReaderFacingUnsupported(codec.serializeBlock(block));
    },
  },
  {
    name: 'serializes fixed content that scrolls with a transformed ancestor',
    fn() {
      const { document, element, text } = createTestDocument();
      document.documentElement = {
        scrollWidth: 1280,
        scrollHeight: 5000,
        offsetWidth: 1280,
        offsetHeight: 5000,
      };
      document.defaultView.innerWidth = 1280;
      document.defaultView.innerHeight = 577;
      document.defaultView.scrollX = 0;
      document.defaultView.scrollY = 0;
      const fixed = element('span', text('Document-positioned fixed content.'));
      fixed.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'fixed',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'none',
        fontSize: '16px',
      };
      fixed.rect = {
        top: 2000,
        bottom: 2024,
        left: 10,
        right: 300,
        width: 290,
        height: 24,
      };
      const transformedAncestor = element('code', fixed);
      transformedAncestor.computedStyle = {
        display: 'inline-block',
        visibility: 'visible',
        opacity: '1',
        contentVisibility: 'visible',
        position: 'static',
        overflow: 'visible',
        clip: 'auto',
        clipPath: 'none',
        transform: 'matrix(1, 0, 0, 1, 0, 0)',
        fontSize: '16px',
      };
      fixed.offsetParent = transformedAncestor;
      const block = element(
        'p',
        text('Read '),
        transformedAncestor,
        text(' later.')
      );
      document.body.appendChild(block);

      assert.equal(codec.serializeBlock(block).ok, true);

      document.defaultView.scrollY = 1800;
      fixed.rect = {
        top: 200,
        bottom: 224,
        left: 10,
        right: 300,
        width: 290,
        height: 24,
      };

      assert.equal(codec.serializeBlock(block).ok, true);
    },
  },
  {
    name: 'fails closed instead of overflowing on deeply nested blocks',
    fn() {
      const { document, element, text } = createTestDocument();
      let child = text('Deep article text.');
      for (let index = 0; index < 12000; index += 1) {
        child = element('span', child);
      }
      const block = element('p', child);
      document.body.appendChild(block);
      let result;

      assert.doesNotThrow(() => {
        result = codec.serializeBlock(block);
      });
      assert.deepEqual(result, unsupportedBlock('structure_limit_exceeded', 'P'));
    },
  },
  {
    name: 'fails ownership safely after a deep page rerender',
    fn() {
      const fixture = createReasoningFixture();
      let child = fixture.document.createTextNode('Reasoning models');
      for (let index = 0; index < 12000; index += 1) {
        const span = fixture.document.createElement('span');
        span.appendChild(child);
        child = span;
      }
      fixture.strong.replaceChildren(child);
      let result;

      assert.doesNotThrow(() => {
        result = codec.applyTranslatedTemplate(
          fixture.serialized.snapshot,
          fixture.serialized.template
        );
      });
      assert.deepEqual(result, {
        ok: false,
        errorCode: 'block_changed',
      });
    },
  },
  {
    name: 'serializes a disclosure summary as its own semantic block',
    fn() {
      const { document, element, text } = createTestDocument();
      const title = text('Disclosure title stays with its summary.');
      const summary = element('summary', title);
      const body = element('p', text('Body paragraph remains a separate block.'));
      const disclosure = element('details', summary, body);
      document.body.appendChild(disclosure);

      const serialized = codec.serializeBlock(summary);

      assert.equal(serialized.ok, true);
      assert.equal(
        serialized.template,
        'Disclosure title stays with its summary.'
      );
      assert.equal(codec.isSemanticBlockElement(summary), true);
      assert.equal(codec.isSemanticBlockElement(body), true);
      assert.equal(codec.isSemanticBlockElement(disclosure), false);
    },
  },
  {
    name: 'applies and restores a disclosure summary without replacing its node',
    fn() {
      const { document, element, text } = createTestDocument();
      const title = text('Original disclosure title.');
      const emphasis = element('em', text('kept'));
      const summary = element('summary', title, text(' '), emphasis);
      const body = element('p', text('Body stays outside the summary.'));
      const disclosure = element('details', summary, body);
      document.body.appendChild(disclosure);
      const serialized = codec.serializeBlock(summary);
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      const originalChildren = [...summary.childNodes];
      const originalBody = body;

      const translatedTemplate = `번역된 제목 ${wrapper.openToken}유지${wrapper.closeToken}`;
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translatedTemplate).ok, true);
      assert.equal(disclosure.childNodes[0], summary);
      assert.equal(disclosure.childNodes[1], originalBody);
      assert.equal(summary.textContent, '번역된 제목 유지');
      assert.equal(emphasis.parentNode, summary);
      assert.equal(emphasis.textContent, '유지');

      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.equal(disclosure.childNodes[0], summary);
      assert.equal(summary.textContent, 'Original disclosure title. kept');
      assert.deepEqual([...summary.childNodes], originalChildren);
      assert.equal(title.parentNode, summary);
      assert.equal(emphasis.parentNode, summary);
      assert.equal(emphasis.textContent, 'kept');
    },
  },
  {
    name: 'rejects a summary that is not a direct child of a disclosure',
    fn() {
      const { document, element, text } = createTestDocument();
      const orphan = element('summary', text('Orphan summary title.'));
      const nested = element(
        'summary',
        text('Nested summary title.')
      );
      const wrapper = element('div', nested);
      const disclosure = element(
        'details',
        wrapper,
        element('p', text('Body paragraph after a wrapped summary.'))
      );
      const enclosing = element(
        'p',
        text('Leading '),
        element('summary', text('inline summary')),
        text(' text.')
      );
      document.body.appendChild(orphan);
      document.body.appendChild(disclosure);
      document.body.appendChild(enclosing);

      assert.equal(codec.isSemanticBlockElement(orphan), false);
      assert.equal(codec.isSemanticBlockElement(nested), false);
      assertReaderFacingUnsupported(codec.serializeBlock(orphan));
      assertReaderFacingUnsupported(codec.serializeBlock(nested));
      assertReaderFacingUnsupported(codec.serializeBlock(enclosing));
    },
  },
  {
    name: 'serializes a leading wrapped disclosure summary with body prose outside its tokens',
    fn() {
      const { document, element, text } = createTestDocument();
      const title = text('Wrapped disclosure title.');
      const summary = element('summary', title);
      const leadingSpace = text('\n  ');
      const body = text(' Body prose stays outside the summary.');
      const block = element('p', leadingSpace, summary, body);
      const disclosure = element('details', block);
      document.body.appendChild(disclosure);

      const serialized = codec.serializeBlock(block);
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper' && entry.tagName === 'SUMMARY'
      );

      assert.equal(serialized.ok, true);
      assert.equal(codec.isSemanticBlockElement(block), true);
      assert.equal(codec.isSemanticBlockElement(summary), false);
      assert.equal(wrapper.placement, 'leading-root');
      assert.equal(
        serialized.template,
        `\n  ${wrapper.openToken}Wrapped disclosure title.${wrapper.closeToken} Body prose stays outside the summary.`
      );
      assert.equal(
        serialized.template.includes(
          `${wrapper.closeToken} Body prose stays outside the summary.`
        ),
        true
      );
      const cacheIdentity = JSON.parse(serialized.cacheKey);
      assert.equal(
        cacheIdentity.entries.find((entry) => entry.id === wrapper.id)
          .placement,
        'leading-root'
      );
    },
  },
  {
    name: 'keeps a movable wrapper cache identity distinct from an anchored summary',
    fn() {
      const { document, element, text } = createTestDocument();
      const emphasis = element('em', text('Movable title.'));
      const movable = element('p', emphasis, text(' Body prose.'));
      document.body.appendChild(movable);
      const movableKey = JSON.parse(codec.serializeBlock(movable).cacheKey);

      assert.equal(
        movableKey.entries.some((entry) => entry.placement),
        false
      );
    },
  },
  {
    name: 're-pins a moved wrapped summary as the first child without a repair',
    fn() {
      const { document, element, text } = createTestDocument();
      const title = text('Original wrapped title.');
      const emphasis = element('em', text('kept'));
      const summary = element('summary', title, text(' '), emphasis);
      const body = text(' Original wrapped body.');
      const block = element('p', summary, body);
      const disclosure = element('details', block);
      document.body.appendChild(disclosure);
      const serialized = codec.serializeBlock(block);
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper' && entry.tagName === 'SUMMARY'
      );
      const inner = serialized.contract.entries.find(
        (entry) => entry.parentId === wrapper.id
      );
      const originalChildren = [...block.childNodes];
      const originalSummaryChildren = [...summary.childNodes];
      const translated = `번역된 본문 ${wrapper.openToken}번역된 제목 ${inner.openToken}유지${inner.closeToken}${wrapper.closeToken}`;

      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, translated).ok, true);
      assert.equal(block.childNodes[0], summary);
      assert.equal(block.childNodes.filter((node) => node === summary).length, 1);
      assert.equal(summary.textContent, '번역된 제목 유지');
      assert.equal(emphasis.parentNode, summary);
      assert.equal(emphasis.textContent, '유지');
      assert.equal(block.textContent, '번역된 제목 유지번역된 본문 ');

      assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
      assert.equal(block.childNodes[0], summary);
      assert.deepEqual([...block.childNodes], originalChildren);
      assert.deepEqual([...summary.childNodes], originalSummaryChildren);
      assert.equal(title.parentNode, summary);
      assert.equal(emphasis.parentNode, summary);
      assert.equal(emphasis.textContent, 'kept');
      assert.equal(
        block.textContent,
        'Original wrapped title. kept Original wrapped body.'
      );
    },
  },
  {
    name: 'rejects a second, non-leading, nested, or out-of-disclosure wrapped summary',
    fn() {
      const { document, element, text } = createTestDocument();
      const second = element(
        'p',
        element('summary', text('First title.')),
        text(' body '),
        element('summary', text('Second title.'))
      );
      const nonLeading = element(
        'p',
        text('Lead-in '),
        element('summary', text('Non-leading title.')),
        text(' body.')
      );
      const nested = element(
        'p',
        element('span', element('summary', text('Nested title.'))),
        text(' Nested body.')
      );
      const outside = element(
        'p',
        element('summary', text('Outside title.')),
        text(' Outside body.')
      );
      document.body.appendChild(element('details', second));
      document.body.appendChild(element('details', nonLeading));
      document.body.appendChild(element('details', nested));
      document.body.appendChild(outside);

      assertReaderFacingUnsupported(codec.serializeBlock(second));
      assertReaderFacingUnsupported(codec.serializeBlock(nonLeading));
      assertReaderFacingUnsupported(codec.serializeBlock(nested));
      assertReaderFacingUnsupported(codec.serializeBlock(outside));
    },
  },
  {
    name: 'fails ownership safely when a wrapped disclosure mutates before apply',
    fn() {
      const { document, element, text } = createTestDocument();
      const summary = element('summary', text('Mutable wrapped title.'));
      const block = element('p', summary, text(' Mutable wrapped body.'));
      document.body.appendChild(element('details', block));
      const serialized = codec.serializeBlock(block);
      const wrapper = serialized.contract.entries.find(
        (entry) => entry.kind === 'wrapper'
      );
      block.appendChild(text(' mutated'));

      assert.deepEqual(
        codec.applyTranslatedTemplate(
          serialized.snapshot,
          `${wrapper.openToken}번역된 제목${wrapper.closeToken} 번역된 본문.`
        ),
        { ok: false, errorCode: 'block_changed' }
      );
    },
  },
  {
    name: 'still serializes existing semantic block kinds',
    fn() {
      const { document, element, text } = createTestDocument();
      const samples = [
        ['p', 'Paragraph text stays a paragraph.'],
        ['h1', 'Heading text stays a heading.'],
        ['li', 'List item text stays a list item.'],
        ['blockquote', 'Quotation text stays a quotation.'],
        ['figcaption', 'Caption text stays a caption.'],
        ['dt', 'Term text stays a term.'],
        ['dd', 'Definition text stays a definition.'],
        ['th', 'Table heading cell stays a table cell.'],
        ['td', 'Table cell text stays a table cell.'],
      ];

      for (const [tagName, value] of samples) {
        const block = element(tagName, text(value));
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true, tagName);
        assert.equal(serialized.template, value, tagName);
      }
    },
  },
];

exports.createTestDocument = createTestDocument;
exports.createPrydwenSkillFixture = createPrydwenSkillFixture;
exports.createMiseRecipeFixture = createMiseRecipeFixture;
exports.createReasoningFixture = createReasoningFixture;
exports.LINGUISTIC_SLASH_PROSE = LINGUISTIC_SLASH_PROSE;

exports.tests.push({
  name: 'overlapping Inline source paths retain independent occurrences',
  fn() {
    const { document, element, text } = createTestDocument();
    const block = element('p', text('Read /opt/app and /opt/app/logs.'));
    document.body.appendChild(block);
    const item = codec.serializeBlock(block);
    assert.equal(item.ok, true);
    assert.deepEqual(item.contract.sourceSyntax, [
      { value: '/opt/app', count: 1 }, { value: '/opt/app/logs', count: 1 },
    ]);
    assert.equal(inlineTemplate.validateSourceTemplate(item.template, item.contract).ok, true);
    assert.equal(inlineTemplate.stripSourceSyntax('Read /opt/app and /opt/app/logs.').includes('/logs'), false);
    assert.equal(codec.applyTranslatedTemplate(item.snapshot, '/opt/app2 및 /opt/app/logs를 읽으세요.').ok, false);
    assert.equal(codec.applyTranslatedTemplate(item.snapshot, '/opt/app 및 /opt/app/logs 를 읽으세요.').ok, true);
  },
}, {
  name: 'CLI-led descriptive labels stay eligible and nested navigation invalidates its block',
  fn() {
    for (const command of ['npm run build', 'npm ci --ignore-scripts', 'npm run test -- --watch',
      'git add .', 'git add src/index.js', 'gh pr list', 'gh pr list --limit 5']) {
      assert.equal(codec.isCodeLikeInlineText(command), true, command);
    }
    assert.equal(codec.isCodeLikeInlineText('https://example.test/docs'), true);
    assert.equal(codec.isCodeLikeInlineText('npm packages can be installed locally.'), false);
    assert.equal(codec.isCodeLikeInlineText('npm run build is faster locally.'), false);
    assert.equal(codec.isProtectedAtomicLinkLabel('git status shows pending changes.'), false);
    assert.equal(codec.isProtectedAtomicLinkLabel('npm packages can be installed locally.'), false);
    const { document, element, text } = createTestDocument();
    const menu = element('span', text('Navigation menu'));
    menu.setAttribute('role', 'navigation');
    const paragraph = element('p', text('Read the documentation.'), menu);
    document.body.appendChild(paragraph);
    assert.equal(codec.serializeBlock(paragraph).ok, false);
  },
});
