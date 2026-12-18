/*
==================================================
LumiA
ファイル名：app.js
バージョン：3.3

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
・各ページに#appがない場合はbodyの内容を表示する。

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
let currentSchoolProfile = null;

// ==================================================
// 4. 学校認証プロフィール管理
// ==================================================

/** UserInfoのrolesから表示用ロール名を取得する。 */
function getDisplayRole(roles) {
  if (!Array.isArray(roles)) return "";

  const normalizedRoles = roles
    .filter((role) => typeof role === "string")
    .map((role) => role.trim())
    .filter(Boolean);

  if (normalizedRoles.includes("Students")) return "学生";

  const instructorRole = normalizedRoles.find((role) => {
    const normalized = role.toLowerCase();

    return (
      role === "指導員" ||
      normalized === "instructor" ||
      normalized === "instructors" ||
      normalized === "teacher" ||
      normalized === "teachers"
    );
  });

  if (instructorRole) return "指導員";

  // 学生・指導員以外のロールは表示しない。
  return "";
}

/** プロフィールはJavaScriptメモリ内だけに保持する。 */
function setSchoolProfile(user) {
  const name = typeof user?.name === "string" ? user.name.trim() : "";
  const role = getDisplayRole(user?.roles);

  currentSchoolProfile = name && role ? Object.freeze({ name, role }) : null;
}

function clearSchoolProfile() {
  currentSchoolProfile = null;
}

/** 学校認証ユーザーのプロフィールを共通CSSの表示要素に反映する。 */
function renderSchoolProfile() {
  const profileId = "lumia-school-profile";
  let profileElement = document.getElementById(profileId);

  if (currentAuthMode !== "school" || !currentSchoolProfile) {
    profileElement?.remove();
    return;
  }

  if (!profileElement) {
    profileElement = document.createElement("div");
    profileElement.id = profileId;
    profileElement.className = "lumia-school-profile";
    profileElement.setAttribute("aria-label", "ログイン中のユーザー");

    const nameElement = document.createElement("span");
    nameElement.className = "lumia-school-profile__name";
    nameElement.dataset.profileName = "true";

    const roleElement = document.createElement("span");
    roleElement.className = "lumia-school-profile__role";
    roleElement.dataset.profileRole = "true";

    profileElement.append(nameElement, roleElement);
    document.body.appendChild(profileElement);
  }

  profileElement.querySelector("[data-profile-name]").textContent =
    currentSchoolProfile.name;

  profileElement.querySelector("[data-profile-role]").textContent =
    currentSchoolProfile.role;
}

// ==================================================
// 5. アプリ表示領域の確認
// ==================================================

if (!APP_ROOT) {
  throw new Error("LumiA: アプリ表示領域（#app）が見つかりません。");
}

// ==================================================
// 6. URL・画面名の共通処理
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

/**
 * ページ名から読み込み対象HTMLのURLを取得する。
 *
 * @param {string} pageName ページ名
 * @returns {string}
 */
function createPageFileUrl(pageName) {
  return new URL(`${PAGE_DIRECTORY}${pageName}.html`, window.location.origin)
    .href;
}

// ==================================================
// 7. ページCSS読み込み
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
 * @param {string} pageUrl 読み込んだHTMLのURL
 * @returns {Promise<{activePageStyles: Set<HTMLLinkElement>, activeInlineStyles: Set<HTMLStyleElement>} | null>}
 */
async function loadPageStyles(pageDocument, sequence, pageUrl) {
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

      // 読み込み元HTMLのURLを基準にCSSのURLを解決する。
      const absoluteUrl = new URL(href, pageUrl).href;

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
// 8. ページ情報の反映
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
}

// ==================================================
// 9. ページ初期化
// ==================================================

/**
 * ページHTML内のscriptを実行する。
 *
 * @param {Document} pageDocument 読み込んだHTML
 * @param {number} sequence 画面遷移番号
 * @param {string} pageUrl 読み込んだHTMLのURL
 */
async function initializePageScripts(pageDocument, sequence, pageUrl) {
  const scripts = [...pageDocument.querySelectorAll("script")];

  for (const sourceScript of scripts) {
    if (sequence !== pageLoadSequence) {
      return;
    }

    const script = document.createElement("script");

    // 元のscript属性を引き継ぐ。
    [...sourceScript.attributes].forEach((attribute) => {
      script.setAttribute(attribute.name, attribute.value);
    });

    const source = sourceScript.getAttribute("src");

    if (source) {
      // 読み込み元HTMLのURLを基準にscriptのURLを解決する。
      script.src = new URL(source, pageUrl).href;

      await new Promise((resolve, reject) => {
        script.onload = resolve;

        script.onerror = () => {
          reject(new Error("ページスクリプトの読み込みに失敗しました。"));
        };

        document.body.appendChild(script);
      });
    } else {
      script.textContent = sourceScript.textContent;
      document.body.appendChild(script);
    }
  }
}

// ==================================================
// 10. ページ読み込み
// ==================================================

/**
 * 指定されたページを読み込み、アプリ内に表示する。
 *
 * @param {string} pageName ページ名
 * @returns {Promise<boolean>}
 */
async function loadPage(pageName) {
  const sequence = ++pageLoadSequence;

  try {
    const pageUrl = createPageFileUrl(pageName);

    const response = await fetch(pageUrl, {
      cache: "no-cache",
    });

    if (!response.ok) {
      throw new Error(`ページ読み込みに失敗しました。HTTP ${response.status}`);
    }

    const html = await response.text();

    if (sequence !== pageLoadSequence) {
      return false;
    }

    const parser = new DOMParser();
    const pageDocument = parser.parseFromString(html, "text/html");

    // 遷移先ページのCSSを先に読み込む。
    const pageStyles = await loadPageStyles(pageDocument, sequence, pageUrl);

    if (!pageStyles || sequence !== pageLoadSequence) {
      return false;
    }

    updatePageInformation(pageDocument);

    /*
     * ページHTMLの表示領域を取得する。
     *
     * #appがあるページ：
     *   #appの中身を表示する。
     *
     * #appがないページ：
     *   bodyの中身を表示する。
     *
     * login.html、home.html、answer.htmlなどは
     * body直下にmain要素を配置しているため、
     * bodyを表示対象として扱う。
     */
    const pageContent = pageDocument.querySelector("#app") || pageDocument.body;

    if (!pageContent) {
      throw new Error("読み込み先ページの表示内容を取得できません。");
    }

    // 既存のアプリ表示領域へページ内容を反映する。
    APP_ROOT.innerHTML = pageContent.innerHTML;

    // 共通UIを初期化
    if (typeof window.LumiaInitializeCommonUI === "function") {
      window.LumiaInitializeCommonUI();
    }

    // 学校認証プロフィールを再描画
    renderSchoolProfile();

    // ページ専用スクリプトを実行
    await initializePageScripts(pageDocument, sequence, pageUrl);

    if (sequence !== pageLoadSequence) {
      return false;
    }

    // ページ初期化でプロフィール要素が変更された場合も再描画する。
    renderSchoolProfile();

    // 前の画面のCSSを削除
    removePreviousPageStyles(
      pageStyles.activePageStyles,
      pageStyles.activeInlineStyles,
    );

    currentPage = pageName;

    return true;
  } catch (error) {
    console.error(`LumiA: ${pageName}ページの読み込みに失敗しました。`, error);

    if (sequence === pageLoadSequence) {
      APP_ROOT.textContent =
        "ページの読み込みに失敗しました。ページを再読み込みしてください。";
    }

    return false;
  }
}

// ==================================================
// 11. 画面遷移
// ==================================================

/**
 * 指定ページへ遷移する。
 *
 * @param {string} pageName ページ名
 * @param {{updateHistory?: boolean, replace?: boolean}} options
 * @returns {Promise<boolean>}
 */
async function navigateTo(
  pageName,
  { updateHistory = true, replace = false } = {},
) {
  if (!Object.hasOwn(PAGE_TITLES, pageName)) {
    return false;
  }

  // 保護ページは学校認証またはゲスト利用のみ許可
  if (
    PROTECTED_PAGES.has(pageName) &&
    currentAuthMode !== "school" &&
    currentAuthMode !== "guest"
  ) {
    await showLogin();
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

// ==================================================
// 12. ログイン・ホーム画面
// ==================================================

/**
 * ログイン画面を表示する。
 */
async function showLogin() {
  currentAuthMode = "none";
  clearSchoolProfile();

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

    if (authMode === "guest") {
      clearSchoolProfile();
    }
  }

  return navigateTo("home");
}

// ==================================================
// 13. ログアウト処理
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
  clearSchoolProfile();
  renderSchoolProfile();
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
// 14. 共通クリック処理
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
// 15. ブラウザーの戻る／進む操作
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
// 16. 認証期限切れ
// ==================================================

window.addEventListener("school-auth-expired", () => {
  currentAuthMode = "none";
  clearSchoolProfile();
  renderSchoolProfile();
  sessionStorage.removeItem(QUESTION_STORAGE_KEY);

  showLogin().catch((error) => {
    console.error("LumiA: 認証期限切れ後の画面切り替えに失敗しました。", error);
  });
});

// ==================================================
// 17. 外部画面との連携
// ==================================================

window.LumiaApp = {
  showLogin,

  showHome,

  showPage: (pageName) => navigateTo(pageName),

  getCurrentPage: () => currentPage,

  getAuthMode: () => currentAuthMode,

  getSchoolProfile: () => currentSchoolProfile,
};

// ==================================================
// 18. 認証コールバック処理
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
    // 3. 学校認証プロフィールを保持してホーム画面へ移動
    // --------------------------------------------------

    setSchoolProfile(user);
    currentAuthMode = "school";

    await showHome({
      authMode: "school",
    });
  } catch (error) {
    currentAuthMode = "none";
    clearSchoolProfile();

    console.error("LumiA: 学校共通認証の処理に失敗しました。", {
      name: error?.name || "Error",
      code: error?.code || "UNKNOWN",
    });

    await showLogin();
  }
}

// ==================================================
// 19. アプリ起動処理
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
  clearSchoolProfile();

  const requestedPage = getPageNameFromLocation();

  // 説明・FAQ・使い方は未ログインでも閲覧できる。
  if (requestedPage && PUBLIC_PAGES.has(requestedPage)) {
    await navigateTo(requestedPage, { replace: true });
    return;
  }

  await showLogin();
}

// ==================================================
// 20. アプリ起動
// ==================================================

startApp().catch((error) => {
  console.error("LumiA: アプリの起動に失敗しました。", error);

  APP_ROOT.textContent =
    "LumiAの起動に失敗しました。ページを再読み込みしてください。";
});
