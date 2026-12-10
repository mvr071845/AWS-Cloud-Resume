/**
 * Shared client-side logic for AWS Cloud Resume Challenge — Group 6
 * Handles:
 *  1. AWS API Gateway live visitor counter fetch with graceful local preview fallback
 *  2. Navigation active section state tracking (scrollspy / hash sync)
 *  3. Resume page Print / Save PDF button interaction
 */

const API_ENDPOINT = "https://jq06k0m34k.execute-api.ap-south-1.amazonaws.com/visitors";
const LOCAL_FALLBACK_LABEL = "1 (Local Preview)";
const REQUEST_TIMEOUT_MS = 6000;
const SESSION_COUNTED_KEY = "cloudresume_session_counted";
const LAST_COUNT_KEY = "cloudresume_last_count";
const SESSION_ID_KEY = "cloudresume_session_id";

const THEME_STORAGE_KEY = "cloudresume_theme";
const VALID_THEMES = new Set(["light", "dark"]);

let isPageShowListenerBound = false;
let isTopScrollListenerBound = false;
let isThemeToggleBound = false;
let isThemeStorageBound = false;
let isMobileHeaderObserverBound = false;
let isNavigationStateBound = false;
let isPrintActionBound = false;
let isPlaceholderLinksBound = false;

/**
 * Safely reads a value from sessionStorage without throwing under storage restrictions.
 * @param {string} key
 * @returns {string | null}
 */
function readSessionStorage(key) {
  try {
    if (typeof window === "undefined" || !("sessionStorage" in window)) {
      return null;
    }
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Safely writes a value to sessionStorage without throwing under storage restrictions.
 * @param {string} key
 * @param {string} value
 */
function writeSessionStorage(key, value) {
  try {
    if (typeof window === "undefined" || !("sessionStorage" in window)) {
      return;
    }
    window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (e.g., private browsing or disabled storage)
  }
}

/**
 * Generates a unique identifier string for the current tab session.
 * @returns {string}
 */
function generateSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Returns the persisted tab session ID, creating and storing one once per tab session.
 * @returns {string}
 */
function getOrCreateSessionId() {
  const existingId = readSessionStorage(SESSION_ID_KEY);
  if (existingId) {
    return existingId;
  }

  const newId = generateSessionId();
  writeSessionStorage(SESSION_ID_KEY, newId);
  return newId;
}

/**
 * Reads and validates the cached visitor count from sessionStorage.
 * @returns {number | null}
 */
function getCachedVisitorCount() {
  const raw = readSessionStorage(LAST_COUNT_KEY);
  if (raw === null || raw.trim() === "") {
    return null;
  }

  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return Math.floor(parsed);
  }

  return null;
}

/**
 * Creates a request timeout matching REQUEST_TIMEOUT_MS with AbortController support.
 * @returns {{ signal: AbortSignal | undefined, timeoutPromise: Promise<never>, cleanup: () => void }}
 */
function createRequestTimeout() {
  const controller =
    typeof AbortController !== "undefined"
      ? new AbortController()
      : null;

  let timeoutId;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller?.abort();
      reject(new Error("Visitor counter request timed out"));
    }, REQUEST_TIMEOUT_MS);
  });

  return {
    signal: controller?.signal,
    timeoutPromise,
    cleanup: () => clearTimeout(timeoutId),
  };
}

/**
 * Checks whether the API endpoint constant has been configured with a live URL.
 * @param {string} endpoint
 * @returns {boolean}
 */
function isEndpointConfigured(endpoint) {
  if (!endpoint || endpoint === "YOUR_API_GATEWAY_INVOKE_URL") {
    return false;
  }

  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Extracts a numeric visitor count from common AWS Lambda / API Gateway JSON shapes.
 * Supports `{ views: 123 }`, `{ count: 123 }`, and Lambda proxy `{ body: '{"views":123}' }`.
 * @param {unknown} payload
 * @returns {number | null}
 */
function extractVisitorCount(payload) {
  if (payload == null || typeof payload !== "object") {
    return null;
  }

  let data = payload;
  if (typeof data.body === "string") {
    try {
      data = JSON.parse(data.body);
    } catch {
      return null;
    }
  }

  const rawValue = data.views ?? data.count;
  const numericValue = Number(rawValue);

  if (Number.isFinite(numericValue) && numericValue >= 0) {
    return Math.floor(numericValue);
  }

  return null;
}

/**
 * Smoothly updates the visitor counter element while respecting reduced-motion preferences.
 * @param {HTMLElement} countEl
 * @param {number} targetCount
 */
function renderVisitorCount(countEl, targetCount) {
  const formatter = new Intl.NumberFormat("en-US");
  const prefersReducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (prefersReducedMotion || targetCount <= 1) {
    countEl.textContent = formatter.format(targetCount);
    return;
  }

  const durationMs = 450;
  const startTime = performance.now();
  const startValue = Math.max(0, targetCount - Math.min(targetCount, 24));

  function step(now) {
    const elapsed = now - startTime;
    const progress = Math.min(elapsed / durationMs, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(startValue + (targetCount - startValue) * eased);
    countEl.textContent = formatter.format(current);

    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      countEl.textContent = formatter.format(targetCount);
    }
  }

  requestAnimationFrame(step);
}

/**
 * Sends a visitor counter API request and extracts the validated numeric count.
 * @param {RequestInit} requestOptions
 * @returns {Promise<number>}
 */

async function requestVisitorCount(requestOptions) {
  const timeout = createRequestTimeout();

  const fetchOptions = {
    ...requestOptions,
  };

  if (timeout.signal) {
    fetchOptions.signal = timeout.signal;
  }

  try {
    const response = await Promise.race([
      fetch(API_ENDPOINT, fetchOptions),
      timeout.timeoutPromise,
    ]);

    if (!response.ok) {
      throw new Error(`Visitor counter HTTP ${response.status}`);
    }

    const data = await response.json();
    const count = extractVisitorCount(data);

    if (count === null) {
      throw new Error("Visitor counter payload missing 'views' or 'count'");
    }

    return count;
  } finally {
    timeout.cleanup();
  }
}


/**
 * Renders the cached session count when available, or falls back to the local preview label.
 * @param {HTMLElement} countEl
 */
function applyVisitorCounterFallback(countEl) {
  const cachedCount = getCachedVisitorCount();
  if (cachedCount !== null) {
    countEl.dataset.state = "cached";
    renderVisitorCount(countEl, cachedCount);
    return;
  }

  countEl.textContent = LOCAL_FALLBACK_LABEL;
  countEl.dataset.state = "fallback";
}

/**
 * Fetches the latest visitor count using a read-only GET request without incrementing.
 * @param {HTMLElement} countEl
 */
async function refreshVisitorCountReadOnly(countEl) {
  try {
    const count = await requestVisitorCount({
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/json",
      },
    });

    writeSessionStorage(LAST_COUNT_KEY, String(count));
    countEl.dataset.state = "live";
    renderVisitorCount(countEl, count);
  } catch {
    applyVisitorCounterFallback(countEl);
  }
}

/**
 * Fetches or refreshes the visitor count once per tab session with graceful fallback.
 */
async function initVisitorCounter() {
  const countEl = document.getElementById("visitor-count");
  if (!countEl) {
    return;
  }

  const sessionId = getOrCreateSessionId();

  if (!isEndpointConfigured(API_ENDPOINT)) {
    countEl.textContent = LOCAL_FALLBACK_LABEL;
    countEl.dataset.state = "preview";
    return;
  }

  const hasCountedSession = readSessionStorage(SESSION_COUNTED_KEY) === "true";
  if (hasCountedSession) {
    await refreshVisitorCountReadOnly(countEl);
    return;
  }

  try {
    const count = await requestVisitorCount({
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sessionId }),
    });

    writeSessionStorage(SESSION_COUNTED_KEY, "true");
    writeSessionStorage(LAST_COUNT_KEY, String(count));
    countEl.dataset.state = "live";
    renderVisitorCount(countEl, count);
  } catch {
    applyVisitorCounterFallback(countEl);
  }
}

/**
 * Refreshes the visitor count with a read-only GET when restored from Back/Forward Cache.
 */
function initPageShowRefresh() {
  if (isPageShowListenerBound) {
    return;
  }

  isPageShowListenerBound = true;
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) {
      return;
    }

    const countEl = document.getElementById("visitor-count");
    if (!countEl || !isEndpointConfigured(API_ENDPOINT)) {
      return;
    }

    refreshVisitorCountReadOnly(countEl);
  });
}

/**
 * Manages persistent navbar active highlight (.active / .is-active / aria-current)
 * unified across click navigation, URL hash changes, and IntersectionObserver scroll tracking.
 */
function initNavigationState() {
  if (isNavigationStateBound) {
    return;
  }

  const navLinks = Array.from(document.querySelectorAll('.site-nav-list a[href^="#"]'));
  if (navLinks.length === 0) {
    return;
  }
  isNavigationStateBound = true;

  const sectionsById = new Map();
  const orderedIds = [];
  for (const link of navLinks) {
    const id = link.getAttribute("href")?.slice(1);
    if (!id) continue;
    const target = document.getElementById(id);
    if (target) {
      sectionsById.set(id, { link, target });
      orderedIds.push(id);
    }
  }

  if (sectionsById.size === 0) {
    return;
  }

  let currentActiveId = null;
  let pendingTargetId = null;
  let allowScrollActivation = false;
  let isPageSettled = false;
  let settledScrollY = window.scrollY;
  let settledScrollHeight = document.documentElement.scrollHeight;
  let settleTimerId = 0;
  let noScrollTimerId = 0;
  let observer = null;
  const intersectingIds = new Set();

  setActiveLink(null);

  function setActiveLink(activeId) {
    currentActiveId = activeId || null;
    for (const [id, entry] of sectionsById.entries()) {
      const isMatch = id === activeId;
      entry.link.classList.toggle("active", isMatch);
      entry.link.classList.toggle("is-active", isMatch);
      if (isMatch) {
        entry.link.setAttribute("aria-current", "location");
      } else {
        entry.link.removeAttribute("aria-current");
      }
    }
  }

  function clearPendingLock() {
    pendingTargetId = null;
    if (settleTimerId) {
      clearTimeout(settleTimerId);
      settleTimerId = 0;
    }
    if (noScrollTimerId) {
      clearTimeout(noScrollTimerId);
      noScrollTimerId = 0;
    }
  }

  function resolveActiveSectionId() {
    if (pendingTargetId && sectionsById.has(pendingTargetId)) {
      return pendingTargetId;
    }

    const docEl = document.documentElement;
    const headerBottom =
      document.querySelector(".site-header")?.getBoundingClientRect().bottom || 0;
    const isAtPageBottom =
      window.innerHeight + window.scrollY >= docEl.scrollHeight - 4;

    if (isAtPageBottom && sectionsById.has("architecture")) {
      const archRect = sectionsById.get("architecture").target.getBoundingClientRect();
      if (archRect.top < window.innerHeight && archRect.bottom > headerBottom) {
        return "architecture";
      }
    }

    let matchedId = null;
    for (const id of orderedIds) {
      if (intersectingIds.has(id)) {
        matchedId = id;
      }
    }

    return matchedId;
  }

  function syncActiveFromScroll() {
    if (!allowScrollActivation || pendingTargetId) {
      return;
    }
    const nextId = resolveActiveSectionId();
    if (nextId !== currentActiveId) {
      setActiveLink(nextId);
    }
  }

  function enableScrollActivation() {
    allowScrollActivation = true;
  }

  function lockNavigationTarget(id) {
    enableScrollActivation();
    clearPendingLock();
    pendingTargetId = id;
    setActiveLink(id);

    const startScrollY = window.scrollY;
    noScrollTimerId = window.setTimeout(() => {
      if (Math.abs(window.scrollY - startScrollY) < 1) {
        clearPendingLock();
      }
    }, 120);
  }

  function buildObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    intersectingIds.clear();

    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    const isMobile = window.innerWidth < 768;
    const headerHeight =
      document.querySelector(".site-header")?.getBoundingClientRect().height ||
      (isMobile ? 55 : 69);
    const topInset = Math.round(headerHeight + (isMobile ? 4 : 10));
    const bandHeight = isMobile ? 52 : 76;
    const bottomInset = Math.max(0, window.innerHeight - (topInset + bandHeight));

    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            intersectingIds.add(entry.target.id);
          } else {
            intersectingIds.delete(entry.target.id);
          }
        }
        syncActiveFromScroll();
      },
      {
        rootMargin: `-${topInset}px 0px -${bottomInset}px 0px`,
        threshold: 0,
      },
    );

    for (const { target } of sectionsById.values()) {
      observer.observe(target);
    }
  }

  for (const [id, entry] of sectionsById.entries()) {
    entry.link.addEventListener("click", () => {
      lockNavigationTarget(id);
    });
  }

  window.addEventListener("hashchange", () => {
    const hashId = window.location.hash.slice(1);
    if (sectionsById.has(hashId)) {
      lockNavigationTarget(hashId);
    } else if (!hashId) {
      enableScrollActivation();
      clearPendingLock();
      syncActiveFromScroll();
    }
  });

  const handleScrollSettle = () => {
    if (!allowScrollActivation) {
      return;
    }
    if (!pendingTargetId) {
      syncActiveFromScroll();
      return;
    }
    clearPendingLock();
    syncActiveFromScroll();
  };

  if ("onscrollend" in window) {
    window.addEventListener("scrollend", handleScrollSettle, { passive: true });
  }

  window.addEventListener(
    "scroll",
    () => {
      if (!allowScrollActivation) {
        const docHeight = document.documentElement.scrollHeight;
        if (
          isPageSettled &&
          docHeight === settledScrollHeight &&
          Math.abs(window.scrollY - settledScrollY) > 12
        ) {
          enableScrollActivation();
          syncActiveFromScroll();
        }
        return;
      }

      if (pendingTargetId) {
        if (noScrollTimerId) {
          clearTimeout(noScrollTimerId);
          noScrollTimerId = 0;
        }
        if (settleTimerId) {
          clearTimeout(settleTimerId);
        }
        settleTimerId = window.setTimeout(handleScrollSettle, 150);
        return;
      }

      const docEl = document.documentElement;
      if (window.innerHeight + window.scrollY >= docEl.scrollHeight - 4) {
        syncActiveFromScroll();
      } else if (currentActiveId === "architecture" && !intersectingIds.has("architecture")) {
        syncActiveFromScroll();
      }
    },
    { passive: true },
  );

  const handleManualUserInput = () => {
    const wasInactive = !allowScrollActivation;
    enableScrollActivation();
    if (pendingTargetId) {
      clearPendingLock();
      syncActiveFromScroll();
    } else if (wasInactive && window.scrollY > 0) {
      syncActiveFromScroll();
    }
  };
  const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
  window.addEventListener("wheel", handleManualUserInput, { passive: true });
  window.addEventListener("touchmove", handleManualUserInput, { passive: true });
  window.addEventListener(
    "keydown",
    (event) => {
      if (scrollKeys.has(event.key)) {
        handleManualUserInput();
      }
    },
    { passive: true },
  );

  const captureSettledScroll = () => {
    window.setTimeout(() => {
      settledScrollY = window.scrollY;
      settledScrollHeight = document.documentElement.scrollHeight;
      isPageSettled = true;
    }, 250);
  };

  if (document.readyState === "complete") {
    captureSettledScroll();
  } else {
    window.addEventListener("load", captureSettledScroll, { once: true });
  }

  buildObserver();
  window.addEventListener("resize", buildObserver, { passive: true });
}

/**
 * Identifies the active vertical scrolling container (custom scrolled container if present,
 * otherwise the document's root scrolling element).
 * @returns {Element | null}
 */
function getScrollContainer() {
  const docScroller =
    document.scrollingElement || document.documentElement || document.body;

  if (
    (window.scrollY || window.pageYOffset || 0) === 0 &&
    docScroller &&
    docScroller.scrollTop === 0
  ) {
    const mainEl = document.querySelector("main");
    if (mainEl && mainEl.scrollTop > 0 && mainEl.scrollHeight > mainEl.clientHeight) {
      return mainEl;
    }
  }

  return docScroller;
}

/**
 * Prevents default anchor navigation and smoothly scrolls the active scrolling container
 * to absolute top (0, 0) with no offsets or page reload.
 * @param {Event} [event]
 */
function scrollToTop(event) {
  if (event && typeof event.preventDefault === "function") {
    event.preventDefault();
  }

  const scrollContainer = getScrollContainer();
  const docScroller =
    document.scrollingElement || document.documentElement || document.body;

  if (
    scrollContainer &&
    scrollContainer !== docScroller &&
    typeof scrollContainer.scrollTo === "function"
  ) {
    scrollContainer.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    return;
  }

  if (docScroller && typeof docScroller.scrollTo === "function") {
    docScroller.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    return;
  }

  window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
}

/**
 * Checks whether an anchor resolves to the current page (treating "/", "/index", and "/index.html" identically).
 * @param {HTMLAnchorElement} link
 * @returns {boolean}
 */
function isSamePageHomeLink(link) {
  try {
    const targetUrl = new URL(link.getAttribute("href") || "", window.location.href);
    if (targetUrl.origin !== window.location.origin) {
      return false;
    }

    const normalizePath = (pathname) =>
      pathname.replace(/\/index(\.html)?$/, "/") || "/";
    return normalizePath(targetUrl.pathname) === normalizePath(window.location.pathname);
  } catch {
    return false;
  }
}

/**
 * Binds persistent delegated smooth scroll-to-top handling for the navbar brand logo and Back to top button.
 */
function initTopScrollNavigation() {
  if (isTopScrollListenerBound) {
    return;
  }

  isTopScrollListenerBound = true;
  document.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    const target =
      event.target instanceof Element
        ? event.target
        : event.target?.parentElement || null;
    const trigger = target?.closest(".site-brand, .back-to-top");
    if (!trigger) {
      return;
    }

    if (trigger.classList.contains("site-brand") && !isSamePageHomeLink(trigger)) {
      return;
    }

    scrollToTop(event);
  });
}

/**
 * Wires Print / Save PDF buttons on individual resume pages.
 */
function initPrintAction() {
  if (isPrintActionBound) {
    return;
  }
  isPrintActionBound = true;

  const printButtons = document.querySelectorAll('[data-action="print-resume"]');
  for (const button of printButtons) {
    button.addEventListener("click", () => {
      window.print();
    });
  }
}

/**
 * Prevents accidental navigation to "#" placeholder links while preserving target="_blank" markup.
 */
function initPlaceholderLinks() {
  if (isPlaceholderLinksBound) {
    return;
  }
  isPlaceholderLinksBound = true;

  const placeholderLinks = document.querySelectorAll('a[href="#"]');
  for (const link of placeholderLinks) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
    });
  }
}

/**
 * Safely reads the stored theme preference ("light" or "dark"), defaulting to "light".
 * @returns {"light" | "dark"}
 */
function readThemePreference() {
  try {
    if (typeof window === "undefined" || !("localStorage" in window)) {
      return "light";
    }
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored && VALID_THEMES.has(stored) ? stored : "light";
  } catch {
    return "light";
  }
}

/**
 * Safely persists the selected theme preference to localStorage.
 * @param {"light" | "dark"} theme
 */
function writeThemePreference(theme) {
  try {
    if (typeof window === "undefined" || !("localStorage" in window)) {
      return;
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or privacy-mode errors so theme toggling keeps working.
  }
}

/**
 * Applies the active theme across root attributes, color-scheme meta, and toggle button state.
 * @param {"light" | "dark"} theme
 */
function applyTheme(theme) {
  const normalized = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", normalized);

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute("content", normalized);
  }

  const toggleButton = document.getElementById("theme-toggle");
  if (toggleButton) {
    const isDark = normalized === "dark";
    const nextActionLabel = isDark ? "Switch to light theme" : "Switch to dark theme";
    toggleButton.setAttribute("aria-pressed", String(isDark));
    toggleButton.setAttribute("aria-label", nextActionLabel);
    toggleButton.setAttribute("title", nextActionLabel);
  }
}

/**
 * Initializes the navbar Dark / Light theme toggle with localStorage persistence and cross-tab sync.
 */
function initThemeToggle() {
  applyTheme(readThemePreference());

  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      document.documentElement.classList.add("theme-transitions-ready");
    });
  } else {
    document.documentElement.classList.add("theme-transitions-ready");
  }

  const toggleButton = document.getElementById("theme-toggle");
  if (toggleButton && !isThemeToggleBound) {
    isThemeToggleBound = true;
    toggleButton.addEventListener("click", () => {
      const current =
        document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const nextTheme = current === "dark" ? "light" : "dark";
      applyTheme(nextTheme);
      writeThemePreference(nextTheme);
    });
  }

  if (!isThemeStorageBound) {
    isThemeStorageBound = true;
    window.addEventListener("storage", (event) => {
      if (event.key !== THEME_STORAGE_KEY) {
        return;
      }
      const nextTheme = event.newValue === "dark" ? "dark" : "light";
      applyTheme(nextTheme);
    });
  }
}

/**
 * Keeps the CSS custom property `--mobile-header-height` synced to the mobile sticky
 * navbar's actual rendered height so anchor scrolling aligns cleanly below it.
 */
function initMobileHeaderOffset() {
  const root = document.documentElement;
  const header = document.querySelector(".site-header");
  if (!header) {
    return;
  }

  const updateOffset = () => {
    if (window.innerWidth >= 768) {
      root.style.removeProperty("--mobile-header-height");
      return;
    }

    const renderedHeight = header.getBoundingClientRect().height;
    if (renderedHeight > 0) {
      root.style.setProperty("--mobile-header-height", `${renderedHeight}px`);
    }
  };

  updateOffset();

  if (isMobileHeaderObserverBound) {
    return;
  }
  isMobileHeaderObserverBound = true;

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(updateOffset);
    observer.observe(header);
  }
  window.addEventListener("resize", updateOffset, { passive: true });
}

function initApp() {
  initThemeToggle();
  initMobileHeaderOffset();
  initNavigationState();
  initTopScrollNavigation();
  initPrintAction();
  initPlaceholderLinks();
  initPageShowRefresh();
  initVisitorCounter();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}
