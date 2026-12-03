'use strict';

// DESIGN-010q. Smooth page transitions across Home / Library / Appearance / Settings
// (variant 5A chosen by the owner 2026-11-26). Tabs slide directionally in sync with the
// title-bar highlight (DESIGN-010i, 400 ms s-split springs), while Settings enters from
// above with subtle depth.
//
// Layout invariant: the outgoing view is snapshot-cloned into a fixed visual-only ghost
// layer BEFORE `showPage()` toggles `.view[hidden]` and `.page` classes, and the incoming
// view animates purely via composite WAAPI transforms/opacity AFTER `showPage()` restores
// `pageScroll` and lays out `#libGrid` / `.stage` monitors once at final dimensions.
// With `prefers-reduced-motion: reduce` everything switches instantaneously.

(function initPageTransition(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PageTransition = api;
}(typeof window !== 'undefined' ? window : globalThis, function pageTransitionFactory(root) {
  const VIEW_IDS = {
    home: 'viewHome',
    library: 'viewLibrary',
    design: 'viewDesign',
    prefs: 'viewPrefs',
  };
  const TAB_ORDER = { home: 0, library: 1, design: 2 };

  function directionBetween(fromName, toName) {
    if (Object.prototype.hasOwnProperty.call(TAB_ORDER, fromName)
      && Object.prototype.hasOwnProperty.call(TAB_ORDER, toName)) {
      return TAB_ORDER[toName] > TAB_ORDER[fromName] ? 1 : -1;
    }
    return 0;
  }

  function specFor(fromName, toName) {
    if (toName === 'prefs') {
      return {
        outFrames: [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0.55, transform: 'scale(0.988)', offset: 0.5 },
          { opacity: 0, transform: 'scale(0.978)' },
        ],
        outOpts: { duration: 200, easing: 'ease-out', fill: 'forwards' },
        inFrames: [
          { opacity: 0, transform: 'translateY(-22px) scale(0.974)' },
          { opacity: 1, transform: 'translateY(0px) scale(1)' },
        ],
        inOpts: { duration: 270, easing: 'cubic-bezier(0.12, 0.92, 0.24, 1)', fill: 'backwards' },
      };
    }

    if (fromName === 'prefs') {
      return {
        outFrames: [
          { opacity: 1, transform: 'translateY(0px) scale(1)' },
          { opacity: 0, transform: 'translateY(-18px) scale(0.976)' },
        ],
        outOpts: { duration: 190, easing: 'ease-in', fill: 'forwards' },
        inFrames: [
          { opacity: 0, transform: 'scale(0.98)' },
          { opacity: 1, transform: 'scale(1)' },
        ],
        inOpts: { duration: 260, easing: 'cubic-bezier(0.12, 0.92, 0.24, 1)', fill: 'backwards' },
      };
    }

    const d = directionBetween(fromName, toName) || 1;
    return {
      outFrames: [
        { opacity: 1, transform: 'translateX(0px) scale(1)' },
        { opacity: 0.6, transform: `translateX(${-18 * d}px) scale(0.992)`, offset: 0.5 },
        { opacity: 0, transform: `translateX(${-38 * d}px) scale(0.985)` },
      ],
      outOpts: { duration: 210, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'forwards' },
      inFrames: [
        { opacity: 0, transform: `translateX(${46 * d}px) scale(0.99)` },
        { opacity: 1, transform: 'translateX(0px) scale(1)' },
      ],
      inOpts: { duration: 270, easing: 'cubic-bezier(0.12, 0.92, 0.24, 1)', fill: 'backwards' },
    };
  }

  function sanitizeClone(node) {
    if (!node || node.nodeType !== 1) return;
    if (typeof node.removeAttribute === 'function') {
      node.removeAttribute('id');
      node.removeAttribute('tabindex');
    }
    if (node.tagName === 'VIDEO') {
      try {
        node.muted = true;
        if (typeof node.pause === 'function') node.pause();
      } catch {
        // Detached clones may throw on media calls in non-DOM test shims.
      }
    }
    const children = node.children || [];
    for (let i = 0; i < children.length; i += 1) sanitizeClone(children[i]);
  }

  function createController(env = globalThis) {
    let activeGhostHost = null;
    let activePageState = null;
    let activeTargetEl = null;
    let activeAnims = [];

    const doc = () => env && env.document;
    const reducedMotion = () => Boolean(env && typeof env.matchMedia === 'function'
      && env.matchMedia('(prefers-reduced-motion: reduce)').matches);

    function restorePage() {
      if (!activePageState) return;
      const { page, overflowX, position, zIndex } = activePageState;
      page.style.overflowX = overflowX;
      page.style.position = position;
      page.style.zIndex = zIndex;
      activePageState = null;
    }

    function restoreTarget() {
      if (!activeTargetEl) return;
      activeTargetEl.style.willChange = '';
      activeTargetEl.style.transformOrigin = '';
      activeTargetEl = null;
    }

    function removeGhostHost() {
      if (activeGhostHost && activeGhostHost.parentNode) {
        activeGhostHost.parentNode.removeChild(activeGhostHost);
      }
      activeGhostHost = null;
    }

    function cleanup() {
      const anims = activeAnims.splice(0);
      for (const anim of anims) {
        try { anim.cancel(); } catch {}
      }
      removeGhostHost();
      restoreTarget();
      restorePage();
    }

    function begin(fromName, toName) {
      cleanup();
      const d = doc();
      if (!d || !fromName || !toName || fromName === toName || reducedMotion()) return null;
      if (!Object.prototype.hasOwnProperty.call(VIEW_IDS, fromName)
        || !Object.prototype.hasOwnProperty.call(VIEW_IDS, toName)) {
        return null;
      }

      const fromEl = d.getElementById(VIEW_IDS[fromName]);
      const page = d.querySelector('.page');
      if (!fromEl || fromEl.hidden || !page || typeof fromEl.cloneNode !== 'function') return null;

      const pageRect = page.getBoundingClientRect();
      const fromRect = fromEl.getBoundingClientRect();
      const visCenterY = Math.max(
        120,
        Math.min(fromRect.height || 480, (pageRect.height * 0.42) - (fromRect.top - pageRect.top)),
      );

      const host = d.createElement('div');
      host.className = 'page-transition-ghost-host';
      if (typeof host.setAttribute === 'function') host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, {
        position: 'fixed',
        top: `${pageRect.top}px`,
        left: '0px',
        width: `${env.innerWidth || pageRect.width}px`,
        height: `${pageRect.height}px`,
        overflow: 'hidden',
        pointerEvents: 'none',
        zIndex: '1',
      });

      const box = d.createElement('div');
      Object.assign(box.style, {
        position: 'absolute',
        top: `${fromRect.top - pageRect.top}px`,
        left: `${fromRect.left}px`,
        width: `${fromRect.width}px`,
        height: `${fromRect.height}px`,
        transformOrigin: `center ${Math.round(visCenterY)}px`,
        willChange: 'transform, opacity',
      });

      const clone = fromEl.cloneNode(true);
      sanitizeClone(clone);
      if (clone.classList && typeof clone.classList.remove === 'function') {
        clone.classList.remove('view');
      }
      if (typeof clone.removeAttribute === 'function') clone.removeAttribute('hidden');
      clone.hidden = false;
      clone.style.display = 'block';
      clone.style.margin = '0';
      clone.style.width = '100%';

      box.appendChild(clone);
      host.appendChild(box);
      d.body.appendChild(host);

      activeGhostHost = host;
      activePageState = {
        page,
        overflowX: page.style.overflowX || '',
        position: page.style.position || '',
        zIndex: page.style.zIndex || '',
      };
      page.style.position = 'relative';
      page.style.zIndex = '2';
      page.style.overflowX = 'clip';

      return { box, host };
    }

    function commit(snapshot, fromName, toName) {
      if (!snapshot) return false;
      const d = doc();
      const toEl = d && d.getElementById(VIEW_IDS[toName]);
      const page = d && d.querySelector('.page');
      if (!toEl || typeof toEl.animate !== 'function' || typeof snapshot.box.animate !== 'function') {
        cleanup();
        return false;
      }

      const spec = specFor(fromName, toName);
      const toVisCenterY = page
        ? Math.max(120, (page.scrollTop || 0) + ((page.clientHeight || 600) * 0.42))
        : 240;

      activeTargetEl = toEl;
      toEl.style.transformOrigin = `center ${Math.round(toVisCenterY)}px`;
      toEl.style.willChange = 'transform, opacity';

      const outAnim = snapshot.box.animate(spec.outFrames, spec.outOpts);
      const inAnim = toEl.animate(spec.inFrames, spec.inOpts);
      activeAnims = [outAnim, inAnim];

      const finishHost = () => {
        if (activeGhostHost === snapshot.host) removeGhostHost();
      };
      outAnim.onfinish = finishHost;
      outAnim.oncancel = finishHost;

      const finishIn = () => {
        if (activeTargetEl === toEl) restoreTarget();
        restorePage();
      };
      inAnim.onfinish = finishIn;
      inAnim.oncancel = finishIn;

      return true;
    }

    return { begin, commit, cleanup };
  }

  const defaultController = createController(root);

  return {
    VIEW_IDS,
    TAB_ORDER,
    directionBetween,
    specFor,
    createController,
    begin: defaultController.begin,
    commit: defaultController.commit,
    cleanup: defaultController.cleanup,
  };
}));
