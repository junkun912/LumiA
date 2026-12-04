/**
 * LumiA 学校共通認証（OIDC）
 *
 * 学校提供の認証サンプルを、LumiA の vanilla JS + Vite 構成向けに移植。
 *
 * ・Authorization Code Flow + PKCE
 * ・access token / profile はメモリ内のみ
 * ・sessionStorage は OIDC の一時的な state 管理にのみ使用
 * ・既存 api.js との互換性のため getAccessToken / LumiaAuthError を提供
 */

import { UserManager, WebStorageStateStore } from "oidc-client-ts";
import { createRemoteJWKSet, jwtVerify } from "jose";

/* =========================================
   エラークラス
========================================= */

export class LumiaAuthError extends Error {
  constructor(message, code = "AUTH_OPERATION_FAILED", options = {}) {
    super(message, options);
    this.name = "LumiaAuthError";
    this.code = code;
  }
}

/* =========================================
   メモリストレージ
========================================= */

class MemoryStorage {
  #items = new Map();

  get length() {
    return this.#items.size;
  }

  key(index) {
    return [...this.#items.keys()][index] ?? null;
  }

  getItem(key) {
    return this.#items.get(key) ?? null;
  }

  setItem(key, value) {
    this.#items.set(key, value);
  }

  removeItem(key) {
    this.#items.delete(key);
  }
}

/* =========================================
   認証状態
========================================= */

let manager;
let authConfig;
let currentProfile;
let currentAccessToken;
let initializationPromise;

/* =========================================
   URL判定
========================================= */

const isLocalUrl = (value) => {
  try {
    return ["localhost", "127.0.0.1"].includes(new URL(value).hostname);
  } catch {
    return false;
  }
};

/* =========================================
   認証設定の検証
========================================= */

function validateAuthConfig(config) {
  if (!config || typeof config !== "object") {
    throw new LumiaAuthError("認証設定の形式が正しくありません。", "CONFIG");
  }

  let issuerUrl;
  let redirectUrl;
  let logoutUrl;

  try {
    issuerUrl = new URL(config.issuer);
    redirectUrl = new URL(config.redirectUri);
    logoutUrl = new URL(config.logoutUri);
  } catch {
    throw new LumiaAuthError("認証設定のURLが正しくありません。", "CONFIG");
  }

  if (issuerUrl.origin !== config.issuer) {
    throw new LumiaAuthError(
      "issuer は末尾スラッシュなしの origin を指定してください。",
      "CONFIG",
    );
  }

  const urls = [
    config.issuer,
    config.redirectUri,
    config.logoutUri,
    config.apiUrl,
  ];

  for (const value of urls) {
    const isHttps = typeof value === "string" && value.startsWith("https://");

    const localAllowed =
      config.allowLocalDevelopment === true &&
      isLocalUrl(value) &&
      isLocalUrl(window.location.href);

    if (!isHttps && !localAllowed) {
      throw new LumiaAuthError("認証関連URLには HTTPS が必要です。", "CONFIG");
    }
  }

  if (
    redirectUrl.origin !== window.location.origin ||
    logoutUrl.origin !== window.location.origin
  ) {
    throw new LumiaAuthError(
      "redirectUri / logoutUri が現在のサイトと一致しません。",
      "CONFIG",
    );
  }

  if (
    !config.clientId ||
    !config.scope?.split(/\s+/).includes("openid") ||
    !config.apiUrl
  ) {
    throw new LumiaAuthError(
      "認証設定に不足している項目があります。",
      "CONFIG",
    );
  }
}

/* =========================================
   認証設定の読み込み
========================================= */

async function loadAuthConfig() {
  const response = await fetch("/auth-config.json", {
    cache: "no-store",
  });

  if (!response.ok) {
    throw new LumiaAuthError("認証設定を読み込めませんでした。", "CONFIG");
  }

  const config = await response.json();

  validateAuthConfig(config);

  return config;
}

/* =========================================
   メモリ内の認証情報をクリア
========================================= */

function clearInMemorySession() {
  currentAccessToken = undefined;
  currentProfile = undefined;
}

/* =========================================
   認証コールバック処理
========================================= */

async function processCallback() {
  const callbackPath = new URL(authConfig.redirectUri).pathname;

  const isCallback =
    window.location.pathname === callbackPath &&
    (window.location.search.includes("code=") ||
      window.location.search.includes("error="));

  if (!isCallback) {
    return null;
  }

  try {
    const user = await manager.signinRedirectCallback();

    if (!user?.id_token || !user?.access_token) {
      throw new LumiaAuthError(
        "認証応答に必要なトークンがありません。",
        "AUTH_SESSION_FAILED",
      );
    }

    const metadata = await manager.metadataService.getMetadata();

    if (metadata.issuer !== authConfig.issuer) {
      throw new LumiaAuthError(
        "認証サーバーの発行者情報が一致しません。",
        "AUTH_SESSION_FAILED",
      );
    }

    const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));

    const { payload } = await jwtVerify(user.id_token, jwks, {
      algorithms: ["RS256"],
      issuer: authConfig.issuer,
      audience: authConfig.clientId,
      clockTolerance: 60,
      requiredClaims: ["sub", "exp", "iat", "nonce"],
    });

    if (
      !user.state?.expectedNonce ||
      payload.nonce !== user.state.expectedNonce
    ) {
      throw new LumiaAuthError(
        "認証情報の検証に失敗しました。",
        "AUTH_SESSION_FAILED",
      );
    }

    if (!metadata.userinfo_endpoint) {
      throw new LumiaAuthError(
        "利用者情報の取得先が設定されていません。",
        "AUTH_SESSION_FAILED",
      );
    }

    const userInfoResponse = await fetch(metadata.userinfo_endpoint, {
      headers: {
        Authorization: `Bearer ${user.access_token}`,
      },
      cache: "no-store",
    });

    if (!userInfoResponse.ok) {
      throw new LumiaAuthError(
        "利用者情報を取得できませんでした。",
        "AUTH_SESSION_FAILED",
      );
    }

    const claims = await userInfoResponse.json();

    if (claims.sub !== payload.sub || !Array.isArray(claims.roles)) {
      throw new LumiaAuthError(
        "利用者情報の整合性を確認できませんでした。",
        "AUTH_SESSION_FAILED",
      );
    }

    currentAccessToken = user.access_token;
    currentProfile = claims;

    return structuredClone(currentProfile);
  } catch (error) {
    clearInMemorySession();

    await manager.removeUser();

    if (error instanceof LumiaAuthError) {
      throw error;
    }

    throw new LumiaAuthError(
      "学校共通認証の確認に失敗しました。もう一度ログインしてください。",
      "AUTH_SESSION_FAILED",
      { cause: error },
    );
  } finally {
    // 認証コード等をアドレスバーに残さない
    window.history.replaceState({}, document.title, "/");
  }
}

/* =========================================
   認証初期化
========================================= */

/**
 * アプリ起動時に1回呼び出す。
 * 認証コールバックURLの場合は、
 * ここで認証結果を検証する。
 */

export async function initAuth() {
  if (initializationPromise) {
    return initializationPromise;
  }

  initializationPromise = (async () => {
    authConfig = await loadAuthConfig();

    manager = new UserManager({
      authority: authConfig.issuer,
      client_id: authConfig.clientId,
      redirect_uri: authConfig.redirectUri,
      post_logout_redirect_uri: authConfig.logoutUri,
      response_type: "code",
      scope: authConfig.scope,

      automaticSilentRenew: false,
      monitorSession: false,
      loadUserInfo: false,

      userStore: new WebStorageStateStore({
        store: new MemoryStorage(),
      }),

      stateStore: new WebStorageStateStore({
        store: window.sessionStorage,
      }),

      staleStateAgeInSeconds: 180,
    });

    manager.events.addAccessTokenExpired(() => {
      clearInMemorySession();

      window.dispatchEvent(new Event("school-auth-expired"));
    });

    await manager.clearStaleState();

    await processCallback();

    return getCurrentUser();
  })();

  try {
    return await initializationPromise;
  } catch (error) {
    initializationPromise = undefined;
    throw error;
  }
}

/* =========================================
   ログイン
========================================= */

/**
 * 学校共通認証画面へ遷移する。
 */

export async function signIn() {
  if (!manager) {
    throw new LumiaAuthError(
      "認証が初期化されていません。",
      "AUTH_SESSION_FAILED",
    );
  }

  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  await manager.signinRedirect({
    nonce,
    state: {
      expectedNonce: nonce,
    },
  });
}

/* =========================================
   ログインユーザー取得
========================================= */

/**
 * 現在の利用者情報を返す。
 * 未ログインなら null。
 */

export function getCurrentUser() {
  return currentProfile ? structuredClone(currentProfile) : null;
}

/* =========================================
   アクセストークン取得
========================================= */

/**
 * 既存 api.js から利用する関数。
 */

export async function getAccessToken() {
  if (!currentAccessToken) {
    throw new LumiaAuthError("ログインが必要です。", "AUTH_REQUIRED");
  }

  return currentAccessToken;
}

/* =========================================
   学校 /me API
========================================= */

/**
 * 学校提供の /me API を呼び出す。
 *
 * 既存の質問API
 * （config.js の api.baseUrl）とは別のAPI。
 */

export async function callSchoolMeApi() {
  if (!authConfig || !currentAccessToken) {
    throw new LumiaAuthError("ログインが必要です。", "AUTH_REQUIRED");
  }

  const response = await fetch(authConfig.apiUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${currentAccessToken}`,
    },
    cache: "no-store",
  });

  if (response.status === 401) {
    await signOut();

    throw new LumiaAuthError(
      "認証期限が切れました。再度ログインしてください。",
      "AUTH_REQUIRED",
    );
  }

  if (response.status === 403) {
    throw new LumiaAuthError("この操作を行う権限がありません。", "FORBIDDEN");
  }

  if (!response.ok) {
    throw new LumiaAuthError(
      "利用者情報の確認に失敗しました。",
      "AUTH_OPERATION_FAILED",
    );
  }

  return response.json();
}

/* =========================================
   ログアウト
========================================= */

/**
 * scope:
 *
 * application:
 * LumiA 内の認証情報を消去
 *
 * all:
 * 学校共通認証側も含めてログアウト
 */

export async function signOut({ scope = "application" } = {}) {
  clearInMemorySession();

  if (!manager) {
    return;
  }

  if (scope === "all") {
    await manager.signoutRedirect();
    return;
  }

  await manager.removeUser();
}

/* =========================================
   既存コードとの互換性
========================================= */

// 移行期間中の既存コード用エイリアス

export const initializeAuth = initAuth;
export const logout = signOut;
