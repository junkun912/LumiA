/* ==================================================

   LumiA
   ファイル名：about.js
   バージョン：2.4

   【ファイル概要】
   LumiA紹介ページの動作を管理するJavaScript。

   【主な役割】
   ・モバイルメニューの開閉
   ・メニュー外クリックで閉じる
   ・Escapeキーでメニューを閉じる
   ・スクロールに応じた表示アニメーション
   ・動きを減らす設定への対応

================================================== */

"use strict";

let initializedAboutPage = null;
let aboutController = null;
let aboutObserver = null;

/* ==================================================
   1. 初期化・後片付け
================================================== */

export function cleanupAboutPage() {
  if (aboutController) {
    aboutController.abort();
    aboutController = null;
  }

  if (aboutObserver) {
    aboutObserver.disconnect();
    aboutObserver = null;
  }

  initializedAboutPage = null;
  document.body.classList.remove("about-js-ready");
}

export function initializeAboutPage() {
  const page = document.querySelector(".about-page");

  if (!page) {
    return;
  }

  if (initializedAboutPage === page) {
    return;
  }

  cleanupAboutPage();

  initializedAboutPage = page;
  aboutController = new AbortController();

  initializeMobileMenu(aboutController.signal);
  initializeScrollAnimation(page);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeAboutPage, {
    once: true,
  });
} else {
  initializeAboutPage();
}

/* ==================================================
     2. モバイルメニュー
  ================================================== */

function initializeMobileMenu(signal) {
  const menuButton = document.getElementById("about-menu-button");
  const mobileNavigation = document.getElementById("about-mobile-navigation");

  if (!menuButton || !mobileNavigation) {
    return;
  }

  const navigationLinks = mobileNavigation.querySelectorAll("a");

  if (!navigationLinks.length) {
    return;
  }

  /**
   * メニューを開く
   */
  function openMenu() {
    mobileNavigation.hidden = false;

    menuButton.setAttribute("aria-expanded", "true");
    menuButton.setAttribute("aria-label", "メニューを閉じる");

    // 最初のリンクにフォーカスを移動
    navigationLinks[0].focus();
  }

  /**
   * メニューを閉じる
   */
  function closeMenu(restoreFocus = false) {
    const isExpanded = menuButton.getAttribute("aria-expanded") === "true";

    if (!isExpanded) {
      return;
    }

    mobileNavigation.hidden = true;

    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-label", "メニューを開く");

    // Escapeキーで閉じた場合はボタンにフォーカスを戻す
    if (restoreFocus) {
      menuButton.focus();
    }
  }

  /**
   * メニューの開閉
   */
  menuButton.addEventListener(
    "click",
    () => {
      const isExpanded = menuButton.getAttribute("aria-expanded") === "true";

      if (isExpanded) {
        closeMenu();
      } else {
        openMenu();
      }
    },
    { signal },
  );

  /**
   * メニュー内のリンクを押したら閉じる
   */
  navigationLinks.forEach((link) => {
    link.addEventListener(
      "click",
      () => {
        closeMenu();
      },
      { signal },
    );
  });

  /**
   * Escapeキーで閉じる
   */
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") {
        return;
      }

      closeMenu(true);
    },
    { signal },
  );

  /**
   * メニュー外をクリックしたら閉じる
   */
  document.addEventListener(
    "click",
    (event) => {
      const isExpanded = menuButton.getAttribute("aria-expanded") === "true";

      if (!isExpanded) {
        return;
      }

      const clickedInsideMenu = mobileNavigation.contains(event.target);
      const clickedMenuButton = menuButton.contains(event.target);

      if (!clickedInsideMenu && !clickedMenuButton) {
        closeMenu();
      }
    },
    { signal },
  );

  /**
   * PCサイズに戻った場合はメニューを閉じる
   */
  window.addEventListener(
    "resize",
    () => {
      if (window.innerWidth > 700) {
        closeMenu();
      }
    },
    { signal },
  );
}

/* ==================================================
     3. スクロール表示アニメーション
  ================================================== */

function initializeScrollAnimation(page) {
  const animatedElements = page.querySelectorAll(
    [
      ".about-section",
      ".about-hero__content",
      ".about-hero__mascot",
      ".about-ending__content",
    ].join(","),
  );

  if (!animatedElements.length) {
    return;
  }

  /**
   * 動きを減らす設定が有効な場合は
   * アニメーションを適用しない
   */
  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );

  if (prefersReducedMotion.matches) {
    return;
  }

  /**
   * IntersectionObserverが利用できない場合
   * すべて表示する
   */
  if (!("IntersectionObserver" in window)) {
    animatedElements.forEach((element) => {
      element.classList.add("is-visible");
    });

    return;
  }

  /**
   * アニメーション監視
   */
  aboutObserver = new IntersectionObserver(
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
      rootMargin: "0px 0px -50px 0px",
      threshold: 0.08,
    },
  );

  /**
   * 各要素の監視を開始
   */
  animatedElements.forEach((element) => {
    aboutObserver.observe(element);
  });

  /**
   * CSSアニメーションを有効化
   * 初期化後にクラスを付けることで、
   * JavaScript無効時にコンテンツが消えるのを防ぐ
   */
  requestAnimationFrame(() => {
    if (page.isConnected) {
      document.body.classList.add("about-js-ready");
    }
  });
}
