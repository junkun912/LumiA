/**
 * ==================================================
 * LumiA
 * ファイル名：login.js
 * バージョン：3.0
 *
 * 【役割】
 * ・学校共通認証（OIDC）との連携
 * ・ログイン成功後の画面遷移
 * ・ゲスト利用時の画面遷移
 * ・共通エラーハンドラーとの連携
 * ・認証エラーの表示
 * ・二重操作の防止
 *
 * 【関連ファイル】
 * ・js/auth.js
 * ・js/common.js
 * ・js/error-handler.js
 * ・pages/login.html
 * ・pages/home.html
 * ・pages/error.html
 *
 * 【重要】
 * ・認証成功を確認する前にログイン後の画面へ遷移しない
 * ・内部エラー情報を画面に表示しない
 * ・重大なエラーは共通エラーページへ遷移する
 * ・通信や認証に関するエラーは画面内に表示する
 * ・ゲスト利用は認証初期化エラーの影響を受けない
 * ==================================================
 */

"use strict";

import { initAuth, signIn, LumiaAuthError } from "./auth.js";

// ==================================================
// 1. ページ初期化
// ==================================================

document.addEventListener("DOMContentLoaded", initializeLoginPage);

function initializeLoginPage() {
  // ==================================================
  // 2. DOM要素取得
  // ==================================================

  const loginForm = document.getElementById("login-form");
  const loginMessage = document.getElementById("login-status");
  const loginErrorContainer = document.getElementById("login-error-container");

  const guestLink = document.querySelector(".login-form__guest");
  const loginScreen = document.querySelector(".login-screen");

  const loginButton = loginForm?.querySelector(".login-form__submit");

  // ==================================================
  // 3. 状態管理
  // ==================================================

  let isTransitioning = false;
  let isAuthenticating = false;
  let authInitializationPromise = null;

  // ==================================================
  // 4. 画面操作の共通処理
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
  // 5. 画面遷移
  // ==================================================

  /**
   * 指定されたページへ遷移する。
   *
   * 同一オリジンのページのみ許可する。
   * 二重操作を防止する。
   *
   * @param {string} destination 遷移先
   * @returns {boolean} 遷移開始の可否
   */
  function startPageTurn(destination) {
    if (isTransitioning || !destination) {
      return false;
    }

    let targetUrl;

    try {
      targetUrl = new URL(destination, window.location.href);

      if (targetUrl.origin !== window.location.origin) {
        throw new Error("許可されていない遷移先です。");
      }
    } catch (error) {
      console.error(
        "LumiA: ページ遷移先が正しくありません。",
        error?.name || "NavigationError",
      );

      return false;
    }

    try {
      isTransitioning = true;

      setPageControlsDisabled(true);

      window.location.assign(targetUrl.href);

      return true;
    } catch (error) {
      isTransitioning = false;

      setPageControlsDisabled(false);

      console.error(
        "LumiA: ページ遷移に失敗しました。",
        error?.name || "NavigationError",
      );

      return false;
    }
  }

  // 他の画面処理から利用できるように公開
  window.LumiAStartPageTurn = startPageTurn;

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
      authInitializationPromise = initAuth();
    }

    return authInitializationPromise;
  }

  // ==================================================
  // 12. ログインフォーム
  // ==================================================

  // 旧メールアドレス・パスワードフォームの
  // ブラウザー標準入力チェックを無効化する。
  // 学校認証ボタンへのHTML変更と合わせて不要な入力制約をなくす。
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

      // signIn() は通常、認証サーバーへ画面遷移する。
      // 遷移が発生しなかった場合に備えて状態を戻す。
      if (!isTransitioning) {
        isAuthenticating = false;
        setPageControlsDisabled(false);
      }
    } catch (error) {
      // 内部エラー情報は画面に表示しない
      console.error(
        "LumiA: 学校共通認証の開始に失敗しました。",
        error?.name || "AuthenticationError",
      );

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

      // ページ遷移中でなければ操作を再度有効化
      if (!isTransitioning) {
        setPageControlsDisabled(false);
      }
    }
  });

  // ==================================================
  // 13. ゲスト利用
  // ==================================================

  if (guestLink) {
    guestLink.addEventListener("click", (event) => {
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

      // ゲスト用ページへ遷移
      const transitioned = startPageTurn(destination);

      if (!transitioned) {
        showLoginError("ゲスト用ページへ移動できませんでした。");
      }
    });
  }
}
