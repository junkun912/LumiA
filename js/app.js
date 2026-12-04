/*
==================================================
LumiA
ファイル名：app.js
バージョン：2.1

【ファイル概要】
LumiA Webアプリ全体の起動と画面管理を行うJavaScriptファイル。

【主な役割】
・LumiAアプリの起動管理
・ログイン画面とホーム画面の切り替え
・HTMLファイルの読み込みと表示
・画面ごとのCSS読み込み
・共通JavaScriptの読み込みと初期化
・画面ごとのJavaScript初期化
・学校共通認証（OIDC）コールバックの処理
・認証状態に応じた画面表示
・各画面のJavaScriptとの連携

【関連ファイル】
・index.html
・js/auth.js
・js/login.js
・js/home.js
・js/common.js
・js/error-handler.js
・pages/login.html
・pages/home.html

【重要】
・画面切り替えはページ全体を再読み込みせずに行う。
・認証トークンはauth.jsのメモリ上で管理する。
・認証コールバックはauth.jsに処理を委譲する。
・学校認証成功を確認してからホーム画面を表示する。
・ゲスト利用では学校認証を要求しない。
・共通JavaScriptはES Modulesとして読み込む。
・認証情報をLocalStorageなどに保存しない。
・画面遷移は本ファイルで管理する。

【変更履歴】
v2.1：共通JavaScriptを静的インポート方式に変更
      Viteビルド時のJavaScript未出力問題に対応
      動的なscript読み込み処理を削除

==================================================
*/

"use strict";

// ==================================================
// 1. 共通JavaScript・認証モジュール
// ==================================================

// Viteのビルド対象として明示的に読み込む
import "./common.js";
import "./error-handler.js";

import { initAuth, getCurrentUser } from "./auth.js";

// ==================================================
// 2. アプリ基本設定
// ==================================================

const APP_ROOT = document.querySelector("#app");

const PAGE_DIRECTORY = "/pages/";

const PAGE_TITLES = Object.freeze({
  login: "ログイン | LumiA",
  home: "ホーム | LumiA",
});

// ==================================================
// 3. アプリ状態管理
// ==================================================

let currentPage = null;

let pageLoadSequence = 0;

// ==================================================
// 4. アプリ表示領域の確認
// ==================================================

if (!APP_ROOT) {
  throw new Error("LumiA: アプリ表示領域（#app）が見つかりません。");
}

// ==================================================
// 5. CSS読み込み
// ==================================================

/**
 * HTMLからCSSを取得して読み込む。
 *
 * @param {Document} pageDocument 読み込んだHTML
 * @returns {Promise<void>}
 */
async function loadPageStyles(pageDocument) {
  const styles = [...pageDocument.querySelectorAll('link[rel="stylesheet"]')];

  for (const style of styles) {
    const href = style.getAttribute("href");

    if (!href) {
      continue;
    }

    const absoluteUrl = new URL(href, document.baseURI).href;

    const existingLink = [
      ...document.querySelectorAll('link[rel="stylesheet"]'),
    ].find((link) => link.href === absoluteUrl);

    if (existingLink) {
      continue;
    }

    const link = document.createElement("link");

    link.rel = "stylesheet";

    link.href = absoluteUrl;

    link.dataset.lumiaPageStyle = "true";

    await new Promise((resolve, reject) => {
      link.onload = resolve;

      link.onerror = () => {
        link.remove();

        reject(new Error("CSSの読み込みに失敗しました。"));
      };

      document.head.appendChild(link);
    });
  }
}

// ==================================================
// 6. ページ情報の反映
// ==================================================

/**
 * HTMLからページ情報を反映する。
 *
 * @param {Document} pageDocument 読み込んだHTML
 */
function updatePageInformation(pageDocument) {
  // ----------------------------------------------
  // ページタイトル
  // ----------------------------------------------

  document.title = pageDocument.title || "LumiA";

  // ----------------------------------------------
  // ページ説明
  // ----------------------------------------------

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

  // ----------------------------------------------
  // テーマカラー
  // ----------------------------------------------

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

  // ----------------------------------------------
  // ファビコン
  // ----------------------------------------------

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
// 7. ページ読み込みと表示
// ==================================================

/**
 * 指定されたページを読み込んで表示する。
 *
 * @param {string} pageName ページ名
 * @returns {Promise<void>}
 */
async function loadPage(pageName) {
  if (!PAGE_TITLES[pageName]) {
    throw new Error("LumiA: 指定されたページは存在しません。");
  }

  // 最新の画面切り替え要求を識別
  const sequence = ++pageLoadSequence;

  try {
    // ----------------------------------------------
    // HTML読み込み
    // ----------------------------------------------

    const response = await fetch(`${PAGE_DIRECTORY}${pageName}.html`, {
      cache: "no-cache",
    });

    if (!response.ok) {
      throw new Error(`ページの読み込みに失敗しました: ${response.status}`);
    }

    const html = await response.text();

    const parser = new DOMParser();

    const pageDocument = parser.parseFromString(html, "text/html");

    // ----------------------------------------------
    // CSS読み込み
    // ----------------------------------------------

    await loadPageStyles(pageDocument);

    // 古い画面切り替え要求は中止
    if (sequence !== pageLoadSequence) {
      return;
    }

    // ----------------------------------------------
    // ページ情報更新
    // ----------------------------------------------

    updatePageInformation(pageDocument);

    // ----------------------------------------------
    // 画面表示
    // ----------------------------------------------

    APP_ROOT.innerHTML = pageDocument.body.innerHTML;

    document.body.className = pageDocument.body.className;

    currentPage = pageName;

    // ----------------------------------------------
    // 共通UI初期化
    // ----------------------------------------------

    if (typeof window.LumiaInitializeCommonUI === "function") {
      window.LumiaInitializeCommonUI();
    }

    // ----------------------------------------------
    // ページ専用JavaScript初期化
    // ----------------------------------------------

    if (pageName === "login") {
      const { initializeLoginPage } = await import("./login.js");

      if (sequence !== pageLoadSequence) {
        return;
      }

      initializeLoginPage();
    }

    if (pageName === "home") {
      const { initializeHomePage } = await import("./home.js");

      if (sequence !== pageLoadSequence) {
        return;
      }

      initializeHomePage();
    }
  } catch (error) {
    // 古い要求によるエラーは表示しない
    if (sequence !== pageLoadSequence) {
      return;
    }

    console.error("LumiA: ページ表示エラー", error);

    APP_ROOT.textContent = "画面の読み込みに失敗しました。";

    throw error;
  }
}

// ==================================================
// 8. ログイン画面表示
// ==================================================

/**
 * ログイン画面を表示する。
 *
 * @returns {Promise<void>}
 */
async function showLogin() {
  await loadPage("login");
}

// ==================================================
// 9. ホーム画面表示
// ==================================================

/**
 * ホーム画面を表示する。
 *
 * @returns {Promise<void>}
 */
async function showHome() {
  await loadPage("home");
}

// ==================================================
// 10. 認証コールバック処理
// ==================================================

/**
 * 学校共通認証のコールバックを処理する。
 *
 * @returns {Promise<void>}
 */
async function handleAuthCallback() {
  try {
    // ----------------------------------------------
    // OIDC認証結果の検証
    // ----------------------------------------------

    await initAuth();

    // ----------------------------------------------
    // 認証済みユーザー取得
    // ----------------------------------------------

    const user = getCurrentUser();

    if (user) {
      // 認証成功後にホーム画面を表示
      await showHome();
    } else {
      // 認証情報が取得できない場合
      await showLogin();
    }
  } catch (error) {
    console.error("LumiA: 学校共通認証の処理に失敗しました。", error);

    await showLogin();
  }
}

// ==================================================
// 11. アプリ起動処理
// ==================================================

/**
 * LumiAアプリを起動する。
 *
 * @returns {Promise<void>}
 */
async function startApp() {
  // ----------------------------------------------
  // OIDC認証コールバックからの復帰
  // ----------------------------------------------

  if (window.location.pathname === "/auth/callback") {
    await handleAuthCallback();

    return;
  }

  // ----------------------------------------------
  // 通常起動
  // ----------------------------------------------

  await showLogin();
}

// ==================================================
// 12. 外部画面との連携
// ==================================================

/**
 * 他のJavaScriptから利用できる機能を公開する。
 */
window.LumiAApp = {
  // ログイン画面表示
  showLogin,

  // ホーム画面表示
  showHome,

  // 現在のページ取得
  getCurrentPage: () => currentPage,
};

// ==================================================
// 13. アプリ起動
// ==================================================

startApp().catch((error) => {
  console.error("LumiA: アプリの起動に失敗しました。", error);

  APP_ROOT.textContent =
    "LumiAの起動に失敗しました。ページを再読み込みしてください。";
});
