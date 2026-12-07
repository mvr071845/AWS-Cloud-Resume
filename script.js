/**
 * Shared client-side logic for AWS Cloud Resume Challenge — Group 16
 * Handles:
 *  1. AWS API Gateway live visitor counter fetch with graceful local preview fallback
 *  2. Navigation active section state tracking (scrollspy / hash sync)
 *  3. Resume page Print / Save PDF button interaction
 */

const API_ENDPOINT = "YOUR_API_GATEWAY_INVOKE_URL";
const LOCAL_FALLBACK_LABEL = "1 (Local Preview)";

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
 * Fetches the live visitor count or applies a clean fallback label on local preview / failure.
 */
async function initVisitorCounter() {
  const countEl = document.getElementById("visitor-count");
  if (!countEl) {
    return;
  }

  if (!isEndpointConfigured(API_ENDPOINT)) {
    countEl.textContent = LOCAL_FALLBACK_LABEL;
    countEl.dataset.state = "preview";
    return;
  }

  try {
    const fetchOptions = {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    };

    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      fetchOptions.signal = AbortSignal.timeout(6000);
    }

    const response = await fetch(API_ENDPOINT, fetchOptions);
    if (!response.ok) {
      throw new Error(`Visitor counter HTTP ${response.status}`);
    }

    const data = await response.json();
    const count = extractVisitorCount(data);

    if (count === null) {
      throw new Error("Visitor counter payload missing 'views' or 'count'");
    }

    countEl.dataset.state = "live";
    renderVisitorCount(countEl, count);
  } catch {
    countEl.textContent = LOCAL_FALLBACK_LABEL;
    countEl.dataset.state = "fallback";
  }
}

/**
 * Manages active state on main hub navigation jump links via click, hashchange, and IntersectionObserver.
 */
function initNavigationState() {
  const navLinks = Array.from(document.querySelectorAll('.site-nav-list a[href^="#"]'));
  if (navLinks.length === 0) {
    return;
  }

  const sectionsById = new Map();
  for (const link of navLinks) {
    const id = link.getAttribute("href")?.slice(1);
    if (!id) continue;
    const target = document.getElementById(id);
    if (target) {
      sectionsById.set(id, { link, target });
    }
  }

  if (sectionsById.size === 0) {
    return;
  }

  function setActiveLink(activeId) {
    for (const [id, entry] of sectionsById.entries()) {
      if (id === activeId) {
        entry.link.setAttribute("aria-current", "location");
        entry.link.classList.add("is-active");
      } else {
        entry.link.removeAttribute("aria-current");
        entry.link.classList.remove("is-active");
      }
    }
  }

  const initialHashId = window.location.hash.slice(1);
  if (sectionsById.has(initialHashId)) {
    setActiveLink(initialHashId);
  }

  for (const [id, entry] of sectionsById.entries()) {
    entry.link.addEventListener("click", () => {
      setActiveLink(id);
    });
  }

  window.addEventListener("hashchange", () => {
    const hashId = window.location.hash.slice(1);
    if (sectionsById.has(hashId)) {
      setActiveLink(hashId);
    }
  });

  if (typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .toSorted((a, b) => b.intersectionRatio - a.intersectionRatio);

        if (visible.length > 0) {
          setActiveLink(visible[0].target.id);
        }
      },
      {
        rootMargin: "-25% 0px -55% 0px",
        threshold: [0.1, 0.35, 0.6],
      },
    );

    for (const { target } of sectionsById.values()) {
      observer.observe(target);
    }
  }
}

/**
 * Wires Print / Save PDF buttons on individual resume pages.
 */
function initPrintAction() {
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
  const placeholderLinks = document.querySelectorAll('a[href="#"]');
  for (const link of placeholderLinks) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initNavigationState();
  initPrintAction();
  initPlaceholderLinks();
  initVisitorCounter();
});
