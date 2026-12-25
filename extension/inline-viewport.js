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
    const revisitTargets = new Set();
    const nextRevisitTargets = new Set();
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
      return inlineBlockCodec.isExcludedControlOrRegion(el);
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

    function findInlineSemanticBlock(start, root) {
      for (
        let element = start;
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

    function escapesOverflowClip(el, candidate, reads) {
      for (let node = candidate; node && node !== el; node = node.parentElement) {
        const position = getInlineStyle(node, reads).position;
        if (position !== 'fixed' && position !== 'absolute') continue;
        let container = node.offsetParent;
        while (container && container !== el) container = container.parentElement;
        if (!container) return true;
      }
      return false;
    }

    function clipsOverflow(value) {
      return value === 'hidden' || value === 'clip';
    }

    function isElementHidden(el, candidate, reads) {
      if (!el || !(el instanceof platform.HTMLElement)) return false;
      const style = getInlineStyle(el, reads);
      const rect = getInlineElementRect(el, reads);
      // A boxless ancestor can still have visible descendants. Only prune a
      // tiny box when overflow actually clips its contents in both directions.
      const tinyClippedBox = style.display !== 'contents' &&
        rect.width <= 1 && rect.height <= 1 &&
        clipsOverflow(style.overflowX || style.overflow) &&
        clipsOverflow(style.overflowY || style.overflow) &&
        !(parseFloat(style.overflowClipMargin) > 0);
      const readStyle = node => getInlineStyle(node, reads);
      return (
        inlineBlockCodec.hidesSubtree(el, readStyle) ||
        (tinyClippedBox && candidate && !escapesOverflowClip(el, candidate, reads))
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

    function getAncestorClip(parent, reads, viewport) {
      const { documentElement, body, scrollingElement } = platform.document;
      let clip = null;
      for (let el = parent; el; el = el.parentElement) {
        if (!(el instanceof platform.HTMLElement)) continue;
        const style = getInlineStyle(el, reads);
        const inset = inlineBlockCodec.getPartialInset(style);
        if (inset) {
          const rect = getInlineElementRect(el, reads);
          clip ??= { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
          clip.left = Math.max(clip.left, rect.left + rect.width * inset.left / 100);
          clip.right = Math.min(clip.right, rect.right - rect.width * inset.right / 100);
          clip.top = Math.max(clip.top, rect.top + rect.height * inset.top / 100);
          clip.bottom = Math.min(clip.bottom, rect.bottom - rect.height * inset.bottom / 100);
        }
        const overflowX = style.overflowX || style.overflow;
        const overflowY = style.overflowY || style.overflow;
        const rootStyle = viewport && el === body ? getInlineStyle(documentElement, reads) : null;
        const usesViewportOverflow = el === scrollingElement || el === documentElement ||
          (rootStyle && (rootStyle.overflowX || rootStyle.overflow) === 'visible' &&
            (rootStyle.overflowY || rootStyle.overflow) === 'visible');
        const includeScrollport = viewport && !usesViewportOverflow;
        const clipsX = clipsOverflow(overflowX) || (includeScrollport && /^(auto|scroll|overlay)$/.test(overflowX));
        const clipsY = clipsOverflow(overflowY) || (includeScrollport && /^(auto|scroll|overlay)$/.test(overflowY));
        if (style.display === 'contents' || style.display === 'inline' ||
            (!clipsX && !clipsY) || escapesOverflowClip(el, parent, reads)) continue;
        const rect = getInlineElementRect(el, reads);
        clip ??= { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
        if (clipsX) {
          const scale = el.offsetWidth ? rect.width / el.offsetWidth : 1;
          const left = rect.left + (el.clientLeft || 0) * scale;
          const right = el.clientWidth === undefined ? rect.right : left + el.clientWidth * scale;
          const margin = overflowX === 'clip' ? (parseFloat(style.overflowClipMargin) || 0) * scale : 0;
          clip.left = Math.max(clip.left, left - margin);
          clip.right = Math.min(clip.right, right + margin);
        }
        if (clipsY) {
          const scale = el.offsetHeight ? rect.height / el.offsetHeight : 1;
          const top = rect.top + (el.clientTop || 0) * scale;
          const bottom = el.clientHeight === undefined ? rect.bottom : top + el.clientHeight * scale;
          const margin = overflowY === 'clip' ? (parseFloat(style.overflowClipMargin) || 0) * scale : 0;
          clip.top = Math.max(clip.top, top - margin);
          clip.bottom = Math.min(clip.bottom, bottom + margin);
        }
      }
      return clip;
    }

    function hasVisibleTextFragment(textNode, clip, viewport) {
      try {
        const range = platform.document.createRange();
        range.selectNodeContents(textNode);
        const fragments = range.getClientRects();
        for (let index = 0; index < fragments.length && index < inlineBlockCodec.MAX_STRUCTURE_NODES; index += 1) {
          const rect = fragments[index];
          const left = Math.max(clip.left, rect.left);
          const right = Math.min(clip.right, rect.right);
          const top = Math.max(clip.top, rect.top);
          const bottom = Math.min(clip.bottom, rect.bottom);
          if (left < right && top < bottom &&
              (!viewport || isInlineRectInViewport({ left, right, top, bottom }, viewport))) return true;
        }
        return false;
      } catch {
        return false;
      }
    }

    function isEligibleElement(parent, reads) {
      if (!parent || inlineBlockCodec.isInsideEditor(parent, root)) return false;
      const readStyle = node => getInlineStyle(node, reads);
      const block = findInlineSemanticBlock(parent, root);
      let aboveBlock = false;
      let concealed = false;
      let unknownClip = false;
      for (let element = parent; element; element = element.parentElement) {
        if (isInlineTranslationExcludedElement(element) || isElementHidden(element, parent, reads)) return false;
        concealed ||= inlineBlockCodec.hasHiddenVisibility(element, readStyle);
        // The block's own clip is left to the structure check, which reports it.
        unknownClip ||= aboveBlock && inlineBlockCodec.hasUnknownClip(element, readStyle);
        aboveBlock ||= element === block;
      }
      return !(concealed && unknownClip) && !inlineBlockCodec.hidesDirectText(parent, readStyle);
    }

    function isGitHubIssueUiRow(block) {
      if (block.tagName !== 'LI') return false;
      const location = block.ownerDocument.location;
      if (location?.origin !== 'https://github.com' ||
          !/^\/[^/]+\/[^/]+\/issues\/\d+\/?$/.test(location.pathname)) return false;
      const list = block.parentElement;
      if (list?.tagName === 'OL' && list.getAttribute('id') === 'issue-timeline') {
        return block.hasAttribute('data-timeline-event-id');
      }
      if (block.getAttribute('data-component') !== 'ActionList.Item') return false;
      for (let ancestor = list; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.getAttribute('data-testid') === 'issue-viewer-metadata-container') return true;
      }
      return false;
    }

    function isCandidateText(textNode, block) {
      if (isGitHubIssueUiRow(block)) return false;
      const value = String(textNode.nodeValue || '').replace(/\s+/g, ' ').trim();
      return /\p{L}/u.test(value) && !inlineBlockCodec.isCodeLikeInlineText(value, /^H[1-6]$/.test(block.tagName));
    }

    function isVisibleCandidate(textNode, reads, viewport = null) {
      if (!isEligibleElement(textNode?.parentElement, reads)) return false;
      const clip = getAncestorClip(textNode.parentElement, reads, viewport);
      if (clip) return hasVisibleTextFragment(textNode, clip, viewport);
      return !viewport || isInlineRectInViewport(getInlineTextNodeRect(textNode, reads), viewport);
    }

    function isInlineTextNode(node) {
      return Boolean(node && node.nodeType === 3);
    }

    function isWithinRoot(node) {
      return Boolean(node?.isConnected) && isWithin(node, root);
    }

    function collectVisibleBlocks(reads) {
      const limit = 1200;
      const viewport = getInlineViewportInfo();
      const queuedBlocks = new Map();
      const sweep = scanStack || {
        stack: [{ children: [root], next: 0 }], deferred: [], nextDeferred: 0,
        concealed: [], nextConcealed: 0, withoutProse: new Set(),
      };
      const { stack, deferred, concealed, withoutProse } = sweep;
      const hasMore = () => stack.length || sweep.nextDeferred < deferred.length ||
        sweep.nextConcealed < concealed.length;
      let inspected = 0;

      while (inspected < limit && hasMore()) {
        if (!stack.length) {
          stack.push(sweep.nextDeferred < deferred.length
            ? deferred[sweep.nextDeferred++] : concealed[sweep.nextConcealed++]);
        }
        const frame = stack.at(-1);
        if (frame.next >= frame.children.length || (frame.parent && !isWithinRoot(frame.parent))) {
          stack.pop();
          continue;
        }
        const node = frame.children[frame.next++];
        inspected += 1;
        if (!isWithinRoot(node)) continue;
        if (isInlineTextNode(node)) {
          const block = findInlineSemanticBlock(node.parentElement, root);
          if (!block || queuedBlocks.has(block) || !isCandidateText(node, block)) continue;
          withoutProse.delete(block);
          if (isVisibleCandidate(node, reads, viewport)) queuedBlocks.set(block, node);
          continue;
        }

        if (session.isUnsupportedBlock?.(node)) withoutProse.add(node);
        if (isInlineTranslationExcludedElement(node)) continue;
        const skipSubtree = node instanceof platform.HTMLElement &&
          (inlineBlockCodec.isEffectivelyEditable(node) || isElementHidden(node, null, reads));
        const style = reads.styles.get(node);
        const concealsText = inlineBlockCodec.hasHiddenVisibility(node, () => style);
        if (style && !concealsText) {
          session.observeResponsiveLabel?.(node, style.display, label => getInlineStyle(label, reads));
        }
        if (skipSubtree) {
          if (!withoutProse.size) continue;
          const block = findInlineSemanticBlock(node, root);
          if (withoutProse.has(block) && hasOwnProse(node, block) !== false) withoutProse.delete(block);
          continue;
        }
        const children = node.childNodes;
        if (!children?.length) continue;
        const frameForChildren = { parent: node, children, next: 0 };
        if (concealsText && !sweep.nextConcealed) {
          concealed.push(frameForChildren);
          continue;
        }
        const rect = sweep.nextDeferred || sweep.nextConcealed ? null : getInlineElementRect(node, reads);
        if (rect && !isInlineRectInViewport(rect, viewport)) deferred.push(frameForChildren);
        else stack.push(frameForChildren);
      }

      scanStack = hasMore() ? sweep : null;
      if (!scanStack && !rescanAfterCurrentSweep) {
        for (const block of withoutProse) session.clearUnsupportedBlock(block);
      }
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
      const reads = { styles: new Map(), rects: new Map() };
      const readStyle = node => getInlineStyle(node, reads);
      const blocks = collectVisibleBlocks(reads);
      const targets = [...revisitTargets];
      for (const [block, candidate] of blocks) {
        if (!isCurrent()) break;
        if (!isWithinRoot(block)) continue;
        const revisit = revisitAll || targets.some(target =>
          isWithin(block, target) || isWithin(target, block));
        session.admit(block, revisit, candidate, readStyle);
      }
      if (!isCurrent()) return;
      if (!scanStack) {
        revisitAll = revisitAfterSweep;
        revisitTargets.clear();
      }
      if (blocks.size && orderAfterAttributeChange) session.orderPending?.();
      const mutations = observer?.takeRecords?.();
      if (mutations?.length) onMutation(mutations);
      if (!isCurrent()) return;
      if (scanStack && !scanStack.nextConcealed) rescan();
      else {
        orderAfterAttributeChange = false;
        mutationSweep = false;
        const startOver = rescanAfterCurrentSweep || revisitAfterSweep;
        if (scanStack && !startOver) rescan();
        else {
          revisitAll ||= revisitAfterSweep;
          revisitAfterSweep = false;
          for (const target of nextRevisitTargets) revisitTargets.add(target);
          nextRevisitTargets.clear();
          if (startOver) {
            scanStack = null;
            rescanAfterCurrentSweep = false;
            mutationSweep = true;
            rescan();
          }
        }
      }
      onScan(timer !== null);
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

    function hasEligibleOwnProse(block, candidate) {
      const reads = { styles: new Map(), rects: new Map() };
      if (candidate) return candidate.isConnected && findInlineSemanticBlock(candidate.parentElement, root) === block &&
        isCandidateText(candidate, block) && isVisibleCandidate(candidate, reads);
      return hasOwnProse(block, block, reads) === true;
    }

    function hasOwnProse(subtree, block, reads) {
      const stack = [{ children: subtree.childNodes, next: 0 }];
      let inspected = 0;
      while (stack.length) {
        const frame = stack.at(-1);
        if (frame.next >= frame.children.length) {
          stack.pop();
          continue;
        }
        if (inspected >= inlineBlockCodec.MAX_STRUCTURE_NODES) return null;
        const node = frame.children[frame.next++];
        inspected += 1;
        if (isInlineTextNode(node)) {
          if (isCandidateText(node, block) && (!reads || isVisibleCandidate(node, reads))) return true;
        } else if (!isInlineTranslationExcludedElement(node) && !inlineBlockCodec.isSemanticBlockElement(node) &&
          !inlineBlockCodec.isBlockChildContainerElement(node)) {
          if (node.childNodes?.length) stack.push({ children: node.childNodes, next: 0 });
        }
      }
      return false;
    }

    return { start, selectRoot, rescan() {
      revisitAll = true;
      if (scanStack?.nextConcealed) scanStack = null;
      if (scanStack && session.hasInitialRejections()) revisitAfterSweep = true;
      rescan();
    }, stop, isEligibleElement: hasEligibleOwnProse,
      canDispatch: () => !orderAfterAttributeChange };
  }

  const api = { createInlineViewport };
  globalScope.ChromeAiTranslatorInlineViewport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
