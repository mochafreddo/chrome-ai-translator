(function exposeInlineBlockCodec(root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ChromeAiTranslatorInlineBlock = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createCodec(globalScope) {
  'use strict';

  const inlineTemplate = globalScope.ChromeAiTranslatorInlineTemplate ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-template.js') : null);

  const CODEC_VERSION = 1;
  const SEMANTIC_BLOCK_TAGS = new Set([
    'P',
    'LI',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'BLOCKQUOTE',
    'FIGCAPTION',
    'DT',
    'DD',
    'TH',
    'TD',
  ]);
  const BLOCK_CHILD_TAGS = new Set([
    'UL', 'OL', 'DL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'DETAILS', 'FIGURE',
  ]);
  const WRAPPER_TAGS = new Set([
    'STRONG',
    'B',
    'EM',
    'I',
    'U',
    'MARK',
    'SMALL',
    'SUB',
    'SUP',
    'ABBR',
    'CITE',
    'Q',
    'SPAN',
  ]);
  // Emphasis a faithful translation may leave with nothing to wrap: "doesn't restrict
  // <em>what</em> commands" has no Korean word for "what". An answer that drops one of these
  // pairs whole is applied without it rather than refused, which is the one exception to
  // the Placeholder Token contract (ADR-0010).
  const DROPPABLE_WRAPPER_TAGS = new Set(['EM', 'I', 'STRONG', 'B']);
  const ATOM_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'BR', 'WBR']);
  const HEADING_ICON_TAGS = new Set(['SVG', 'G', 'PATH', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON', 'ELLIPSE']);
  const INERT_PAGE_NODE_TAGS = new Set(['IMG', 'SVG']);
  const ACTIVE_SVG_TAGS = new Set(['FOREIGNOBJECT', 'SCRIPT', 'SET', 'ANIMATE', 'ANIMATEMOTION', 'ANIMATETRANSFORM', 'ANIMATECOLOR', 'DISCARD']);
  const OPAQUE_DESCENDANT_TAGS = new Set([
    'A',
    ...WRAPPER_TAGS,
    ...ATOM_TAGS,
  ]);
  const INTERACTIVE_TAGS = new Set([
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'OPTION',
    'FORM',
  ]);
  const EXCLUDED_ROLES = new Set([
    'button',
    'checkbox',
    'radio',
    'switch',
    'menu',
    'menubar',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'tab',
    'tablist',
    'toolbar',
    'form',
    'navigation',
    'banner',
    'contentinfo',
    'complementary',
    'search',
  ]);

  function isExcludedControlOrRegion(node) {
    if (EXCLUDED_ROLES.has(getAttribute(node, 'role').trim().toLowerCase())) return true;
    if (getTagName(node) !== 'A') return false;
    const expanded = getAttribute(node, 'aria-expanded').trim().toLowerCase();
    if (expanded === 'true' || expanded === 'false') return true;
    const popup = getAttribute(node, 'aria-haspopup').trim().toLowerCase();
    return ['true', 'menu', 'listbox', 'tree', 'grid', 'dialog'].includes(popup);
  }
  const MAX_STRUCTURE_NODES = 4096;
  const MAX_STRUCTURE_DEPTH = 256;
  const MAX_FINGERPRINT_CHARS = 120000;

  function isCodeLikeInlineText(text, allowUppercaseProse = false) {
    const value = String(text || '').trim();
    if (!value) return true;
    if (/^https?:\/\/\S+$/i.test(value)) return true;
    if (
      /^[\w./-]+$/i.test(value) &&
      inlineTemplate.hasSourcePathFileExtension(value)
    ) {
      return true;
    }
    if (/^--?[a-z0-9][a-z0-9-]*(=.*)?$/i.test(value)) return true;
    if (/^\$ [a-z]\S*(?: +[^\r\n\u2028\u2029]+)?$/.test(value)) return true;
    const command =
      /^(?:npm|pnpm|yarn) (?:(?:run|exec) [\w:-]+|(?:install|add|remove|i)(?: [\w@/-]+)?|ci|build|test|start)(?= |$)/.exec(value) ||
      /^git (?:(?:checkout|merge|rebase|switch) [\w/-]+|branch(?: [\w/-]+)?|add|clone|commit|diff|fetch|log|pull|push|restore|status)(?= |$)/.exec(value) ||
      /^gh (?:(?:pr|issue) (?:list|status|view(?: \d+)?)|repo (?:list|view))(?= |$)/.exec(value) ||
      /^(?:npm|pnpm|yarn|git|gh)(?= --?[\w-])|^(?:node|curl|cd|ls|cat|grep|rg|mkdir|rm|cp|mv)(?= )/.exec(value);
    if (command &&
        /^(?: +(?:--|--?[\w-]+(?:=\S+| +\d+)?|\.{1,2}|[.~]{1,2}\/\S+|\/\S+|https?:\/\/\S+|(?:[\w.-]+\/)*[\w-]+\.[\w-]+|"[^"\r\n]+"|'[^'\r\n]+'))*$/.test(value.slice(command[0].length))) {
      return true;
    }
    if (/^[A-Z0-9_./-]{1,24}$/.test(value) && !(allowUppercaseProse && /^[A-Z]+$/.test(value))) return true;
    if (/^[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*){1,}$/.test(value)) {
      return true;
    }
    return false;
  }

  function isProtectedAtomicLinkLabel(label) {
    const value = String(label || '').replace(/\s+/g, ' ').trim();
    if (!value) return false;
    if (isCodeLikeInlineText(value)) return true;
    if (/^@[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(value)) return true;

    const words = value.split(' ');
    if (
      value.length <= 80 &&
      words.length <= 4 &&
      /(?:[\p{L}]\d|\d[\p{L}]|[\p{L}\p{N}][._+/#-]\d|\d[._+/#-][\p{L}\p{N}])/u.test(
        value
      ) &&
      /^[\p{L}\p{N} ._+/#-]+$/u.test(value)
    ) {
      return true;
    }
    if (
      value.length <= 80 &&
      words.length <= 4 &&
      /^(API|SDK|CLI|IDE)$/.test(words[words.length - 1])
    ) {
      return true;
    }
    return (
      value.length <= 40 &&
      !value.includes(' ') &&
      /^[\p{L}\p{N}._+-]+$/u.test(value) &&
      /\p{Ll}\p{Lu}/u.test(value)
    );
  }

  function getTagName(node) {
    return String(node?.tagName || '').toUpperCase();
  }

  function isSemanticBlockElement(node) {
    if (node?.nodeType !== 1) return false;
    const tagName = getTagName(node);
    if (SEMANTIC_BLOCK_TAGS.has(tagName)) return true;
    if (tagName === 'SPAN' && getAttribute(node, 'data-as') === 'p') return true;
    return (
      tagName === 'SUMMARY' && getTagName(node.parentElement) === 'DETAILS'
    );
  }

  function isInsideDisclosure(node) {
    for (
      let current = node?.parentElement;
      current;
      current = current.parentElement
    ) {
      if (getTagName(current) === 'DETAILS') return true;
    }
    return false;
  }

  function isIgnorableWhitespace(node) {
    return node?.nodeType === 3 && !String(node.nodeValue || '').trim();
  }

  function findAnchoredLeadingSummary(block) {
    if (!isInsideDisclosure(block)) return null;
    const children = getChildNodes(block);
    const summaries = children.filter(
      (child) => child?.nodeType === 1 && getTagName(child) === 'SUMMARY'
    );
    if (summaries.length !== 1) return null;
    const leading = children.find((child) => !isIgnorableWhitespace(child));
    return leading === summaries[0] ? leading : null;
  }

  function getEdgeRetainedPlacement(node, block, classifier, blockChildNodes, proseContainer = block) {
    if (node?.parentNode !== proseContainer || !classifier(node, block)) return null;
    const includeBlockChildren = getTagName(node) === 'BUTTON';
    const siblings = getChildNodes(proseContainer).filter((child) =>
      !isIgnorableWhitespace(child) && (includeBlockChildren || child === node || !blockChildNodes.has(child)));
    const placement = siblings[0] === node
      ? 'leading'
      : siblings[siblings.length - 1] === node ? 'trailing' : null;
    return placement;
  }

  function isBlockChildContainerElement(node) {
    return node?.nodeType === 1 && BLOCK_CHILD_TAGS.has(getTagName(node));
  }

  function isBlockChild(node) {
    return isBlockChildContainerElement(node) || isSemanticBlockElement(node);
  }

  function isTransparentWrapper(wrapper) {
    if (getTagName(wrapper) !== 'DIV' || isSemanticBlockElement(wrapper) ||
        wrapper.childNodes.length >= MAX_STRUCTURE_NODES) return false;
    return wrapper.getAttributeNames().every((name) =>
      ['class', 'id', 'style'].includes(name) || name.startsWith('data-'));
  }

  function findTransparentWrappers(block) {
    const wrappers = [];
    let container = block;
    let nodes = 1;
    for (let depth = 0; depth < MAX_STRUCTURE_DEPTH; depth += 1) {
      nodes += container.childNodes.length;
      if (nodes > MAX_STRUCTURE_NODES) break;
      const children = getChildNodes(container).filter((child) => !isIgnorableWhitespace(child));
      if (children.length !== 1 || !isTransparentWrapper(children[0])) {
        if (children.some(child => getTagName(child) === 'DIV')) return [];
        break;
      }
      container = children[0];
      wrappers.push(container);
    }
    return wrappers;
  }

  function findMiseRecipe(block) {
    const location = block?.ownerDocument?.location;
    if (location?.origin !== 'https://mise.jdx.dev' || location.pathname !== '/' ||
      getTagName(block) !== 'LI' || !getAttribute(block, 'class').split(/\s+/).includes('recipe-row')) return null;
    const children = getChildNodes(block).filter((child) => !isIgnorableWhitespace(child));
    if (children.length !== 2) return null;
    const [proseContainer, codeContainer] = children;
    if (!isTransparentWrapper(proseContainer) ||
      !getAttribute(proseContainer, 'class').split(/\s+/).includes('recipe-text') ||
      getTagName(codeContainer) !== 'DIV' ||
      !['recipe-code', 'terminal-lines'].every((name) =>
        getAttribute(codeContainer, 'class').split(/\s+/).includes(name))) return null;
    const stack = [{ node: codeContainer, depth: 0 }];
    let scheduledNodes = 1;
    while (stack.length) {
      const { node, depth } = stack.pop();
      if (depth > MAX_STRUCTURE_DEPTH) return null;
      if (node?.nodeType === 3) continue;
      if (node?.nodeType !== 1 || !['DIV', 'SPAN'].includes(getTagName(node)) ||
        isSemanticBlockElement(node) || classifyUnsupportedElement(node) ||
        hasInlineActionSemantics(node) || hasAttribute(node, 'tabindex') || hasAttribute(node, 'autofocus') ||
        !['', 'none', 'presentation'].includes(getAttribute(node, 'role').toLowerCase())) return null;
      scheduledNodes += node.childNodes.length;
      if (scheduledNodes > MAX_STRUCTURE_NODES) return null;
      for (const child of getChildNodes(node)) stack.push({ node: child, depth: depth + 1 });
    }
    return { proseContainer, codeContainer };
  }

  function isPrydwenGuideParagraph(block) {
    const location = block?.ownerDocument?.location;
    return getTagName(block) === 'P' && location?.origin === 'https://www.prydwen.gg' &&
      location.pathname === '/sword-x-staff/guides/build-guide-archmage';
  }

  function isPrydwenSkillGroup(node) {
    if (getTagName(node) !== 'SPAN' || node.childNodes.length !== 1) return false;
    const group = node.childNodes[0];
    if (getTagName(group) !== 'SPAN' || group.childNodes.length !== 2) return false;
    const [icon, label] = group.childNodes;
    if (![icon, label].every((span) => getTagName(span) === 'SPAN' && span.childNodes.length === 1)) return false;
    const image = icon.childNodes[0];
    const name = label.childNodes[0];
    if (getTagName(image) !== 'IMG' || image.childNodes.length || name.nodeType !== 3) return false;
    const alt = getAttribute(image, 'alt').trim();
    return Boolean(alt) && alt === name.nodeValue.trim() &&
      node.getAttributeNames().length === 0 &&
      [group, icon, label].every((span) =>
        hasAttribute(span, 'class') && span.getAttributeNames().length === 1) &&
      group.ownerDocument.defaultView?.getComputedStyle(group).display === 'inline-flex' &&
      image.getAttributeNames().every((attribute) =>
        ['alt', 'class', 'data-nimg', 'decoding', 'height', 'loading', 'src', 'srcset', 'style', 'width'].includes(attribute)) &&
      [node, group, icon, label, image].every((element) =>
        !isUnsupportedElement(element) && !hasInlineActionSemantics(element));
  }

  function isPreservedOnlyBlock(block) {
    if (!isPrydwenGuideParagraph(block) || block.childNodes.length > MAX_STRUCTURE_NODES) return false;
    let hasSkill = false;
    for (const child of block.childNodes) {
      if (child.nodeType === 3 && /^[\s|]*$/.test(child.nodeValue)) continue;
      if (!isPrydwenSkillGroup(child)) return false;
      hasSkill = true;
    }
    return hasSkill && !isUnsupportedElement(block, true);
  }

  function isHeadingCopyButton(node, block) {
    if (node.parentNode !== block || getAttribute(node, 'type').toLowerCase() !== 'button' ||
      getAttribute(node, 'data-anchor-id') !== getAttribute(block, 'id') ||
      !getAttribute(node, 'aria-label').trim() || !['', 'button'].includes(getAttribute(node, 'role').toLowerCase()) ||
      isEffectivelyEditable(node)) return false;
    const children = getChildNodes(node).filter((child) => !isIgnorableWhitespace(child));
    return children.length === 1 && getTagName(children[0]) === 'SVG' &&
      isInertPageNode(children[0], HEADING_ICON_TAGS);
  }

  function isHeadingControl(node, block) {
    if (!/^H[1-6]$/.test(getTagName(block))) return false;
    const id = getAttribute(block, 'id');
    if (!id) return false;
    if (getTagName(node) === 'BUTTON') return isHeadingCopyButton(node, block);
    const allowed = new Set(['DIV', 'SPAN', 'A', ...HEADING_ICON_TAGS]);
    const stack = [node];
    let links = 0;
    let visited = 0;
    while (stack.length) {
      const current = stack.pop();
      if (++visited > MAX_STRUCTURE_NODES) return false;
      if (current?.nodeType === 3) {
        if (!/^[\s\u200b#¶🔗]*$/u.test(String(current.nodeValue || ''))) return false;
        continue;
      }
      const tag = getTagName(current);
      if (current?.nodeType !== 1 || !allowed.has(tag) || isEffectivelyEditable(current)) return false;
      if (hasAttribute(current, 'onclick')) return false;
      const role = getAttribute(current, 'role').toLowerCase();
      if (!['', 'link', 'img', 'none', 'presentation'].includes(role)) return false;
      if (tag !== 'A' && hasAttribute(current, 'tabindex') && Number(getAttribute(current, 'tabindex')) >= 0) return false;
      if (tag === 'A') {
        const href = getAttribute(current, 'href');
        if (!href.startsWith('#') || !getAttribute(current, 'aria-label').trim()) return false;
        try {
          if (decodeURIComponent(href.slice(1)) !== id) return false;
        } catch {
          return false;
        }
        if (++links > 1) return false;
      }
      stack.push(...getChildNodes(current));
    }
    return links === 1;
  }

  function getChildNodes(node) {
    return Array.from(node?.childNodes || []);
  }

  function normalizeVisibleLabel(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function getTransformTranslation(value) {
    const match = String(value || '')
      .trim()
      .match(/^matrix(3d)?\(([^)]+)\)$/i);
    if (!match) return { x: 0, y: 0 };
    const values = match[2]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));
    const xIndex = match[1] ? 12 : 4;
    const yIndex = match[1] ? 13 : 5;
    return {
      x: Number.isFinite(values[xIndex]) ? values[xIndex] : 0,
      y: Number.isFinite(values[yIndex]) ? values[yIndex] : 0,
    };
  }

  function getIndividualTranslation(
    value,
    referenceWidth = 0,
    referenceHeight = 0
  ) {
    const [x = '', y = '0px'] = String(value || '').trim().split(/\s+/);
    const parseLength = (part, referenceSize) => {
      const match = part.match(
        /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|%)$/i
      );
      if (!match) return 0;
      const amount = Number.parseFloat(match[1]);
      return match[2] === '%' ? (amount * referenceSize) / 100 : amount;
    };
    return {
      x: parseLength(x, referenceWidth),
      y: parseLength(y, referenceHeight),
    };
  }

  function getLinkedSourceSyntax(node) {
    if (getTagName(node) !== 'A') return '';
    const label = normalizeVisibleLabel(node.textContent);
    if (
      !/^[\p{L}\p{N}_.~+@%-]+(?:\/[\p{L}\p{N}_.~+@%-]+)+$/u.test(label)
    ) {
      return '';
    }
    const href = getAttribute(node, 'href');
    if (!href) return '';
    try {
      const path = decodeURIComponent(
        new URL(href, 'https://source-syntax.invalid').pathname
      ).replace(/^\/+|\/+$/g, '');
      return path === label || path.endsWith(`/${label}`) ? label : '';
    } catch {
      return '';
    }
  }

  function hasAttribute(node, name) {
    return Boolean(node?.hasAttribute?.(name));
  }

  function getAttribute(node, name) {
    return String(node?.getAttribute?.(name) || '');
  }

  function hasEditableAttribute(node) {
    return hasAttribute(node, 'contenteditable') &&
      getAttribute(node, 'contenteditable').toLowerCase() !== 'false';
  }

  function isEffectivelyEditable(node) {
    if (node?.isContentEditable === true) return true;
    for (let current = node; current?.nodeType === 1; current = current.parentElement) {
      if (hasAttribute(current, 'contenteditable')) return hasEditableAttribute(current);
    }
    return false;
  }

  function isInsideEditor(node, root) {
    if (isEffectivelyEditable(root)) return true;
    for (let current = node; current; current = current.parentElement) {
      if (current.isContentEditable === true || hasEditableAttribute(current)) return true;
      if (current === root) return false;
    }
    return false;
  }

  function createStyleReader() {
    const styles = new Map();
    return (node) => {
      if (!styles.has(node)) {
        styles.set(node, node.ownerDocument?.defaultView?.getComputedStyle?.(node));
      }
      return styles.get(node);
    };
  }

  function hasHiddenAttribute(node) {
    return Boolean(node.hidden) || hasAttribute(node, 'hidden') ||
      getAttribute(node, 'aria-hidden').toLowerCase() === 'true';
  }

  function isLegacyClip(value) {
    const clip = String(value || '').toLowerCase();
    return Boolean(clip) && clip !== 'auto' && !/^rect\(auto(?:,\s*auto){3}\)$/.test(clip);
  }

  function parseInsetSides(clipPath) {
    const inset = /^inset\(([^()]*)\)(?: border-box)?$/.exec(clipPath)?.[1];
    if (!inset) return null;
    const sides = inset.split(' round ')[0].trim().split(/\s+/);
    if (sides.length > 4 || !sides.every(side => /^(?:-?\d*\.?\d+%|0(?:px)?)$/.test(side))) return null;
    const [top, right = top, bottom = top, left = right] = sides.map(Number.parseFloat);
    return { top, right, bottom, left };
  }

  function judgeInsetClip(clipPath) {
    const sides = parseInsetSides(clipPath);
    if (!sides) return 'unknown';
    if (sides.top + sides.bottom >= 100 || sides.left + sides.right >= 100) return 'empty';
    // A negative side can leave an area that lies wholly outside the box.
    return Object.values(sides).every(side => side < 100) ? 'partial' : 'unknown';
  }

  function getPartialInset(style) {
    if (style.display === 'contents' || judgeInsetClip(style.clipPath) !== 'partial') return null;
    return parseInsetSides(style.clipPath);
  }

  function hasUnknownClip(node, readStyle) {
    const style = readStyle(node);
    if (!style || style.display === 'contents') return false;
    if (/^(?:absolute|fixed)$/.test(style.position) && isLegacyClip(style.clip)) return true;
    return Boolean(style.clipPath) && style.clipPath !== 'none' && judgeInsetClip(style.clipPath) === 'unknown';
  }

  function isInsideUnknownClip(node, readStyle) {
    for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (hasUnknownClip(ancestor, readStyle)) return true;
    }
    return false;
  }

  // Measured in Chrome 160. Any display missing here counts as hiding, so an unknown one
  // keeps its text out of requests.
  const DISPLAYS_WITHOUT_CONTENT_SKIPPING = new Set([
    'inline', 'inline list-item', 'table', 'inline-table', 'table-row-group',
    'table-header-group', 'table-footer-group', 'table-row', 'ruby', 'ruby-text',
  ]);
  // Chrome lays these out as their own box even when their computed display says otherwise.
  const OWN_BOX_TAGS = new Set(['FIELDSET', 'BUTTON', 'SVG']);

  function skipsContents(node, style) {
    if (style?.contentVisibility !== 'hidden' || style.display === 'contents') return false;
    return OWN_BOX_TAGS.has(getTagName(node)) || !DISPLAYS_WITHOUT_CONTENT_SKIPPING.has(style.display);
  }

  // Measured in Chrome 160: a collapsed box of these kinds leaves out even a child that is
  // set back to visible.
  const DISPLAYS_REMOVED_BY_COLLAPSE = new Set([
    'table-row', 'table-row-group', 'table-header-group', 'table-footer-group',
    'table-column', 'table-column-group',
  ]);

  function hasSubtreeHidingStyle(node, style) {
    return style?.display === 'none' ||
      Number.parseFloat(style?.opacity) === 0 ||
      (style?.visibility === 'collapse' && DISPLAYS_REMOVED_BY_COLLAPSE.has(style.display)) ||
      skipsContents(node, style) ||
      (style?.display !== 'contents' && judgeInsetClip(style?.clipPath) === 'empty');
  }

  function hidesSubtree(node, readStyle) {
    return hasHiddenAttribute(node) || hasSubtreeHidingStyle(node, readStyle(node));
  }

  function hasHiddenVisibility(node, readStyle) {
    const visibility = readStyle(node)?.visibility;
    return visibility === 'hidden' || visibility === 'collapse';
  }

  // A child can undo visibility and font-size, so these say nothing about nested elements.
  function hidesDirectText(node, readStyle) {
    return hasHiddenVisibility(node, readStyle) || Number.parseFloat(readStyle(node)?.fontSize) === 0;
  }

  function holdsDirectText(children) {
    return children.some(child => child.nodeType === 3 && !isIgnorableWhitespace(child));
  }

  function hidesOwnText(node, readStyle) {
    if (!hidesDirectText(node, readStyle)) return false;
    if (holdsDirectText(getChildNodes(node))) return true;
    if (!normalizeVisibleLabel(node.textContent)) return hasHiddenVisibility(node, readStyle);
    // Nested text may be set back to visible. Its own element is judged separately, but
    // nothing shows that it is visible while an ancestor clip cannot be judged.
    return isInsideUnknownClip(node, readStyle);
  }

  function hasInlineActionSemantics(node) {
    const attributeNames = typeof node?.getAttributeNames === 'function'
      ? node.getAttributeNames()
      : ['onclick'];
    if (attributeNames.some((name) =>
      /^on/i.test(String(name)) && hasAttribute(node, name)
    )) {
      return true;
    }
    for (
      let owner = node;
      owner && owner !== Object.prototype;
      owner = Object.getPrototypeOf(owner)
    ) {
      for (const name of Object.getOwnPropertyNames(owner)) {
        if (!/^on/i.test(name)) continue;
        try {
          if (typeof node[name] === 'function') return true;
        } catch {}
      }
    }
    return false;
  }

  function isInertPageNode(node, allowedTags) {
    const rootTag = getTagName(node);
    const allowsSymbols = getAttribute(node, 'aria-hidden').toLowerCase() === 'true';
    const nonFocusableIcon = rootTag === 'SVG' && allowsSymbols && getAttribute(node, 'focusable').toLowerCase() === 'false';
    const isWrapper = WRAPPER_TAGS.has(rootTag);
    if (
      node?.nodeType !== 1 ||
      (!INERT_PAGE_NODE_TAGS.has(rootTag) &&
        !(allowsSymbols && isWrapper))
    ) {
      return false;
    }
    const symbolDecoration = allowsSymbols && Boolean(normalizeVisibleLabel(node.textContent));
    const stack = [node];
    while (stack.length) {
      const current = stack.pop();
      if (current?.nodeType === 8) continue;
      if (current?.nodeType === 3) {
        const label = normalizeVisibleLabel(current.nodeValue);
        if (label && (!allowsSymbols || /[\p{L}\p{N}]/u.test(label))) return false;
        continue;
      }
      if (current?.nodeType !== 1) return false;
      const tagName = getTagName(current);
      if (allowedTags && !allowedTags.has(tagName)) return false;
      if (rootTag === 'SVG') {
        if (ACTIVE_SVG_TAGS.has(tagName) || hasAttribute(current, 'xlink:href') || hasAttribute(current, 'accesskey')) return false;
        if ((tagName === 'TITLE' || tagName === 'DESC') && normalizeVisibleLabel(current.textContent)) return false;
      }
      if (isWrapper && !WRAPPER_TAGS.has(tagName)) return false;
      if ((symbolDecoration || isWrapper) &&
        (current.hidden || hasAttribute(current, 'hidden') || hasHiddenComputedStyle(current))) return false;
      const attributeNames = typeof current.getAttributeNames === 'function'
        ? current.getAttributeNames()
        : [];
      const hasAccessibleMetadata = attributeNames.some((name) => {
        const normalizedName = String(name).toLowerCase();
        const value = getAttribute(current, name).trim();
        if (!normalizedName.startsWith('aria-') || (!value && !symbolDecoration)) return false;
        return normalizedName !== 'aria-hidden' || value.toLowerCase() !== 'true';
      });
      if (
        INTERACTIVE_TAGS.has(tagName) ||
        tagName === 'A' ||
        isEffectivelyEditable(current) ||
        hasInlineActionSemantics(current) ||
        hasAttribute(current, 'href') ||
        hasAttribute(current, 'usemap') ||
        hasAttribute(current, 'tabindex') ||
        (hasAttribute(current, 'focusable') && !(current === node && nonFocusableIcon)) ||
        hasAttribute(current, 'role') ||
        hasAccessibleMetadata ||
        ['alt', 'title'].some((name) =>
          getAttribute(current, name).trim()
        )
      ) {
        return false;
      }
      stack.push(...getChildNodes(current));
    }
    return true;
  }

  function hasHiddenComputedStyle(node, isBlock = false) {
    if (typeof node?.ownerDocument?.defaultView?.getComputedStyle !== 'function') return false;
    const readStyle = createStyleReader();
    try {
      const style = readStyle(node);
      if (hasSubtreeHidingStyle(node, style) || hidesOwnText(node, readStyle)) return true;
      const overflow = [style?.overflow, style?.overflowX, style?.overflowY]
        .map((value) => String(value || '').toLowerCase())
        .join(' ');
      const clipPath = String(
        style?.clipPath || style?.getPropertyValue?.('clip-path') || ''
      ).toLowerCase();
      const hasClipPath = Boolean(clipPath) && clipPath !== 'none';
      const position = String(style?.position || '').toLowerCase();
      const transform = String(style?.transform || '').toLowerCase();
      const individualTranslate = String(
        style?.translate || style?.getPropertyValue?.('translate') || ''
      ).toLowerCase();
      const rect = node?.getBoundingClientRect?.();
      const hasText = Boolean(normalizeVisibleLabel(node?.textContent));
      const clipsContent =
        isLegacyClip(style?.clip) ||
        (hasClipPath && !(isBlock && judgeInsetClip(clipPath) === 'partial'));
      const tinyClippedBox = Boolean(
        hasText &&
          rect &&
          (hasClipPath || /hidden|clip/.test(overflow)) &&
          Number(rect.width) <= 1 &&
          Number(rect.height) <= 1
      );
      const view = node?.ownerDocument?.defaultView;
      const scrollingElement =
        node?.ownerDocument?.scrollingElement ||
        node?.ownerDocument?.documentElement;
      const scrollingStyle = scrollingElement ? readStyle(scrollingElement) : null;
      const documentDirection = String(
        scrollingStyle?.direction || scrollingElement?.dir || ''
      ).toLowerCase();
      const pageWidth = Number(scrollingElement?.offsetWidth) || 0;
      const pageHeight = Number(scrollingElement?.offsetHeight) || 0;
      const viewportFixed = position === 'fixed' && node?.offsetParent == null;
      const matrixTranslation = getTransformTranslation(transform);
      const individualTranslation = getIndividualTranslation(
        individualTranslate,
        Number(rect?.width) || 0,
        Number(rect?.height) || 0
      );
      const transformTranslation = {
        x: matrixTranslation.x + individualTranslation.x,
        y: matrixTranslation.y + individualTranslation.y,
      };
      const scrollX = Number(view?.scrollX) || 0;
      const horizontalScrollRange = Math.max(
        0,
        (Number(scrollingElement?.scrollWidth) || 0) -
          (Number(scrollingElement?.clientWidth) ||
            Number(view?.innerWidth) ||
            pageWidth)
      );
      const rightPageBoundary =
        documentDirection === 'rtl'
          ? horizontalScrollRange + pageWidth
          : pageWidth;
      const coordinateOffsetX = viewportFixed
        ? 0
        : documentDirection === 'rtl'
          ? horizontalScrollRange + scrollX
          : scrollX;
      const coordinateOffsetY = viewportFixed
        ? 0
        : Number(view?.scrollY) || 0;
      const zeroArea = Boolean(
        hasText &&
          rect &&
          (Number(rect.width) <= 0 || Number(rect.height) <= 0)
      );
      // Convert viewport-relative rects to page coordinates, except for fixed
      // content whose coordinates stay relative to the viewport while scrolling.
      const whollyOutsidePage = Boolean(
        hasText &&
          rect &&
          (Number(rect.right) + coordinateOffsetX <= 0 ||
            Number(rect.bottom) + coordinateOffsetY <= 0 ||
            (viewportFixed &&
              Number(view?.innerWidth) > 0 &&
              Number(rect.left) >= Number(view.innerWidth)) ||
            (viewportFixed &&
              Number(view?.innerHeight) > 0 &&
              Number(rect.top) >= Number(view.innerHeight)) ||
            (!viewportFixed &&
              rightPageBoundary > 0 &&
              Number(rect.left) + coordinateOffsetX >= rightPageBoundary &&
              Number(rect.left) + coordinateOffsetX - transformTranslation.x <
                rightPageBoundary) ||
            (!viewportFixed &&
              pageHeight > 0 &&
              Number(rect.top) + coordinateOffsetY >= pageHeight &&
              Number(rect.top) + coordinateOffsetY - transformTranslation.y <
                pageHeight))
      );
      return clipsContent || tinyClippedBox || zeroArea || whollyOutsidePage;
    } catch {
      return true;
    }
  }

  function hasSafeResponsiveLabelSubtree(node) {
    const stack = [node];
    let visited = 0;
    while (stack.length) {
      const current = stack.pop();
      if (++visited > MAX_STRUCTURE_NODES) return false;
      if (current?.nodeType === 8) continue;
      if (current?.nodeType === 3) continue;
      if (
        current?.nodeType !== 1 ||
        !WRAPPER_TAGS.has(getTagName(current)) ||
        isEffectivelyEditable(current) ||
        hasInlineActionSemantics(current)
      ) {
        return false;
      }
      const attributeNames = typeof current.getAttributeNames === 'function'
        ? current.getAttributeNames()
        : [];
      const hasAccessibleMetadata = attributeNames.some((name) => {
        const normalizedName = String(name).toLowerCase();
        return (
          normalizedName.startsWith('aria-') &&
          getAttribute(current, name).trim()
        );
      });
      if (
        hasAccessibleMetadata ||
        hasAttribute(current, 'href') ||
        hasAttribute(current, 'usemap') ||
        hasAttribute(current, 'tabindex') ||
        hasAttribute(current, 'focusable') ||
        hasAttribute(current, 'role') ||
        ['alt', 'title'].some((name) => getAttribute(current, name).trim())
      ) {
        return false;
      }
      stack.push(...getChildNodes(current));
    }
    return true;
  }

  function hasComplementaryResponsiveDisplayClasses(first, second) {
    const firstClasses = new Set(
      getAttribute(first, 'class').split(/\s+/).filter(Boolean)
    );
    const secondClasses = new Set(
      getAttribute(second, 'class').split(/\s+/).filter(Boolean)
    );
    const shownDisplays = ['block', 'inline', 'inline-block', 'flex', 'grid'];
    const isPair = (responsiveHidden, baseHidden) => {
      if (!baseHidden.has('hidden')) return false;
      for (const token of responsiveHidden) {
        if (!token.endsWith(':hidden')) continue;
        const prefix = token.slice(0, -':hidden'.length);
        if (shownDisplays.some((display) =>
          baseHidden.has(`${prefix}:${display}`)
        )) {
          return true;
        }
      }
      return false;
    };
    return isPair(firstClasses, secondClasses) ||
      isPair(secondClasses, firstClasses);
  }

  function isCssDisplayNone(node, readStyle) {
    if (
      node?.nodeType !== 1 ||
      node?.hidden ||
      hasAttribute(node, 'hidden') ||
      hasAttribute(node, 'aria-hidden')
    ) {
      return false;
    }
    try {
      const style = readStyle ? readStyle(node) : node.ownerDocument?.defaultView?.getComputedStyle?.(node);
      return String(style?.display || '').toLowerCase() === 'none';
    } catch {
      return false;
    }
  }

  function getResponsiveVisibleLabel(node) {
    if (
      getTagName(node) !== 'SPAN' ||
      getTagName(node?.parentElement) !== 'SPAN' ||
      !isCssDisplayNone(node) ||
      !normalizeVisibleLabel(node.textContent) ||
      !hasSafeResponsiveLabelSubtree(node)
    ) {
      return false;
    }
    const siblings = getChildNodes(node.parentElement);
    const labels = siblings.filter(
      (child) =>
        child?.nodeType === 1 && normalizeVisibleLabel(child.textContent)
    );
    if (
      labels.length !== 2 ||
      labels.some((label) => getTagName(label) !== 'SPAN') ||
      labels.filter(label => isCssDisplayNone(label)).length !== 1
    ) {
      return false;
    }
    const visible = labels.find((label) => label !== node);
    if (
      !visible ||
      hasHiddenComputedStyle(visible) ||
      !hasSafeResponsiveLabelSubtree(visible) ||
      !hasComplementaryResponsiveDisplayClasses(node, visible)
    ) {
      return false;
    }
    return siblings.every((child) => isIgnorableWhitespace(child) || labels.includes(child) || isInertPageNode(child))
      ? visible : null;
  }

  function hasResponsiveVisibilityChange(snapshot, readStyle) {
    return snapshot.responsiveLabels.some(({ hidden, visible }) =>
      !isCssDisplayNone(hidden, readStyle) || isCssDisplayNone(visible, readStyle));
  }

  function describeLocalRejection(reason, node) {
    const rejection = { reason };
    if (reason === 'custom_element') return rejection;
    const tag = getTagName(node);
    if (/^[A-Z][A-Z0-9]{0,31}$/.test(tag)) rejection.tag = tag;
    return rejection;
  }

  function isSupportedInlineButton(node) {
    if (getAttribute(node, 'type').toLowerCase() !== 'button' ||
      !['', 'button'].includes(getAttribute(node, 'role').toLowerCase())) return false;
    const stack = getChildNodes(node);
    let visited = 0;
    while (stack.length) {
      const child = stack.pop();
      if (++visited > MAX_STRUCTURE_NODES) return false;
      if (child?.nodeType === 3 || child?.nodeType === 8) continue;
      if (child?.nodeType !== 1 || !WRAPPER_TAGS.has(getTagName(child)) ||
        isSemanticBlockElement(child) || classifyUnsupportedElement(child) ||
        hasAttribute(child, 'tabindex') || hasInlineActionSemantics(child) ||
        !['', 'none', 'presentation'].includes(getAttribute(child, 'role').toLowerCase())) return false;
      stack.push(...getChildNodes(child));
    }
    return Boolean(normalizeVisibleLabel(node.textContent));
  }

  function isHiddenForRestoration(node, isBlock = false) {
    return hasHiddenAttribute(node) || hasHiddenComputedStyle(node, isBlock);
  }

  function classifyUnsupportedElement(node, isBlock = false) {
    if (node?.nodeType !== 1) return describeLocalRejection('unsupported_descendant', node);
    const tagName = getTagName(node);
    if (!tagName || tagName.includes('-')) {
      return describeLocalRejection(tagName.includes('-') ? 'custom_element' : 'invalid_root', node);
    }
    const supportedButton = tagName === 'BUTTON' && isSupportedInlineButton(node);
    if (INTERACTIVE_TAGS.has(tagName) && !supportedButton) {
      return describeLocalRejection('interactive_content', node);
    }
    if (isHiddenForRestoration(node, isBlock)) {
      return describeLocalRejection('hidden_content', node);
    }
    if (isEffectivelyEditable(node)) {
      return describeLocalRejection('editable_content', node);
    }
    if (
      !supportedButton && hasAttribute(node, 'tabindex') &&
      Number(getAttribute(node, 'tabindex')) >= 0
    ) {
      return describeLocalRejection('interactive_content', node);
    }
    if (!supportedButton && hasAttribute(node, 'onclick')) {
      return describeLocalRejection('interactive_content', node);
    }
    if (!supportedButton && isExcludedControlOrRegion(node)) {
      return describeLocalRejection('interactive_content', node);
    }
    return null;
  }

  function isUnsupportedElement(node, isBlock = false) {
    return classifyUnsupportedElement(node, isBlock) != null;
  }

  function hashText(value) {
    let hash = 2166136261;
    const text = String(value || '');
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function getStructureFingerprint(node, blockChildNodes) {
    if (!node) return '';
    const parts = [];
    const stack = [{ node, depth: 0, closing: false }];
    let scheduledNodes = 1;
    let outputChars = 0;

    function append(value) {
      const part = String(value);
      outputChars += part.length;
      if (outputChars > MAX_FINGERPRINT_CHARS) return false;
      parts.push(part);
      return true;
    }

    while (stack.length) {
      const item = stack.pop();
      if (item.closing) {
        if (!append(']')) return null;
        continue;
      }
      const current = item.node;
      if (blockChildNodes.has(current)) {
        if (!append('BLOCK_CHILD')) return null;
        continue;
      }
      if (current?.nodeType === 3) {
        if (!append(`T(${String(current.nodeValue || '')})`)) return null;
        continue;
      }
      if (current?.nodeType === 8) {
        if (!append(`C(${String(current.nodeValue || '')})`)) return null;
        continue;
      }
      if (current?.nodeType !== 1) {
        if (!append(`N${current?.nodeType || 0}`)) return null;
        continue;
      }
      if (item.depth > MAX_STRUCTURE_DEPTH) return null;
      if (isSemanticBlockElement(current) && !append('BLOCK:')) return null;
      const tagName = getTagName(current);
      if (!append(`${tagName}[`)) return null;
      if (tagName === 'BDI' && !append(JSON.stringify(current.getAttribute('dir')))) return null;
      const children = current.childNodes || [];
      scheduledNodes += children.length;
      if (scheduledNodes > MAX_STRUCTURE_NODES) return null;
      stack.push({ node: current, depth: item.depth, closing: true });
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push({
          node: children[index],
          depth: item.depth + 1,
          closing: false,
        });
      }
    }
    return parts.join('');
  }

  function createTokenNamespace(block, fingerprint, blockChildNodes) {
    const visibleText = blockChildNodes.size ? getChildNodes(block)
      .filter((child) => child.nodeType !== 8 && !blockChildNodes.has(child))
      .map((child) => String(child.textContent || ''))
      .join('') : String(block?.textContent || '');
    const base = `CAT_${hashText(fingerprint)}`;
    let namespace = base;
    let suffix = 1;
    while (visibleText.includes(`⟦${namespace}:`)) {
      namespace = `${base}_${suffix}`;
      suffix += 1;
    }
    return namespace;
  }

  function createUnsupportedResult(localRejectionValue) {
    const result = { ok: false, errorCode: 'unsupported_block' };
    if (localRejectionValue?.reason) result.localRejection = localRejectionValue;
    return result;
  }

  const wrapperNodeIds = new WeakMap();
  let nextWrapperNodeId = 0;

  function wrapperNodeId(node) {
    if (!wrapperNodeIds.has(node)) wrapperNodeIds.set(node, ++nextWrapperNodeId);
    return wrapperNodeIds.get(node);
  }

  function serializeBlock(block) {
    if (!block || block.nodeType !== 1) {
      return createUnsupportedResult(describeLocalRejection('invalid_root', block));
    }
    if (!isSemanticBlockElement(block)) {
      return createUnsupportedResult(describeLocalRejection('invalid_root', block));
    }
    const tooWide = node => node.childNodes.length >= MAX_STRUCTURE_NODES;
    if (tooWide(block)) return createUnsupportedResult(describeLocalRejection('structure_limit_exceeded', block));
    const recipe = findMiseRecipe(block);
    const prydwenParagraph = isPrydwenGuideParagraph(block);
    const wrappers = recipe ? [recipe.proseContainer] : findTransparentWrappers(block);
    const proseContainer = wrappers.at(-1) || block;
    if (tooWide(proseContainer)) return createUnsupportedResult(describeLocalRejection('structure_limit_exceeded', block));
    const blockChildNodes = new Set(getChildNodes(proseContainer).filter(isBlockChild));
    if (recipe) blockChildNodes.add(recipe.codeContainer);
    const sourceFingerprint = getStructureFingerprint(block, blockChildNodes);
    if (sourceFingerprint == null) {
      return createUnsupportedResult(describeLocalRejection('structure_limit_exceeded', block));
    }
    const unsupportedRoot = classifyUnsupportedElement(block, true);
    if (unsupportedRoot) return createUnsupportedResult(unsupportedRoot);
    for (const wrapper of wrappers) {
      const unsupportedWrapper = classifyUnsupportedElement(wrapper);
      if (unsupportedWrapper) return createUnsupportedResult(unsupportedWrapper);
    }
    const namespace = createTokenNamespace(proseContainer, sourceFingerprint, blockChildNodes);
    const contractEntries = [];
    const snapshotEntries = new Map();
    const originalContainers = [];
    const originalTextValues = new Map();
    const atoms = [];
    const literalTokenCounts = new Map();
    const anchoredSummary = findAnchoredLeadingSummary(block);
    const edgeRetainedNodes = [];
    const edgeRetainedSubtreeNodes = new Set();
    const opaqueAtomNodes = new Set();
    const inertPageNodes = new Set();
    const responsiveLabels = [];
    const retainedNodes = new Set();
    const contextualSourceSyntax = new Set();
    let wrapperIndex = 0;
    let atomIndex = 0;
    let proseTextNodes = 0;
    let failed = null;

    function rememberContainer(node) {
      originalContainers.push({ node, children: getChildNodes(node) });
    }

    function rememberLiteralTokens(value) {
      for (const token of inlineTemplate.getTokenLikeLiterals(value)) {
        literalTokenCounts.set(token, (literalTokenCounts.get(token) || 0) + 1);
      }
    }

    function rememberOpaqueSubtree(root, prevalidatedNodes = null) {
      const stack = [root];
      while (stack.length) {
        const current = stack.pop();
        if (current?.nodeType === 3 || current?.nodeType === 8) {
          originalTextValues.set(current, String(current.nodeValue || ''));
          continue;
        }
        if (current?.nodeType !== 1) {
          return describeLocalRejection('unsupported_descendant', current);
        }
        if (prevalidatedNodes) prevalidatedNodes.add(current);
        const unsupported = prevalidatedNodes ? null : classifyUnsupportedElement(current);
        if (unsupported) return unsupported;
        if (!prevalidatedNodes && current !== root && !OPAQUE_DESCENDANT_TAGS.has(getTagName(current))) {
          return describeLocalRejection('unsupported_descendant', current);
        }
        if (!prevalidatedNodes && isSemanticBlockElement(current)) {
          return describeLocalRejection('nested_semantic_block', current);
        }
        rememberContainer(current);
        const children = getChildNodes(current);
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }
      return null;
    }

    function registerAtom(node, parentId, tagName, atomKind, preserveText) {
      atomIndex += 1;
      const id = `A${atomIndex}`;
      const token = `⟦${namespace}:ATOM:${id}⟧`;
      const entry = {
        id,
        kind: 'atom',
        tagName,
        parentId,
        token,
        atomKind,
        preserveText,
      };
      contractEntries.push(entry);
      snapshotEntries.set(id, { ...entry, node });
      const metadata = { token, kind: atomKind, preserveText };
      if (preserveText) metadata.label = normalizeVisibleLabel(node.textContent);
      atoms.push(metadata);
      return token;
    }

    function visit(node, parentId) {
      if (failed) return '';
      if (node?.nodeType === 3) {
        const value = String(node.nodeValue || '');
        originalTextValues.set(node, value);
        rememberLiteralTokens(value);
        if (/[\p{L}\p{N}]/u.test(value)) proseTextNodes += 1;
        return value;
      }
      if (node?.nodeType === 8) {
        originalTextValues.set(node, String(node.nodeValue || ''));
        return registerAtom(node, parentId, '#COMMENT', 'comment', false);
      }
      if (node?.nodeType !== 1) {
        failed = describeLocalRejection('unsupported_descendant', node);
        return '';
      }
      const tagName = getTagName(node);
      if (prydwenParagraph && node.parentNode === block && isPrydwenSkillGroup(node)) {
        rememberOpaqueSubtree(node, opaqueAtomNodes);
        retainedNodes.add(node);
        return registerAtom(node, parentId, tagName, 'prydwen-skill', true);
      }
      const wholeCellWrapper = proseContainer === block && tagName === 'DIV' && parentId === 'ROOT' &&
        ['TD', 'TH'].includes(getTagName(block)) &&
        getChildNodes(block).every((child) => child === node || isIgnorableWhitespace(child));
      const classifier = isBlockChild(node) ? isBlockChild : isHeadingControl;
      const placement = parentId === 'ROOT' && getEdgeRetainedPlacement(node, block, classifier, blockChildNodes, proseContainer);
      if (placement) {
        edgeRetainedNodes.push({ node, placement, classifier });
        retainedNodes.add(node);
        if (classifier === isHeadingControl) rememberOpaqueSubtree(node, edgeRetainedSubtreeNodes);
        return '';
      }
      if (tagName === 'DIV' && !wholeCellWrapper) {
        failed = describeLocalRejection('unsupported_descendant', node);
        return '';
      }
      const responsive = getResponsiveVisibleLabel(node);
      if (responsive || isInertPageNode(node)) {
        if (responsive) responsiveLabels.push({ hidden: node, visible: responsive });
        else inertPageNodes.add(node);
        const opaqueFailure = rememberOpaqueSubtree(node, opaqueAtomNodes);
        if (opaqueFailure) {
          failed = opaqueFailure;
          return '';
        }
        return registerAtom(
          node,
          parentId,
          tagName,
          responsive ? 'responsive-label' : tagName.toLowerCase(),
          false
        );
      }
      const unsupported = classifyUnsupportedElement(node);
      if (unsupported) {
        failed = unsupported;
        return '';
      }

      if (isSemanticBlockElement(node)) {
        failed = describeLocalRejection('nested_semantic_block', node);
        return '';
      }

      const protectedLink =
        tagName === 'A' && isProtectedAtomicLinkLabel(node.textContent);
      if (ATOM_TAGS.has(tagName) || protectedLink || tagName === 'BUTTON') {
        const opaqueFailure = rememberOpaqueSubtree(node);
        if (opaqueFailure) {
          failed = opaqueFailure;
          return '';
        }
        if (tagName === 'BUTTON') {
          for (let current = node; current && current !== block; current = current.parentNode) {
            retainedNodes.add(current);
          }
        }
        const structural = tagName === 'BR' || tagName === 'WBR';
        const atomKind = protectedLink
          ? 'protected-link'
          : structural
            ? 'line-break'
            : tagName.toLowerCase();
        return registerAtom(node, parentId, tagName, atomKind, !structural);
      }

      const anchoredWrapper = node === anchoredSummary;
      const labelWrapper = tagName === 'A' || tagName === 'BDI' || anchoredWrapper;
      const pairedWrapper = labelWrapper || WRAPPER_TAGS.has(tagName) || wholeCellWrapper;
      if (!pairedWrapper) {
        failed = describeLocalRejection('unsupported_descendant', node);
        return '';
      }

      wrapperIndex += 1;
      const id = `W${wrapperIndex}`;
      const openToken = `⟦${namespace}:OPEN:${id}⟧`;
      const closeToken = `⟦${namespace}:CLOSE:${id}⟧`;
      const entry = {
        id,
        kind: 'wrapper',
        tagName,
        parentId,
        openToken,
        closeToken,
      };
      if (anchoredWrapper) entry.placement = 'leading-root';
      contractEntries.push(entry);
      snapshotEntries.set(id, { ...entry, node });
      rememberContainer(node);
      const linkedSourceSyntax = getLinkedSourceSyntax(node);
      if (linkedSourceSyntax) contextualSourceSyntax.add(linkedSourceSyntax);
      const entryCount = contractEntries.length;
      const textCount = proseTextNodes;
      const inner = getChildNodes(node)
        .map((child) => visit(child, id))
        .join('');
      if (labelWrapper && proseTextNodes > textCount) entry.requiresText = true;
      if (
        DROPPABLE_WRAPPER_TAGS.has(tagName) &&
        !anchoredWrapper &&
        contractEntries.length === entryCount &&
        proseTextNodes > textCount
      ) {
        entry.droppable = true;
      }
      return `${openToken}${inner}${closeToken}`;
    }

    rememberContainer(block);
    for (const wrapper of wrappers) {
      rememberContainer(wrapper);
      retainedNodes.add(wrapper);
    }
    if (recipe) retainedNodes.add(recipe.codeContainer);
    const template = getChildNodes(proseContainer)
      .map((child) => visit(child, 'ROOT'))
      .join('');
    if (failed) return createUnsupportedResult(failed);
    if (!template.trim()) {
      return createUnsupportedResult(describeLocalRejection('empty_content', block));
    }

    const sourceSyntax = Array.from(
      inlineTemplate.getSourceSyntaxLiterals(template, contextualSourceSyntax, contractEntries),
      ([value, count]) => ({ value, count })
    );
    const contract = {
      codecVersion: CODEC_VERSION,
      namespace,
      entries: contractEntries,
      maxOutputChars: Math.min(48000, Math.max(2000, template.length * 4)),
      requiresText: proseTextNodes > 0,
      literalTokens: Array.from(literalTokenCounts, ([value, count]) => ({
        value,
        count,
      })),
    };
    if (sourceSyntax.length) contract.sourceSyntax = sourceSyntax;
    const originalSignature = hashText(sourceFingerprint);
    const cacheKey = JSON.stringify({
      codecVersion: CODEC_VERSION,
      template,
      ...(wrappers.length && {
        owner: wrapperNodeId(block),
        wrapperChildren: originalContainers.slice(0, wrappers.length + 1)
          .map(({ children }) => children.map(wrapperNodeId)),
      }),
      entries: contractEntries.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        tagName: entry.tagName,
        parentId: entry.parentId,
        atomKind: entry.atomKind || '',
        ...(entry.placement ? { placement: entry.placement } : {}),
        ...(entry.requiresText ? { requiresText: true } : {}),
      })),
      atoms: atoms.map((atom) => ({
        kind: atom.kind,
        label: atom.label || '',
        preserveText: atom.preserveText,
      })),
    });
    const snapshot = {
      blockElement: block,
      wrappers,
      proseContainer,
      codeContainer: recipe?.codeContainer,
      entries: snapshotEntries,
      originalContainers,
      originalTextValues,
      edgeRetainedNodes,
      edgeRetainedSubtreeNodes,
      blockChildNodes,
      opaqueAtomNodes,
      inertPageNodes,
      responsiveLabels,
      retainedNodes,
      originalSignature,
      contract,
      template,
      appliedOwnership: null,
      translatedSignature: null,
    };

    return {
      ok: true,
      template,
      atoms,
      contract,
      snapshot,
      originalSignature,
      cacheKey,
    };
  }

  function validationError(errorCode) {
    return { ok: false, errorCode };
  }

  function sameNodeList(actual, expected) {
    const current = getChildNodes(actual);
    if (current.length !== expected.length) return false;
    return current.every((node, index) => node === expected[index]);
  }

  function isNodeWithinBlock(node, block) {
    for (let current = node; current; current = current.parentNode) {
      if (current === block) return true;
    }
    return false;
  }

  function matchesOriginalOwnership(snapshot) {
    const block = snapshot?.blockElement;
    if (!block?.isConnected) return false;
    const fingerprint = getStructureFingerprint(block, snapshot.blockChildNodes);
    if (fingerprint == null || hashText(fingerprint) !== snapshot.originalSignature) {
      return false;
    }
    if (!matchesSupportedClassification(snapshot)) return false;
    for (const container of snapshot.originalContainers || []) {
      if (!sameNodeList(container.node, container.children)) return false;
    }
    for (const [node, value] of snapshot.originalTextValues || []) {
      if (node.nodeValue !== value || !isNodeWithinBlock(node, block)) {
        return false;
      }
    }
    for (const entry of snapshot.entries?.values?.() || []) {
      if (!isNodeWithinBlock(entry.node, block)) return false;
    }
    return true;
  }

  function matchesSupportedClassification(snapshot, allowResponsiveSwap = false) {
    if (isUnsupportedElement(snapshot?.blockElement, true)) return false;
    const recipe = findMiseRecipe(snapshot.blockElement);
    const proseContainer = recipe?.proseContainer || findTransparentWrappers(snapshot.blockElement).at(-1) || snapshot.blockElement;
    if (proseContainer !== snapshot.proseContainer || recipe?.codeContainer !== snapshot.codeContainer) return false;
    for (const retained of snapshot?.edgeRetainedNodes || []) {
      if (getEdgeRetainedPlacement(retained.node, snapshot.blockElement, retained.classifier,
        snapshot.blockChildNodes, snapshot.proseContainer) !== retained.placement) return false;
    }
    for (const node of snapshot.inertPageNodes) {
      if (!isInertPageNode(node)) return false;
    }
    const newlyHidden = [];
    for (const { hidden, visible } of snapshot.responsiveLabels) {
      if (getResponsiveVisibleLabel(hidden) === visible) continue;
      if (!allowResponsiveSwap || getResponsiveVisibleLabel(visible) !== hidden) return false;
      newlyHidden.push(visible);
    }
    // A node outside the block is a dropped emphasis an applied answer left out (ADR-0010).
    // Detached, it has no layout box and would read as hidden; before apply,
    // matchesOriginalOwnership already refuses any entry that left the block.
    for (const container of snapshot?.originalContainers || []) {
      if (
        container.node === snapshot.blockElement ||
        snapshot.edgeRetainedSubtreeNodes?.has(container.node) ||
        snapshot.opaqueAtomNodes?.has(container.node) ||
        newlyHidden.some(label => isNodeWithinBlock(container.node, label)) ||
        !isNodeWithinBlock(container.node, snapshot.blockElement)
      ) continue;
      if (isUnsupportedElement(container.node)) return false;
    }
    for (const entry of snapshot?.entries?.values?.() || []) {
      if (entry.atomKind === 'prydwen-skill' &&
        (!isPrydwenGuideParagraph(snapshot.blockElement) || entry.node.parentNode !== snapshot.blockElement ||
          !isPrydwenSkillGroup(entry.node))) return false;
      if (
        entry.node?.nodeType === 8 ||
        snapshot.opaqueAtomNodes?.has(entry.node) ||
        newlyHidden.some(label => isNodeWithinBlock(entry.node, label)) ||
        !isNodeWithinBlock(entry.node, snapshot.blockElement)
      ) continue;
      if (isUnsupportedElement(entry.node)) return false;
    }
    return true;
  }

  function pinLeadingRootWrappers(rootChildren, snapshot) {
    const anchoredNodes = [];
    for (const entry of snapshot?.contract?.entries || []) {
      if (entry.kind !== 'wrapper' || entry.placement !== 'leading-root') {
        continue;
      }
      const registered = snapshot.entries.get(entry.id);
      if (registered?.node) anchoredNodes.push(registered.node);
    }
    if (!anchoredNodes.length) return rootChildren;
    const remainder = rootChildren.filter(
      (node) => !anchoredNodes.includes(node)
    );
    return [...anchoredNodes, ...remainder];
  }

  function createPatchPlan(snapshot, translatedTemplate) {
    if (!matchesOriginalOwnership(snapshot)) {
      return validationError('block_changed');
    }
    const validated = inlineTemplate.validateTranslatedTemplate(
      translatedTemplate,
      snapshot.contract
    );
    if (!validated.ok) return validated;
    const document = snapshot.blockElement?.ownerDocument;
    if (!document?.createTextNode) return validationError('output_parse_failed');

    const containerPlans = [];
    let failed = null;

    function buildChildren(treeNode) {
      const children = [];
      for (const child of treeNode.children || []) {
        if (child.type === 'text') {
          const textNode = document.createTextNode(child.value);
          children.push(textNode);
          continue;
        }
        const registered = snapshot.entries.get(child.id);
        if (!registered?.node) {
          failed = 'output_parse_failed';
          return [];
        }
        if (child.type === 'atom') {
          children.push(registered.node);
          continue;
        }
        if (child.type === 'wrapper') {
          const wrapperChildren = buildChildren(child);
          if (failed) return [];
          containerPlans.push({
            node: registered.node,
            children: wrapperChildren,
          });
          children.push(registered.node);
          continue;
        }
        failed = 'output_parse_failed';
        return [];
      }
      return children;
    }

    const rootChildren = pinLeadingRootWrappers(
      buildChildren(validated.tree),
      snapshot
    );
    if (failed) return validationError(failed);
    const retained = snapshot.edgeRetainedNodes || [];
    rootChildren.unshift(...retained.filter((entry) => entry.placement === 'leading').map((entry) => entry.node));
    rootChildren.push(...retained.filter((entry) => entry.placement === 'trailing').map((entry) => entry.node));
    return {
      ok: true,
      translatedTemplate,
      rootChildren,
      containerPlans,
    };
  }

  function replaceNodeChildren(node, children, retainedNodes = new Set()) {
    if (sameNodeList(node, children)) return;
    const retained = new Set(children.filter((child) => retainedNodes.has(child)));
    if (retained.size) {
      const active = node.ownerDocument?.activeElement;
      const anchor = children.find((child) => retained.has(child) && isNodeWithinBlock(active, child)) ||
        children.find((child) => retained.has(child));
      for (const child of getChildNodes(node)) {
        if (!retained.has(child)) node.removeChild(child);
      }
      let next = null;
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child !== anchor && (child.parentNode !== node || child.nextSibling !== next)) {
          if (typeof node.moveBefore === 'function' && child.isConnected && node.isConnected) {
            node.moveBefore(child, next);
          } else {
            node.insertBefore(child, next);
          }
        }
        next = child;
      }
      return;
    }
    if (typeof node?.replaceChildren === 'function') {
      node.replaceChildren(...children);
      return;
    }
    while (node?.firstChild) node.removeChild(node.firstChild);
    for (const child of children) node.appendChild(child);
  }

  function retainedNodesForPatch(snapshot) {
    const block = snapshot.blockElement;
    const active = block.ownerDocument?.activeElement;
    if (getTagName(active) !== 'A' || !isNodeWithinBlock(active, block)) return snapshot.retainedNodes;
    const retained = new Set(snapshot.retainedNodes);
    for (let current = active; current !== block; current = current.parentNode) retained.add(current);
    return retained;
  }

  function restoreOriginalGraph(snapshot) {
    const retainedNodes = retainedNodesForPatch(snapshot);
    for (const [node, value] of snapshot.originalTextValues || []) {
      node.nodeValue = value;
    }
    for (const container of snapshot.originalContainers || []) {
      replaceNodeChildren(container.node, container.children,
        retainedNodes);
    }
    snapshot.appliedOwnership = null;
    snapshot.appliedTextOwnership = null;
    snapshot.translatedSignature = null;
  }

  function captureAppliedOwnership(snapshot) {
    return (snapshot.originalContainers || []).map((container) => ({
      node: container.node,
      children: getChildNodes(container.node),
      parent: container.node.parentNode,
    }));
  }

  // A concealing element shows only what its reset children hold. Text a translation moves
  // out of them would disappear and leave a block that cannot be restored.
  function concealsMovedText(snapshot, plan) {
    const holdsText = children => children.some(child => normalizeVisibleLabel(child.textContent));
    const moved = snapshot.originalContainers.some(({ node, children }) => {
      const current = getChildNodes(node);
      return holdsDirectText(children) !== holdsDirectText(current) || holdsText(children) !== holdsText(current);
    });
    if (!moved) return false;
    const readStyle = createStyleReader();
    return [snapshot.proseContainer, ...plan.containerPlans.map(({ node }) => node)]
      .some(node => hidesOwnText(node, readStyle));
  }

  function applyTranslatedTemplate(snapshot, translatedTemplate) {
    const plan = createPatchPlan(snapshot, translatedTemplate);
    if (!plan.ok) return plan;
    if (!matchesOriginalOwnership(snapshot)) {
      return validationError('block_changed');
    }
    try {
      const retainedNodes = retainedNodesForPatch(snapshot);
      for (const container of plan.containerPlans) {
        replaceNodeChildren(container.node, container.children, retainedNodes);
      }
      replaceNodeChildren(snapshot.proseContainer, plan.rootChildren, retainedNodes);
      if (concealsMovedText(snapshot, plan)) throw new Error('translation_hidden');
      snapshot.appliedOwnership = captureAppliedOwnership(snapshot);
      snapshot.appliedTextOwnership = Array.from(snapshot.originalTextValues,
        ([node, value]) => ({ node, value, parent: node.parentNode }));
      const translatedFingerprint = getStructureFingerprint(
        snapshot.blockElement, snapshot.blockChildNodes
      );
      if (translatedFingerprint == null) throw new Error('block_too_large');
      snapshot.translatedSignature = hashText(translatedFingerprint);
      snapshot.translatedTemplate = plan.translatedTemplate;
      return {
        ok: true,
        translatedSignature: snapshot.translatedSignature,
      };
    } catch {
      try {
        restoreOriginalGraph(snapshot);
      } catch {}
      return validationError('apply_failed');
    }
  }

  function matchesAppliedGraph(snapshot) {
    const block = snapshot?.blockElement;
    if (!block?.isConnected || !snapshot?.appliedOwnership) return false;
    const fingerprint = getStructureFingerprint(block, snapshot.blockChildNodes);
    if (
      fingerprint == null ||
      hashText(fingerprint) !== snapshot.translatedSignature
    ) {
      return false;
    }
    return snapshot.appliedOwnership.every((container) =>
      (container.node === block || container.node.parentNode === container.parent) &&
      sameNodeList(container.node, container.children)
    ) && snapshot.appliedTextOwnership.every(({ node, value, parent }) =>
      node.parentNode === parent && node.nodeValue === value
    );
  }

  function matchesAppliedOwnership(snapshot) {
    return matchesAppliedGraph(snapshot) && matchesSupportedClassification(snapshot);
  }

  function restoreBlock(snapshot) {
    if (!matchesAppliedGraph(snapshot)) return validationError('block_changed');
    const block = snapshot.blockElement;
    if (isHiddenForRestoration(block, true)) return validationError('restore_hidden');
    const readStyle = createStyleReader();
    for (let ancestor = block.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (hidesSubtree(ancestor, readStyle)) return validationError('restore_hidden');
    }
    if (!matchesSupportedClassification(snapshot, true)) {
      const entries = Array.from(snapshot.entries.values()).filter(({ atomKind, node }) =>
        node.nodeType === 1 && atomKind !== 'button' && !snapshot.opaqueAtomNodes.has(node) &&
        isNodeWithinBlock(node, block)).map(({ node }) => node);
      const hidden = hidesDirectText(block, readStyle) || [...entries, ...snapshot.wrappers]
        .some(node => isHiddenForRestoration(node) || hidesDirectText(node, readStyle));
      return validationError(hidden ? 'restore_hidden' : 'block_changed');
    }
    try {
      restoreOriginalGraph(snapshot);
      return { ok: true };
    } catch {
      return validationError('apply_failed');
    }
  }

  return {
    CODEC_VERSION,
    MAX_STRUCTURE_NODES,
    applyTranslatedTemplate,
    createStyleReader,
    getPartialInset,
    hasHiddenVisibility,
    hidesDirectText,
    hidesSubtree,
    isEffectivelyEditable,
    isInsideEditor,
    isInsideUnknownClip,
    hasResponsiveVisibilityChange,
    matchesAppliedGraph,
    matchesAppliedOwnership,
    matchesOriginalOwnership,
    isSemanticBlockElement,
    isExcludedControlOrRegion,
    isPreservedOnlyBlock,
    isBlockChildContainerElement,
    serializeBlock,
    isCodeLikeInlineText,
    isProtectedAtomicLinkLabel,
    restoreBlock,
  };
});
