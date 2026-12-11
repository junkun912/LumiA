/*
==================================================
LumiA
ファイル名：login.js
バージョン：4.2

【ファイル概要】
LumiAログイン画面のJavaScript管理。

【主な役割】
・学校共通認証（OIDC）との連携
・ログイン処理の実行
・ゲスト利用時の画面切り替え
・共通エラーハンドラーとの連携
・認証エラーの表示
・二重操作の防止
・app.jsとの連携

【関連ファイル】
・js/app.js
・js/auth.js
・js/common.js
・js/error-handler.js
・pages/login.html
・pages/home.html
・pages/error.html

【重要】
・認証成功を確認する前にログイン後の画面へ移動しない
・内部エラー情報を画面に表示しない
・重大なエラーは共通エラーページへ遷移する
・通信や認証に関するエラーは画面内に表示する
・ゲスト利用は認証初期化エラーの影響を受けない
・画面の切り替えはapp.jsに委譲する
・ページ全体の再読み込みを避ける

【変更履歴】
v4.1：状態管理の宣言位置を修正
      必須HTML要素不足時のエラー処理に対応
v4.2：ゲスト利用時のapp.js参照名を修正
      window.LumiaAppに統一

==================================================
*/

"use strict";

import { initAuth, signIn, LumiaAuthError } from "./auth.js";

// ==================================================
// 1. 初期化状態
// ==================================================

// 同じログイン画面の二重初期化を防止
const initializedForms = new WeakSet();

// ==================================================
// 2. ログイン画面初期化
// ==================================================

/**
 * ログイン画面を初期化する。
 *
 * app.jsから呼び出される。
 * DOMContentLoadedによる自動初期化は行わない。
 */
export function initializeLoginPage() {
  // ==================================================
  // 3. DOM要素取得
  // ==================================================

  const loginForm = document.getElementById("login-form");

  const loginMessage = document.getElementById("login-status");

  const loginErrorContainer = document.getElementById("login-error-container");

  const guestLink = document.querySelector(".login-form__guest");

  const loginScreen = document.querySelector(".login-screen");

  const loginButton = loginForm?.querySelector(".login-form__submit");

  // ==================================================
  // 4. 状態管理
  // ==================================================

  // 必須HTML要素の確認より前に宣言する。
  // redirectToError()から参照される可能性があるため。
  let isTransitioning = false;

  let isAuthenticating = false;

  let authInitializationPromise = null;

  // ==================================================
  // 5. 画面操作の共通処理
  // ==================================================

  /**
   * 操作可能な状態を切り替える。
   *
   * @param {boolean} disabled 操作を無効にするか
   */
  function setPageControlsDisabled(disabled) {
    if (loginButton) {
      loginButton.disabled = disabled;

      loginButton.setAttribute("aria-disabled", String(disabled));
    }

    if (guestLink) {
      guestLink.setAttribute("aria-disabled", String(disabled));

      guestLink.style.pointerEvents = disabled ? "none" : "";
    }
  }

  // ==================================================
  // 6. 共通エラーハンドラー連携
  // ==================================================

  /**
   * 重大なエラーを共通エラーページへ遷移させる。
   *
   * @param {string} type エラー種別
   */
  function redirectToError(type) {
    if (isTransitioning) {
      return;
    }

    isTransitioning = true;

    setPageControlsDisabled(true);

    try {
      if (typeof window.LumiAError?.redirect === "function") {
        window.LumiAError.redirect(type);
        return;
      }
    } catch (error) {
      console.error(
        "LumiA: 共通エラーハンドラーを利用できません。",
        error?.name || "ErrorHandlerError",
      );
    }

    // 共通ハンドラーが利用できない場合
    window.location.href = "./error.html";
  }

  // ==================================================
  // 7. 必須HTML要素の確認
  // ==================================================

  if (!loginScreen || !loginForm || !loginMessage) {
    console.error("LumiA: ログイン画面に必要なHTML要素が不足しています。");

    redirectToError("system");
    return;
  }

  // 同じフォームの二重初期化を防止
  if (initializedForms.has(loginForm)) {
    return;
  }

  initializedForms.add(loginForm);

  // ==================================================
  // 8. ログインエラー処理
  // ==================================================

  /**
   * 学校共通認証や通信エラーを安全なメッセージに変換する。
   *
   * 内部エラー情報は画面に表示しない。
   *
   * @param {Error} error 発生したエラー
   * @returns {string} 表示用メッセージ
   */
  function getLoginErrorMessage(error) {
    const errorName = error?.name || "";

    const errorCode = error?.code || "";

    if (errorName === "TypeError") {
      return "通信に失敗しました。ネットワークを確認してください。";
    }

    switch (errorCode) {
      case "NETWORK":
      case "TIMEOUT":
        return "通信に失敗しました。ネットワークを確認してください。";

      case "AUTH_REQUIRED":
        return "ログイン情報を確認してください。もう一度ログインしてください。";

      case "FORBIDDEN":
        return "このアカウントでは利用できません。管理者にお問い合わせください。";

      case "AUTH_SESSION_FAILED":
        return "認証情報を確認できませんでした。もう一度お試しください。";

      case "AUTH_OPERATION_FAILED":
        return "認証処理に失敗しました。時間をおいて再度お試しください。";

      case "CONFIG":
        return "認証設定を読み込めませんでした。管理者にお問い合わせください。";

      default:
        return "学校共通認証に接続できませんでした。時間をおいて再度お試しください。";
    }
  }

  // ==================================================
  // 9. ログインエラー表示
  // ==================================================

  /**
   * ログインエラーを画面内に表示する。
   *
   * 共通ハンドラーが利用できる場合はshowInlineを使用する。
   *
   * @param {string} message 表示するメッセージ
   */
  function showLoginError(message) {
    if (
      loginErrorContainer &&
      typeof window.LumiAError?.showInline === "function"
    ) {
      try {
        window.LumiAError.clearInline?.(loginErrorContainer);

        window.LumiAError.showInline(loginErrorContainer, message);

        return;
      } catch (error) {
        console.error(
          "LumiA: 共通エラー表示を利用できません。",
          error?.name || "ErrorHandlerError",
        );
      }
    }

    // 共通ハンドラーが利用できない場合
    loginMessage.textContent = message;

    loginMessage.classList.remove("is-success");
  }

  // ==================================================
  // 10. エラー表示のクリア
  // ==================================================

  /**
   * 既存のエラー表示を削除する。
   */
  function clearLoginError() {
    if (
      loginErrorContainer &&
      typeof window.LumiAError?.clearInline === "function"
    ) {
      try {
        window.LumiAError.clearInline(loginErrorContainer);
      } catch (error) {
        console.error(
          "LumiA: エラー表示のクリアに失敗しました。",
          error?.name || "ErrorHandlerError",
        );
      }
    }

    loginMessage.textContent = "";

    loginMessage.classList.remove("is-success");
  }

  // ==================================================
  // 11. 認証初期化
  // ==================================================

  /**
   * 認証初期化を一度だけ実行する。
   *
   * @returns {Promise<unknown>}
   */
  function initializeSchoolAuth() {
    if (!authInitializationPromise) {
      authInitializationPromise = initAuth().catch((error) => {
        // 初期化失敗時は再試行できるようにする
        authInitializationPromise = null;

        throw error;
      });
    }

    return authInitializationPromise;
  }

  // ==================================================
  // 12. ログインフォーム
  // ==================================================

  // ブラウザー標準入力チェックを無効化
  loginForm.noValidate = true;

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    // 処理中の重複送信を防止
    if (isTransitioning || isAuthenticating) {
      return;
    }

    // 前回のエラー表示を削除
    clearLoginError();

    // ----------------------------------------------
    // 認証開始
    // ----------------------------------------------

    isAuthenticating = true;

    setPageControlsDisabled(true);

    loginMessage.textContent = "学校共通認証に接続しています。";

    try {
      // --------------------------------------------
      // 学校共通認証の初期化
      // --------------------------------------------

      await initializeSchoolAuth();

      // --------------------------------------------
      // 学校共通認証画面へ遷移
      // --------------------------------------------

      await signIn();

      // signIn() は通常、認証サーバーへ遷移する。
      // 遷移が発生しなかった場合に備えて状態を戻す。

      if (!isTransitioning) {
        isAuthenticating = false;

        setPageControlsDisabled(false);
      }
    } catch (error) {
      // 内部エラー情報は画面に表示しない
      console.error("LumiA: 学校共通認証の開始に失敗しました。", error);

      const errorCode = error?.code || "";

      // --------------------------------------------
      // 認証設定エラー
      // --------------------------------------------

      if (errorCode === "CONFIG") {
        redirectToError("system");

        return;
      }

      // --------------------------------------------
      // 認証セッションの重大なエラー
      // --------------------------------------------

      if (errorCode === "AUTH_SESSION_FAILED") {
        redirectToError("auth");

        return;
      }

      // --------------------------------------------
      // その他の認証処理エラー
      // --------------------------------------------

      if (
        errorCode === "AUTH_OPERATION_FAILED" &&
        !(error instanceof LumiaAuthError)
      ) {
        redirectToError("system");

        return;
      }

      // --------------------------------------------
      // 通信エラー・認証開始エラー
      // --------------------------------------------

      const message = getLoginErrorMessage(error);

      showLoginError(message);
    } finally {
      isAuthenticating = false;

      // ページ切り替え中でなければ操作を再度有効化
      if (!isTransitioning) {
        setPageControlsDisabled(false);
      }
    }
  });

  // ==================================================
  // 13. ゲスト利用
  // ==================================================

  if (guestLink) {
    guestLink.addEventListener("click", async (event) => {
      // 処理中の重複操作を防止
      if (isTransitioning || isAuthenticating) {
        event.preventDefault();

        return;
      }

      const destination = guestLink.getAttribute("href");

      if (!destination) {
        event.preventDefault();

        console.error("LumiA: ゲスト利用の遷移先が設定されていません。");

        showLoginError("ゲスト用ページへ移動できませんでした。");

        return;
      }

      // HTML標準のリンク遷移を止める
      event.preventDefault();

      // --------------------------------------------
      // app.jsとの連携
      // --------------------------------------------

      // app.jsで公開されている正しい名前を使用
      const app = window.LumiaApp;

      if (typeof app?.showHome !== "function") {
        console.error("LumiA: アプリ画面切り替え機能が利用できません。");

        showLoginError("ホーム画面へ移動できませんでした。");

        return;
      }

      // --------------------------------------------
      // ホーム画面へ切り替え
      // --------------------------------------------

      isTransitioning = true;

      setPageControlsDisabled(true);

      try {
        await app.showHome({ authMode: "guest" });
      } catch (error) {
        console.error("LumiA: ゲスト利用の画面切り替えに失敗しました。", error);

        isTransitioning = false;

        setPageControlsDisabled(false);

        showLoginError("ホーム画面へ移動できませんでした。");
      }
    });
  }
}
