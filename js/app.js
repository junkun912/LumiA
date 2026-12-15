/*
==================================================
LumiA
ファイル名：app.js
バージョン：3.1

【ファイル概要】
LumiA Webアプリ全体の起動、画面管理、認証状態管理を行う。

【主な役割】
・学校共通認証（OIDC）コールバックの処理
・学校認証／ゲスト利用モードの管理
・ログイン後の利用者情報取得・自動登録
・ログイン後の画面表示
・全画面のSPA遷移
・画面ごとのCSS読み込みと初期化
・ログアウト処理の共通管理
・認証期限切れ時のログイン画面への復帰

【重要】
・アクセストークンは引き続き js/auth.js のメモリ内で管理する。
・認証トークンや利用モードをLocalStorage／SessionStorageへ保存しない。
・画面遷移ではページ全体を再読み込みしない。
・ログアウト後は保護画面を再表示しない。
・画面デザインと各画面のHTML構造は維持する。
・学校共通認証後にGET /users/meを実行する。
・利用者情報の取得に成功してからホーム画面へ進む。

==================================================
*/

"use strict";

// ==================================================
// 1. 共通JavaScript・認証モジュール
// ==================================================

import "./common.js";
import "./error-handler.js";

import { initAuth, getCurrentUser, signOut } from "./auth.js";
import { apiGet } from "./api.js";

// ==================================================
// 2. アプリ基本設定
// ==================================================

const APP_ROOT = document.querySelector("#app");
const PAGE_DIRECTORY = "/pages/";

const PAGE_TITLES = Object.freeze({
  login: "ログイン | LumiA",
  home: "ホーム | LumiA",
  answer: "回答 | LumiA",
  history: "質問履歴 | LumiA",
  about: "LumiAについて | LumiA",
  faq: "よくある質問 | LumiA",
  howto: "使い方 | LumiA",
});

const PROTECTED_PAGES = new Set(["home", "answer", "history"]);
const PUBLIC_PAGES = new Set(["about", "faq", "howto"]);
const QUESTION_STORAGE_KEY = "lumia_current_question";

// ==================================================
// 3. アプリ状態管理
// ==================================================

let currentPage = null;
let currentAuthMode = "none";
let pageLoadSequence = 0;
let logoutInProgress = false;

// ==================================================
// 4. アプリ表示領域の確認
// ==================================================

if (!APP_ROOT) {
  throw new Error("LumiA: アプリ表示領域（#app）が見つかりません。");
}

// ==================================================
// 5. URL・画面名の共通処理
// ==================================================

function createPageUrl(pageName) {
  const url = new URL("/", window.location.origin);
  url.searchParams.set("page", pageName);
  return url;
}

function getPageNameFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const pageName = params.get("page");

  return Object.hasOwn(PAGE_TITLES, pageName) ? pageName : null;
}

function getPageNameFromLink(link) {
  if (!(link instanceof HTMLAnchorElement)) {
    return null;
  }

  if (link.target && link.target !== "_self") {
    return null;
  }

  if (link.hasAttribute("download")) {
    return null;
  }

  let targetUrl;

  try {
    targetUrl = new URL(link.href, document.baseURI);
  } catch {
    return null;
  }

  if (targetUrl.origin !== window.location.origin) {
    return null;
  }

  const match = targetUrl.pathname.match(/^\/pages\/([a-z-]+)\.html$/);

  if (!match) {
    return null;
  }

  const pageName = match[1];

  return Object.hasOwn(PAGE_TITLES, pageName) ? pageName : null;
}

// ==================================================
// 6. ページCSS読み込み
// ==================================================

/**
 * 前の画面専用CSSを取り除く。
 * common.css は全画面で使用するため残す。
 *
 * @param {Set<HTMLLinkElement>} activePageStyles
 * @param {Set<HTMLStyleElement>} activeInlineStyles
 */
function removePreviousPageStyles(activePageStyles, activeInlineStyles) {
  document
    .querySelectorAll('link[data-lumia-page-style="page"]')
    .forEach((link) => {
      if (!activePageStyles.has(link)) {
        link.remove();
      }
    });

  document
    .querySelectorAll('style[data-lumia-page-style="true"]')
    .forEach((style) => {
      if (!activeInlineStyles.has(style)) {
        style.remove();
      }
    });
}

/**
 * HTMLからCSSを読み込む。
 * 読み込み中は現在の画面のCSSを維持する。
 * 最新の画面遷移だけがCSSの切り替えを確定できる。
 *
 * @param {Document} pageDocument 読み込んだHTML
 * @param {number} sequence 画面遷移番号
 * @returns {Promise<{activePageStyles: Set<HTMLLinkElement>, activeInlineStyles: Set<HTMLStyleElement>} | null>}
 */
async function loadPageStyles(pageDocument, sequence) {
  const activePageStyles = new Set();
  const activeInlineStyles = new Set();
  const pendingLinks = new Set();
  const pendingInlineStyles = new Set();

  // この処理が古くなった場合、自分が追加したCSSだけを削除する。
  const cleanupPendingStyles = () => {
    pendingLinks.forEach((link) => link.remove());
    pendingInlineStyles.forEach((style) => style.remove());
  };

  try {
    const styles = [...pageDocument.querySelectorAll('link[rel="stylesheet"]')];

    // 遷移先のCSSを先に読み込む。
    for (const sourceLink of styles) {
      if (sequence !== pageLoadSequence) {
        cleanupPendingStyles();
        return null;
      }

      const href = sourceLink.getAttribute("href");

      if (!href) {
        continue;
      }

      const absoluteUrl = new URL(href, document.baseURI).href;
      const isCommonStyle = new URL(absoluteUrl).pathname.endsWith(
        "/common.css",
      );

      const existingLink = [
        ...document.querySelectorAll('link[rel="stylesheet"]'),
      ].find(
        (link) =>
          link.href === absoluteUrl &&
          link.dataset.lumiaPageStyle !== "pending",
      );

      if (existingLink) {
        if (isCommonStyle) {
          existingLink.dataset.lumiaPageStyle = "common";
        } else {
          activePageStyles.add(existingLink);
        }

        continue;
      }

      const link = document.createElement("link");

      link.rel = "stylesheet";
      link.href = absoluteUrl;
      link.dataset.lumiaPageStyle = "pending";

      pendingLinks.add(link);

      await new Promise((resolve, reject) => {
        link.onload = resolve;

        link.onerror = () => {
          reject(new Error("CSSの読み込みに失敗しました。"));
        };

        document.head.appendChild(link);
      });

      if (sequence !== pageLoadSequence) {
        cleanupPendingStyles();
        return null;
      }

      if (isCommonStyle) {
        link.dataset.lumiaPageStyle = "common";
        pendingLinks.delete(link);
      } else {
        activePageStyles.add(link);
      }
    }

    // HTMLのhead内に定義されている画面専用styleを準備する。
    const inlineStyles = [...pageDocument.querySelectorAll("style")];

    inlineStyles.forEach((sourceStyle) => {
      const style = document.createElement("style");

      style.textContent = sourceStyle.textContent;
      style.dataset.lumiaPageStyle = "pending";

      document.head.appendChild(style);

      pendingInlineStyles.add(style);
      activeInlineStyles.add(style);
    });

    if (sequence !== pageLoadSequence) {
      cleanupPendingStyles();
      return null;
    }

    // 新しい画面のCSSを有効な状態にする。
    activePageStyles.forEach((link) => {
      link.dataset.lumiaPageStyle = "page";
    });

    activeInlineStyles.forEach((style) => {
      style.dataset.lumiaPageStyle = "true";
    });

    // 古いCSSの削除は、遷移先HTMLを表示した後に行う。
    // ここでは新しい画面のCSSを有効にするだけにする。
    return {
      activePageStyles,
      activeInlineStyles,
    };
  } catch (error) {
    cleanupPendingStyles();
    throw error;
  }
}

// ==================================================
// 7. ページ情報の反映
// ==================================================

/**
 * HTMLからページ情報を反映する。
 *
 * @param {Document} pageDocument 読み込んだHTML
 */
function updatePageInformation(pageDocument) {
  document.title = pageDocument.title || "LumiA";

  const description = pageDocument.querySelector('meta[name="description"]');

  if (description) {
    let currentDescription = document.querySelector('meta[name="description"]');

    if (!currentDescription) {
      currentDescription = document.createElement("meta");
      currentDescription.name = "description";
      document.head.appendChild(currentDescription);
    }

    currentDescription.content = description.content;
  }

  const themeColor = pageDocument.querySelector('meta[name="theme-color"]');

  if (themeColor) {
    let currentThemeColor = document.querySelector('meta[name="theme-color"]');

    if (!currentThemeColor) {
      currentThemeColor = document.createElement("meta");
      currentThemeColor.name = "theme-color";
      document.head.appendChild(currentThemeColor);
    }

    currentThemeColor.content = themeColor.content;
  }

  const favicon = pageDocument.querySelector('link[rel="icon"]');

  if (favicon) {
    let currentFavicon = document.querySelector('link[rel="icon"]');

    if (!currentFavicon) {
      currentFavicon = document.createElement("link");
      currentFavicon.rel = "icon";
      document.head.appendChild(currentFavicon);
    }

    currentFavicon.href = new URL(
      favicon.getAttribute("href"),
      document.baseURI,
    ).href;
  }
}

// ==================================================
// 8. 現在の画面の後片付け
// ==================================================

async function cleanupCurrentPage() {
  if (currentPage === "about") {
    const module = await import("./about.js");
    module.cleanupAboutPage();
  }

  if (currentPage === "howto") {
    const module = await import("./howto.js");
    module.cleanupHowtoPage();
  }
}

// ==================================================
// 9. 画面ごとのJavaScript初期化
// ==================================================

async function initializePageModule(pageName, sequence) {
  if (pageName === "login") {
    const module = await import("./login.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeLoginPage();
    return;
  }

  if (pageName === "home") {
    const module = await import("./home.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeHomePage();
    return;
  }

  if (pageName === "answer") {
    const module = await import("./answer.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeAnswerPage();
    return;
  }

  if (pageName === "history") {
    const module = await import("./history.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeHistory();
    return;
  }

  if (pageName === "about") {
    const module = await import("./about.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeAboutPage();
    return;
  }

  if (pageName === "faq") {
    const module = await import("./faq.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeFaqPage();
    return;
  }

  if (pageName === "howto") {
    const module = await import("./howto.js");

    if (sequence !== pageLoadSequence) {
      return;
    }

    module.initializeHowtoPage();
  }
}

// ==================================================
// 10. ページ読み込みと表示
// ==================================================

/**
 * 指定されたページを読み込んで表示する。
 *
 * @param {string} pageName ページ名
 * @returns {Promise<boolean>}
 */
async function loadPage(pageName) {
  if (!Object.hasOwn(PAGE_TITLES, pageName)) {
    throw new Error("LumiA: 指定されたページは存在しません。");
  }

  const sequence = ++pageLoadSequence;

  try {
    const response = await fetch(`${PAGE_DIRECTORY}${pageName}.html`, {
      cache: "no-cache",
    });

    if (!response.ok) {
      throw new Error(`ページの読み込みに失敗しました: ${response.status}`);
    }

    const html = await response.text();
    const parser = new DOMParser();
    const pageDocument = parser.parseFromString(html, "text/html");

    const loadedStyles = await loadPageStyles(pageDocument, sequence);

    if (!loadedStyles || sequence !== pageLoadSequence) {
      return false;
    }

    await cleanupCurrentPage();

    if (sequence !== pageLoadSequence) {
      return false;
    }

    updatePageInformation(pageDocument);

    // 遷移先のHTMLに切り替える。
    APP_ROOT.innerHTML = pageDocument.body.innerHTML;
    document.body.className = pageDocument.body.className;
    currentPage = pageName;

    // 遷移先HTMLへの切り替えが完了してから、
    // 前の画面のCSSを削除する。
    removePreviousPageStyles(
      loadedStyles.activePageStyles,
      loadedStyles.activeInlineStyles,
    );

    if (typeof window.LumiaInitializeCommonUI === "function") {
      window.LumiaInitializeCommonUI();
    }

    await initializePageModule(pageName, sequence);

    if (sequence !== pageLoadSequence) {
      return false;
    }

    window.scrollTo({
      top: 0,
      left: 0,
      behavior: "auto",
    });

    return true;
  } catch (error) {
    if (sequence !== pageLoadSequence) {
      return false;
    }

    console.error("LumiA: ページ表示エラー", error);

    APP_ROOT.textContent = "画面の読み込みに失敗しました。";

    throw error;
  }
}

// ==================================================
// 11. 画面遷移
// ==================================================

/**
 * 画面を切り替える。
 *
 * @param {string} pageName
 * @param {{replace?: boolean, updateHistory?: boolean}} options
 * @returns {Promise<boolean>}
 */
async function navigateTo(
  pageName,
  { replace = false, updateHistory = true } = {},
) {
  if (!Object.hasOwn(PAGE_TITLES, pageName)) {
    throw new Error("LumiA: 指定された画面は存在しません。");
  }

  // 学校認証／ゲスト利用が必要な画面を保護する。
  if (PROTECTED_PAGES.has(pageName) && currentAuthMode === "none") {
    currentAuthMode = "none";

    const loginLoaded = await loadPage("login");

    if (loginLoaded) {
      // 保護画面のURLが履歴に残らないよう、必ずログインURLへ置き換える。
      window.history.replaceState(
        { page: "login" },
        document.title,
        createPageUrl("login"),
      );
    }

    return false;
  }

  const loaded = await loadPage(pageName);

  if (!loaded) {
    return false;
  }

  if (updateHistory) {
    const method = replace ? "replaceState" : "pushState";

    window.history[method](
      { page: pageName },
      document.title,
      createPageUrl(pageName),
    );
  }

  return true;
}

/**
 * ログイン画面を表示する。
 */
async function showLogin({ replaceHistory = true } = {}) {
  currentAuthMode = "none";

  const loaded = await loadPage("login");

  if (loaded) {
    window.history.replaceState(
      { page: "login" },
      document.title,
      createPageUrl("login"),
    );
  }

  return loaded;
}

/**
 * ホーム画面を表示する。
 *
 * @param {{authMode?: "school"|"guest"}} options
 */
async function showHome({ authMode } = {}) {
  if (authMode === "school" || authMode === "guest") {
    currentAuthMode = authMode;
  }

  return navigateTo("home");
}

// ==================================================
// 12. ログアウト処理
// ==================================================

/**
 * LumiA専用ログアウト確認モーダル
 */
function showLogoutConfirmDialog() {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");

    dialog.className = "lumia-logout-dialog";
    dialog.setAttribute("aria-labelledby", "lumia-logout-title");
    dialog.setAttribute("aria-describedby", "lumia-logout-description");

    dialog.innerHTML = `
      <div class="lumia-logout-dialog__inner">
        <div class="lumia-logout-dialog__ornament" aria-hidden="true">
          <span></span>
          <span class="lumia-logout-dialog__ornament-mark">L</span>
          <span></span>
        </div>

        <p class="lumia-logout-dialog__eyebrow">LUMIA ACCOUNT</p>

        <h2 class="lumia-logout-dialog__title" id="lumia-logout-title">
          ログアウトしますか？
        </h2>

        <p class="lumia-logout-dialog__description" id="lumia-logout-description">
          LumiAの利用を終了します。<br />
          また利用するときは、再度ログインしてください。
        </p>

        <div class="lumia-logout-dialog__actions">
          <button
            class="lumia-logout-dialog__button lumia-logout-dialog__button--cancel"
            type="button"
            data-lumia-dialog-cancel
          >
            キャンセル
          </button>

          <button
            class="lumia-logout-dialog__button lumia-logout-dialog__button--confirm"
            type="button"
            data-lumia-dialog-confirm
          >
            ログアウト
          </button>
        </div>
      </div>
    `;

    const cancelButton = dialog.querySelector("[data-lumia-dialog-cancel]");
    const confirmButton = dialog.querySelector("[data-lumia-dialog-confirm]");

    cancelButton.addEventListener("click", () => {
      dialog.close("cancel");
    });

    confirmButton.addEventListener("click", () => {
      dialog.close("logout");
    });

    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        dialog.close("cancel");
      }
    });

    dialog.addEventListener(
      "close",
      () => {
        const confirmed = dialog.returnValue === "logout";
        dialog.remove();
        resolve(confirmed);
      },
      { once: true },
    );

    document.body.appendChild(dialog);
    dialog.showModal();
    cancelButton.focus();
  });
}

async function handleLogout(button) {
  if (logoutInProgress) {
    return;
  }

  if (currentAuthMode !== "school" && currentAuthMode !== "guest") {
    await showLogin();
    return;
  }

  // ログアウト前に確認する
  const confirmed = await showLogoutConfirmDialog();

  if (!confirmed) {
    return;
  }

  logoutInProgress = true;

  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "ログアウト中…";

  const wasSchoolLogin = currentAuthMode === "school";

  // ログアウト開始時点で、LumiA側の保護画面を無効化する。
  // OIDC側への移動に失敗した場合や、ブラウザーの戻る操作でも
  // 認証済み画面を再表示しないよう、先に状態と質問データを消去する。
  currentAuthMode = "none";
  sessionStorage.removeItem(QUESTION_STORAGE_KEY);

  try {
    if (wasSchoolLogin) {
      // OIDC側へ移動する。戻り先のURLでアプリはログイン画面から再起動する。
      await signOut({ scope: "all" });
      return;
    }

    // ゲスト利用の場合はLumiA内の状態だけを終了する。
    await signOut({ scope: "application" });

    await showLogin();
  } catch (error) {
    console.error(
      "LumiA: ログアウトに失敗しました。",
      error?.name || "LogoutError",
    );

    // OIDC側の通信に失敗しても、LumiA内の画面はログイン状態に戻す。
    currentAuthMode = "none";
    sessionStorage.removeItem(QUESTION_STORAGE_KEY);

    try {
      await showLogin();
    } catch (navigationError) {
      console.error(
        "LumiA: ログイン画面へ戻れませんでした。",
        navigationError?.name || "NavigationError",
      );
    }

    window.alert(
      wasSchoolLogin
        ? "LumiAからログアウトしましたが、学校共通認証側のログアウトを確認できませんでした。学校側のセッションが残っている可能性があります。"
        : "ログアウト処理で問題が発生しました。もう一度ログイン画面から操作してください。",
    );
  } finally {
    logoutInProgress = false;
  }
}

// ==================================================
// 13. 共通クリック処理
// ==================================================

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }

  // ログアウトボタン
  const logoutButton = event.target.closest("[data-lumia-logout]");

  if (logoutButton) {
    event.preventDefault();
    void handleLogout(logoutButton);
    return;
  }

  // 通常のリンク
  const link = event.target.closest("a[href]");

  if (!link) {
    return;
  }

  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  const pageName = getPageNameFromLink(link);

  if (!pageName) {
    return;
  }

  event.preventDefault();

  navigateTo(pageName).catch((error) => {
    console.error("LumiA: 画面遷移に失敗しました。", error);
  });
});

// ==================================================
// 14. ブラウザーの戻る／進む操作
// ==================================================

window.addEventListener("popstate", () => {
  const pageName = getPageNameFromLocation();

  if (!pageName) {
    showLogin().catch((error) => {
      console.error("LumiA: ログイン画面へ戻れませんでした。", error);
    });

    return;
  }

  navigateTo(pageName, {
    updateHistory: false,
  }).catch((error) => {
    console.error("LumiA: 履歴からの画面復元に失敗しました。", error);
  });
});

// ==================================================
// 15. 認証期限切れ
// ==================================================

window.addEventListener("school-auth-expired", () => {
  currentAuthMode = "none";
  sessionStorage.removeItem(QUESTION_STORAGE_KEY);

  showLogin().catch((error) => {
    console.error("LumiA: 認証期限切れ後の画面切り替えに失敗しました。", error);
  });
});

// ==================================================
// 16. 外部画面との連携
// ==================================================

window.LumiaApp = {
  showLogin,

  showHome,

  showPage: (pageName) => navigateTo(pageName),

  getCurrentPage: () => currentPage,

  getAuthMode: () => currentAuthMode,
};

// ==================================================
// 17. 認証コールバック処理
// ==================================================

async function handleAuthCallback() {
  try {
    // --------------------------------------------------
    // 1. 学校共通認証
    // --------------------------------------------------

    await initAuth();

    const user = getCurrentUser();

    if (!user) {
      await showLogin();
      return;
    }

    // --------------------------------------------------
    // 2. LumiA利用者情報の取得・自動登録
    // --------------------------------------------------

    let userResponse;

    try {
      userResponse = await apiGet("users/me");

      // APIレスポンスの形式を確認
      if (
        !userResponse ||
        !userResponse.user ||
        typeof userResponse.user.userId !== "string"
      ) {
        throw new Error("利用者情報のレスポンス形式が正しくありません。");
      }

      // 学校共通認証のsubとLumiAのuserIdを照合
      if (userResponse.user.userId !== user.sub) {
        throw new Error("認証ユーザーとLumiA利用者情報が一致しません。");
      }
    } catch (error) {
      currentAuthMode = "none";

      console.error("LumiA: 利用者情報の取得・登録に失敗しました。", {
        name: error?.name || "Error",
        code: error?.code || "UNKNOWN",
        status: error?.status || 0,
      });

      await showLogin();

      window.alert(
        "LumiAの利用者情報を確認できませんでした。\n" +
          "時間をおいて再度ログインしてください。\n\n" +
          "問題が続く場合は、管理者にお問い合わせください。",
      );

      return;
    }

    // --------------------------------------------------
    // 3. ホーム画面へ移動
    // --------------------------------------------------

    currentAuthMode = "school";

    await showHome({
      authMode: "school",
    });
  } catch (error) {
    currentAuthMode = "none";

    console.error("LumiA: 学校共通認証の処理に失敗しました。", {
      name: error?.name || "Error",
      code: error?.code || "UNKNOWN",
    });

    await showLogin();
  }
}

// ==================================================
// 18. アプリ起動処理
// ==================================================

async function startApp() {
  // OIDC認証コールバックからの復帰
  if (window.location.pathname === "/auth/callback") {
    await handleAuthCallback();
    return;
  }

  // リロード後はメモリ内の認証情報が存在しないため、
  // 保護画面ではなくログイン画面へ戻す。
  currentAuthMode = "none";

  const requestedPage = getPageNameFromLocation();

  // 説明・FAQ・使い方は未ログインでも閲覧できる。
  if (requestedPage && PUBLIC_PAGES.has(requestedPage)) {
    await navigateTo(requestedPage, { replace: true });
    return;
  }

  await showLogin();
}

// ==================================================
// 19. アプリ起動
// ==================================================

startApp().catch((error) => {
  console.error("LumiA: アプリの起動に失敗しました。", error);

  APP_ROOT.textContent =
    "LumiAの起動に失敗しました。ページを再読み込みしてください。";
});
