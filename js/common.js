/*
==================================================
LumiA
ファイル名：common.js
バージョン：2.2

【ファイル概要】
LumiA全体で使用する共通UIの初期化と管理を行う。

【主な役割】
・共通メニューの初期化
・メニューの開閉制御
・メニューのレスポンシブ対応
・SPA画面切り替え後の共通UI再初期化
・アクセシビリティ対応

【認証ユーザー表示について】
・学校認証ユーザーのプロフィール管理はapp.jsが担当する。
・プロフィールの描画もapp.jsが担当する。
・common.jsではプロフィール情報を保持しない。
・common.cssのlumia-school-profileスタイルを使用する。
・ログアウト時のプロフィール削除はapp.jsが担当する。

==================================================
*/

(() => {
  "use strict";

  // ==================================================
  // 1. 基本設定
  // ==================================================

  const MENU_BREAKPOINT = 600;

  // 初期化済みメニューを管理
  const initializedMenus = new WeakSet();

  // メニューイベント管理
  let activeController = null;

  // ==================================================
  // 2. 共通UI初期化
  // ==================================================

  function initializeCommonUI() {
    const menuToggle = document.getElementById("menu-toggle");
    const sideMenu = document.getElementById("side-menu");
    const menuOverlay = document.getElementById("menu-overlay");

    // メニュー要素が存在しない画面では終了
    if (!menuToggle || !sideMenu || !menuOverlay) {
      return;
    }

    // 同じメニューへの二重初期化を防止
    if (initializedMenus.has(menuToggle)) {
      return;
    }

    // 前回のイベント管理を解除
    if (activeController) {
      activeController.abort();
    }

    activeController = new AbortController();

    const signal = activeController.signal;

    // アクセシビリティ設定
    menuToggle.setAttribute("aria-controls", "side-menu");

    // 初期状態を設定
    initializeMenuState(menuToggle, sideMenu, menuOverlay);

    // メニューイベントを設定
    setupMenuEvents(menuToggle, sideMenu, menuOverlay, signal);

    // レスポンシブ対応
    setupResponsiveMenu(menuToggle, sideMenu, menuOverlay, signal);

    // 初期化済みとして登録
    initializedMenus.add(menuToggle);
  }

  // ==================================================
  // 3. メニューの初期状態
  // ==================================================

  function initializeMenuState(menuToggle, sideMenu, menuOverlay) {
    menuToggle.classList.remove("is-open");
    sideMenu.classList.remove("is-open");
    menuOverlay.classList.remove("is-open");

    document.body.classList.remove("is-menu-open");

    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "メニューを開く");

    sideMenu.setAttribute("aria-hidden", "true");
    menuOverlay.setAttribute("aria-hidden", "true");
  }

  // ==================================================
  // 4. メニューを開く
  // ==================================================

  function openMenu(menuToggle, sideMenu, menuOverlay) {
    if (sideMenu.classList.contains("is-open")) {
      return;
    }

    menuToggle.classList.add("is-open");
    sideMenu.classList.add("is-open");
    menuOverlay.classList.add("is-open");

    document.body.classList.add("is-menu-open");

    menuToggle.setAttribute("aria-expanded", "true");
    menuToggle.setAttribute("aria-label", "メニューを閉じる");

    sideMenu.setAttribute("aria-hidden", "false");
    menuOverlay.setAttribute("aria-hidden", "false");

    // 最初のメニューリンクへフォーカス
    const firstMenuLink = sideMenu.querySelector("a[href]");

    if (firstMenuLink) {
      firstMenuLink.focus();
    } else if (sideMenu.hasAttribute("tabindex")) {
      sideMenu.focus();
    }
  }

  // ==================================================
  // 5. メニューを閉じる
  // ==================================================

  function closeMenu(menuToggle, sideMenu, menuOverlay, restoreFocus = false) {
    if (!sideMenu.classList.contains("is-open")) {
      return;
    }

    menuToggle.classList.remove("is-open");
    sideMenu.classList.remove("is-open");
    menuOverlay.classList.remove("is-open");

    document.body.classList.remove("is-menu-open");

    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "メニューを開く");

    sideMenu.setAttribute("aria-hidden", "true");
    menuOverlay.setAttribute("aria-hidden", "true");

    // 必要に応じてメニューボタンへフォーカスを戻す
    if (restoreFocus) {
      menuToggle.focus();
    }
  }

  // ==================================================
  // 6. メニューの開閉
  // ==================================================

  function toggleMenu(menuToggle, sideMenu, menuOverlay) {
    if (sideMenu.classList.contains("is-open")) {
      closeMenu(menuToggle, sideMenu, menuOverlay, true);
    } else {
      openMenu(menuToggle, sideMenu, menuOverlay);
    }
  }

  // ==================================================
  // 7. メニューイベント
  // ==================================================

  function setupMenuEvents(menuToggle, sideMenu, menuOverlay, signal) {
    // メニューボタン
    menuToggle.addEventListener(
      "click",
      () => {
        toggleMenu(menuToggle, sideMenu, menuOverlay);
      },
      { signal },
    );

    // オーバーレイをクリックして閉じる
    menuOverlay.addEventListener(
      "click",
      () => {
        closeMenu(menuToggle, sideMenu, menuOverlay, true);
      },
      { signal },
    );

    // メニュー内のリンクをクリックしたら閉じる
    sideMenu.addEventListener(
      "click",
      (event) => {
        const link = event.target.closest("a[href]");

        if (!link || !sideMenu.contains(link)) {
          return;
        }

        closeMenu(menuToggle, sideMenu, menuOverlay);
      },
      { signal },
    );

    // Escapeキーで閉じる
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && sideMenu.classList.contains("is-open")) {
          closeMenu(menuToggle, sideMenu, menuOverlay, true);
        }
      },
      { signal },
    );
  }

  // ==================================================
  // 8. レスポンシブ対応
  // ==================================================

  function setupResponsiveMenu(menuToggle, sideMenu, menuOverlay, signal) {
    const mediaQuery = window.matchMedia(
      `(min-width: ${MENU_BREAKPOINT + 1}px)`,
    );

    // PC表示へ切り替わった場合はメニューを閉じる
    const handleBreakpointChange = (event) => {
      if (event.matches && sideMenu.classList.contains("is-open")) {
        closeMenu(menuToggle, sideMenu, menuOverlay);
      }
    };

    // 新しいブラウザー
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleBreakpointChange, { signal });
    } else {
      // 古いブラウザー向け
      mediaQuery.addListener(handleBreakpointChange);

      // AbortControllerによる解除に対応
      signal.addEventListener(
        "abort",
        () => {
          mediaQuery.removeListener(handleBreakpointChange);
        },
        { once: true },
      );
    }
  }

  // ==================================================
  // 9. 外部公開
  // ==================================================

  // app.jsから共通UIを初期化できるようにする
  window.LumiaInitializeCommonUI = initializeCommonUI;

  // ==================================================
  // 10. 通常ページでの初期化
  // ==================================================

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeCommonUI, {
      once: true,
    });
  } else {
    initializeCommonUI();
  }
})();
