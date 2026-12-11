/**
 * ==================================================
 * LumiA
 * ファイル名：howto.js
 * バージョン：3.1
 *
 * 【機能】
 * ・スクロールに合わせたフェードアップ表示
 * ・カードの時間差表示
 * ・一度表示した要素は表示状態を維持
 * ・IntersectionObserverによる軽量な監視
 * ・動きを減らす設定への対応
 * ・SPA画面切り替え時の監視とイベントの解除
 *
 * ==================================================
 */

"use strict";

let initializedHowtoPage = null;
let activeHowtoObserver = null;
let activeMotionQuery = null;
let activeMotionHandler = null;

/**
 * Howto画面の監視とイベントを解除する。
 */
export function cleanupHowtoPage() {
  if (activeHowtoObserver) {
    activeHowtoObserver.disconnect();
    activeHowtoObserver = null;
  }

  if (activeMotionQuery && activeMotionHandler) {
    if (typeof activeMotionQuery.removeEventListener === "function") {
      activeMotionQuery.removeEventListener("change", activeMotionHandler);
    } else if (typeof activeMotionQuery.removeListener === "function") {
      activeMotionQuery.removeListener(activeMotionHandler);
    }
  }

  activeMotionQuery = null;
  activeMotionHandler = null;
  initializedHowtoPage = null;
}

/**
 * Howto画面を初期化する。
 */
export function initializeHowtoPage() {
  const page = document.querySelector(".howto-page");

  if (!page) {
    return;
  }

  if (initializedHowtoPage === page) {
    return;
  }

  cleanupHowtoPage();
  initializedHowtoPage = page;
  page.dataset.revealInitialized = "true";

  const reduceMotionQuery = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );

  const revealElements = page.querySelectorAll("[data-reveal]");

  if (!revealElements.length) {
    return;
  }

  if (reduceMotionQuery.matches || !("IntersectionObserver" in window)) {
    revealElements.forEach((element) => {
      element.classList.add("is-visible");
    });

    return;
  }

  const setStaggerDelay = (selector, delay = 110) => {
    const groups = page.querySelectorAll(selector);

    groups.forEach((group) => {
      const cards = Array.from(group.children).filter((child) =>
        child.hasAttribute("data-reveal"),
      );

      cards.forEach((card, index) => {
        card.style.setProperty("--howto-reveal-delay", `${index * delay}ms`);
      });
    });
  };

  setStaggerDelay(".howto-steps__list", 120);
  setStaggerDelay(".howto-tips__grid", 120);

  activeHowtoObserver = new IntersectionObserver(
    (entries, currentObserver) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) {
          return;
        }

        entry.target.classList.add("is-visible");
        currentObserver.unobserve(entry.target);
      });
    },
    {
      root: null,
      rootMargin: "0px 0px -8% 0px",
      threshold: 0.12,
    },
  );

  revealElements.forEach((element) => {
    element.classList.add("howto-reveal");
    activeHowtoObserver.observe(element);
  });

  activeMotionQuery = reduceMotionQuery;

  activeMotionHandler = (event) => {
    if (!event.matches) {
      return;
    }

    if (activeHowtoObserver) {
      activeHowtoObserver.disconnect();
      activeHowtoObserver = null;
    }

    revealElements.forEach((element) => {
      element.classList.add("is-visible");
    });
  };

  if (typeof reduceMotionQuery.addEventListener === "function") {
    reduceMotionQuery.addEventListener("change", activeMotionHandler);
  } else if (typeof reduceMotionQuery.addListener === "function") {
    reduceMotionQuery.addListener(activeMotionHandler);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeHowtoPage, {
    once: true,
  });
} else {
  initializeHowtoPage();
}
