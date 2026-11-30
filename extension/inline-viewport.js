// One Inline Translation Operation's viewport: discovery, scan continuation and watchers.
// Session owns the admitted Semantic Blocks; the caller owns requests and diagnostics.
(function exposeInlineViewport(globalScope) {
  'use strict';

  const inlineBlockCodec = globalScope.ChromeAiTranslatorInlineBlock ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-block.js') : null);
  const INLINE_EXCLUDED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'SVG',
    'CANVAS',
    'IFRAME',
    'NAV',
    'FOOTER',
    'FORM',
    'BUTTON',
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'OPTION',
    'PRE',
    'CODE',
    'KBD',
    'SAMP',
  ]);
  const INLINE_EXCLUDED_ROLES = new Set([
    'navigation',
    'banner',
    'contentinfo',
    'complementary',
    'search',
    'form',
    'button',
    'menu',
    'menubar',
    'tablist',
    'toolbar',
  ]);

  function createInlineViewport({ session, platform = globalThis, onScan = () => {} }) {
    const operationId = session.operationId;
    let root = null;
    let stopped = false;
    let scanStack = null;
    let mutationSweep = false;
    let rescanAfterCurrentSweep = false;
    let orderAfterAttributeChange = false;
    let orderNextSweep = false;
    let revisitAll = false;
    let revisitAfterSweep = false;
    let revisitTargets = new Set();
    let nextRevisitTargets = new Set();
    let timer = null;
    let observer = null;
    let scrollTargets = [];
    const rootAncestors = new Set();
    let rootPaused = false;

    function isCurrent() {
      return !stopped && !rootPaused && session.status === 'active' && session.isCurrent(operationId) &&
        (!session.canSubmit || session.canSubmit());
    }

    function isInlineTranslationExcludedTag(tagName) {
      return INLINE_EXCLUDED_TAGS.has(String(tagName || '').toUpperCase());
    }

    function isInlineTranslationExcludedElement(el) {
      if (!el) return false;
      if (isInlineTranslationExcludedTag(el.tagName)) return true;
      const role = String(el.getAttribute?.('role') || '').toLowerCase();
      return INLINE_EXCLUDED_ROLES.has(role);
    }

    function hasEditableAttribute(element) {
      return element.getAttribute('contenteditable').toLowerCase() !== 'false';
    }

    function isInlineEffectivelyEditable(element) {
      if (element?.isContentEditable === true) return true;
      for (let current = element; current; current = current.parentElement) {
        if (!current.hasAttribute?.('contenteditable')) continue;
        return hasEditableAttribute(current);
      }
      return false;
    }

    function isInlineRectInViewport(
      rect,
      viewport
    ) {
      if (!rect || !viewport) return false;
      const width = Number(viewport.width) || 0;
      const height = Number(viewport.height) || 0;
      if (width <= 0 || height <= 0) return false;

      const margin = height * 0.5;
      const top = Number(rect.top);
      const bottom = Number(rect.bottom);
      const left = Number(rect.left);
      const right = Number(rect.right);

      if (![top, bottom, left, right].every(Number.isFinite)) return false;
      if (bottom < -margin) return false;
      if (top > height + margin) return false;
      if (right < 0) return false;
      if (left > width) return false;
      return true;
    }

    function findInlineSemanticBlock(textNode, root) {
      for (
        let element = textNode?.parentElement;
        element;
        element = element.parentElement
      ) {
        if (inlineBlockCodec?.isSemanticBlockElement(element)) {
          return element;
        }
        if (inlineBlockCodec?.isBlockChildContainerElement(element)) break;
        if (element === root) break;
      }
      return null;
    }

    function getInlineStyle(el, reads) {
      if (!reads.styles.has(el)) reads.styles.set(el, platform.window.getComputedStyle(el));
      return reads.styles.get(el);
    }

    function getInlineElementRect(el, reads) {
      if (!reads.rects.has(el)) reads.rects.set(el, el.getBoundingClientRect?.());
      return reads.rects.get(el);
    }

    function hasUnclippedPositionedDescendant(el, candidate, reads) {
      const stack = candidate ? [candidate] : getInlineChildNodes(el);
      while (stack.length) {
        const node = stack.pop();
        if (!node || node === el || !(node instanceof platform.HTMLElement)) continue;
        const position = getInlineStyle(node, reads).position;
        if (position === 'fixed' || position === 'absolute') {
          let container = node.offsetParent;
          while (container && container !== el) container = container.parentElement;
          if (!container) return true;
        }
        if (candidate) stack.push(node.parentElement);
        else stack.push(...getInlineChildNodes(node));
      }
      return false;
    }

    function hasEmptyInsetClip(clipPath) {
      const inset = /^inset\(([^()]*)\)(?: border-box)?$/.exec(clipPath)?.[1];
      if (!inset) return false;
      const sides = inset.split(' round ')[0].trim().split(/\s+/);
      if (sides.length > 4 || !sides.every(side => /^(?:-?\d*\.?\d+%|0(?:px)?)$/.test(side))) {
        return false;
      }
      const [top, right = top, bottom = top, left = right] = sides.map(Number.parseFloat);
      return top + bottom >= 100 || left + right >= 100;
    }

    function isElementHidden(el, candidate, reads) {
      if (!el || !(el instanceof platform.HTMLElement)) return false;
      const style = getInlineStyle(el, reads);
      const rect = getInlineElementRect(el, reads);
      // A boxless ancestor can still have visible descendants. Only prune a
      // tiny box when overflow actually clips its contents in both directions.
      const tinyClippedBox = style.display !== 'contents' &&
        rect.width <= 1 && rect.height <= 1 &&
        /^(hidden|clip)$/.test(style.overflowX || style.overflow) &&
        /^(hidden|clip)$/.test(style.overflowY || style.overflow);
      return (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0' ||
        (style.display !== 'contents' && hasEmptyInsetClip(style.clipPath)) ||
        (tinyClippedBox && !hasUnclippedPositionedDescendant(el, candidate, reads)) ||
        el.hidden ||
        el.getAttribute('aria-hidden') === 'true'
      );
    }

    function getInlineViewportInfo() {
      return {
        width: platform.window.innerWidth || platform.document.documentElement.clientWidth || 0,
        height: platform.window.innerHeight || platform.document.documentElement.clientHeight || 0,
      };
    }

    function getInlineTextNodeRect(textNode, reads) {
      try {
        const range = platform.document.createRange();
        range.selectNodeContents(textNode);
        const rect = range.getBoundingClientRect();
        range.detach?.();
        if (rect && (rect.width || rect.height)) return rect;
      } catch {}
      return textNode.parentElement ? getInlineElementRect(textNode.parentElement, reads) : null;
    }

    function isInlineTextNodeInViewport(textNode, viewport, reads) {
      return isInlineRectInViewport(
        getInlineTextNodeRect(textNode, reads),
        viewport
      );
    }

    function isEligibleElement(parent, reads) {
      if (!parent || isInlineEffectivelyEditable(root)) return false;
      let insideRoot = true;
      for (let element = parent; element; element = element.parentElement) {
        if (isInlineTranslationExcludedElement(element) || isElementHidden(element, parent, reads)) return false;
        if (insideRoot && (element.isContentEditable || element.hasAttribute?.('contenteditable') &&
          hasEditableAttribute(element))) return false;
        if (element === root) insideRoot = false;
      }
      return true;
    }

    function shouldSkipInlineBlockCandidateTextNode(textNode, reads) {
      if (!isEligibleElement(textNode?.parentElement, reads)) return true;
      const value = String(textNode.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!/\p{L}/u.test(value)) return true;
      return inlineBlockCodec.isCodeLikeInlineText(value);
    }

    function isInlineTextNode(node) {
      return Boolean(node && node.nodeType === 3);
    }

    function shouldSkipInlineElementSubtree(node, viewport, reads) {
      if (isInlineTranslationExcludedElement(node)) return true;
      if (!(node instanceof platform.HTMLElement)) return false;
      if (
        isInlineEffectivelyEditable(node) ||
        isElementHidden(node, null, reads)
      ) {
        return true;
      }
      const rect = getInlineElementRect(node, reads);
      return rect ? !isInlineRectInViewport(rect, viewport) : false;
    }

    function getInlineChildNodes(node) {
      return Array.from(node?.childNodes || []);
    }

    function isWithinRoot(node) {
      return Boolean(node?.isConnected) && isWithin(node, root);
    }

    function collectVisibleBlocks() {
      const limit = 1200;
      const viewport = getInlineViewportInfo();
      const reads = { styles: new Map(), rects: new Map() };
      const queuedBlocks = new Set();
      const stack = scanStack || [root];
      let inspected = 0;

      while (stack.length) {
        const node = stack.pop();
        if (!isWithinRoot(node)) continue;
        if (isInlineTextNode(node)) {
          if (inspected >= limit) {
            stack.push(node);
            break;
          }
          inspected += 1;
          if (
            !shouldSkipInlineBlockCandidateTextNode(node, reads) &&
            isInlineTextNodeInViewport(node, viewport, reads)
          ) {
            const block = findInlineSemanticBlock(node, root);
            if (block && !queuedBlocks.has(block)) {
              queuedBlocks.add(block);
            }
          }
          continue;
        }

        if (shouldSkipInlineElementSubtree(node, viewport, reads)) continue;
        const children = getInlineChildNodes(node);
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }

      scanStack = stack.length ? stack : null;
      return queuedBlocks;
    }

    function isInlineScrollableElement(el) {
      if (!el || !(el instanceof platform.HTMLElement)) return false;
      const style = platform.window.getComputedStyle(el);
      const overflowY = style.overflowY || style.overflow || '';
      if (!/(auto|scroll|overlay)/.test(overflowY)) return false;
      return Number(el.scrollHeight) > Number(el.clientHeight) + 1;
    }

    function getInlineViewportScrollTargets(root) {
      const targets = [];
      const seen = new Set();
      const addTarget = (target) => {
        if (!target || seen.has(target) || !target.addEventListener) return;
        targets.push(target);
        seen.add(target);
      };

      addTarget(platform.window);
      addTarget(platform.document);
      addTarget(platform.document.scrollingElement);
      addTarget(platform.document.documentElement);
      addTarget(platform.document.body);

      for (let el = root; el; el = el.parentElement) {
        if (isInlineScrollableElement(el)) {
          addTarget(el);
        }
      }

      return targets;
    }

    function isWithin(node, ancestor) {
      for (let current = node; current; current = current.parentNode) {
        if (current === ancestor) return true;
      }
      return false;
    }

    function scan() {
      if (!root?.isConnected || !isCurrent()) return;
      const blocks = collectVisibleBlocks();
      const targets = [...revisitTargets];
      for (const block of blocks) {
        if (!isCurrent()) break;
        if (!isWithinRoot(block)) continue;
        const revisit = revisitAll || targets.some(target =>
          isWithin(block, target) || isWithin(target, block));
        session.admit(block, revisit);
      }
      if (!isCurrent()) return;
      if (blocks.size && orderAfterAttributeChange) session.orderPending?.();
      const mutations = observer?.takeRecords?.();
      if (mutations?.length) onMutation(mutations);
      if (!isCurrent()) return;
      if (scanStack) rescan();
      else {
        orderAfterAttributeChange = false;
        revisitAll = revisitAfterSweep;
        revisitAfterSweep = false;
        revisitTargets = nextRevisitTargets;
        nextRevisitTargets = new Set();
        mutationSweep = false;
        if (rescanAfterCurrentSweep || revisitAll) {
          rescanAfterCurrentSweep = false;
          mutationSweep = true;
          rescan();
        }
      }
      onScan();
    }

    function rescan() {
      if (!root || !isCurrent()) return;
      if (timer !== null) return;
      const scheduledTimer = platform.setTimeout(() => {
        if (timer !== scheduledTimer) return;
        timer = null;
        if (!isCurrent()) return;
        if (!scanStack && orderNextSweep) {
          orderAfterAttributeChange = true;
          orderNextSweep = false;
        }
        scan();
      }, 250);
      timer = scheduledTimer;
    }

    function onViewportChange() {
      if (!isCurrent()) return;
      scanStack = null;
      revisitAfterSweep = false;
      mutationSweep = true;
      rescanAfterCurrentSweep = false;
      rescan();
    }

    function onMutation(records) {
      if (!isCurrent()) return;
      if (records?.some(record => Array.from(record.removedNodes || [])
        .some(node => rootAncestors.has(node)))) {
        rootPaused = true;
        session.pauseRoot?.();
        scanStack = null;
        session.resetQueue();
        if (timer !== null) platform.clearTimeout(timer);
        timer = null;
        return;
      }
      const relevant = records?.filter(record => isWithinRoot(record.target)) || [];
      if (!records?.length || relevant.length) {
        for (const record of relevant) {
          revisitTargets.add(record.target);
          if (mutationSweep) nextRevisitTargets.add(record.target);
          if (record.type !== 'attributes') continue;
          orderAfterAttributeChange = true;
          if (mutationSweep) orderNextSweep = true;
        }
        if (!mutationSweep) {
          onViewportChange();
          return;
        }
        if (scanStack) rescanAfterCurrentSweep = true;
        rescan();
      }
    }

    function start(articleRoot, explicit = false) {
      if (root || !isCurrent()) return;
      root = articleRoot;
      revisitAll = explicit;
      scrollTargets = getInlineViewportScrollTargets(root);
      for (const target of scrollTargets) {
        target.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
      }
      platform.window.addEventListener('resize', onViewportChange);
      observer = new platform.MutationObserver(onMutation);
      observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
      rootAncestors.add(root);
      for (let ancestor = root.parentNode; ancestor; ancestor = ancestor.parentNode) {
        rootAncestors.add(ancestor);
        observer.observe(ancestor, { childList: true });
      }
      scan();
    }

    function stopWatching() {
      orderAfterAttributeChange = false;
      orderNextSweep = false;
      revisitAll = false;
      revisitAfterSweep = false;
      revisitTargets.clear();
      nextRevisitTargets.clear();
      scanStack = null;
      mutationSweep = false;
      rescanAfterCurrentSweep = false;
      if (timer !== null) {
        platform.clearTimeout(timer);
        timer = null;
      }
      for (const target of scrollTargets) {
        target.removeEventListener('scroll', onViewportChange, { capture: true });
      }
      if (root) platform.window.removeEventListener('resize', onViewportChange);
      observer?.disconnect();
      observer = null;
      scrollTargets = [];
      rootAncestors.clear();
    }

    function selectRoot(articleRoot) {
      if (stopped || !session.isCurrent(operationId)) return;
      stopWatching();
      rootPaused = false;
      root = null;
      start(articleRoot, true);
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      stopWatching();
    }

    function hasEligibleOwnProse(block) {
      const reads = { styles: new Map(), rects: new Map() };
      const stack = getInlineChildNodes(block);
      while (stack.length) {
        const node = stack.pop();
        if (isInlineTextNode(node)) {
          if (!shouldSkipInlineBlockCandidateTextNode(node, reads)) return true;
        } else if (!isInlineTranslationExcludedElement(node) && !inlineBlockCodec.isSemanticBlockElement(node) &&
          !inlineBlockCodec.isBlockChildContainerElement(node)) {
          for (const child of node.childNodes || []) stack.push(child);
        }
      }
      return false;
    }

    return { start, selectRoot, rescan() {
      revisitAll = true;
      if (scanStack && session.hasInitialRejections()) revisitAfterSweep = true;
      rescan();
    }, stop, isEligibleElement: hasEligibleOwnProse,
      canDispatch: () => !orderAfterAttributeChange };
  }

  const api = { createInlineViewport };
  globalScope.ChromeAiTranslatorInlineViewport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
