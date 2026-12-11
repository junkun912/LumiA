/*
==================================================
LumiA
ファイル名：corgi.js
バージョン：2.3

【ファイル概要】
LumiA全体で使用するコーギくんの共通表示管理。

【主な役割】
・12種類のキャラクター画像の管理
・キャラクターの表示切り替え
・初期表示の設定
・画像読み込みエラーへの対応
・フェードアニメーションの制御
・連続切り替え時の競合防止

==================================================
*/

"use strict";

// ==================================================
// 1. キャラクター画像の定義
// ==================================================

const CORGI_IMAGES = Object.freeze({
  basic: "corgi_basic.png",
  welcome: "corgi_welcome.png",
  idea: "corgi_idea.png",
  thinking: "corgi_thinking.png",
  studying: "corgi_studying.png",
  reading: "corgi_reading.png",
  explaining: "corgi_explaining.png",
  cheer: "corgi_cheer.png",
  surprised: "corgi_surprised.png",
  apology: "corgi_apology.png",
  thanks: "corgi_thanks.png",
  rest: "corgi_rest.png",
});

// ==================================================
// 2. キャラクター画像の保存先
// ==================================================

const CORGI_IMAGE_PATH = new URL(
  "../assets/images/characters/",
  import.meta.url,
);

if (!CORGI_IMAGE_PATH.pathname.endsWith("/")) {
  CORGI_IMAGE_PATH.pathname += "/";
}

// ==================================================
// 3. キャラクターの代替テキスト
// ==================================================

const CORGI_ALT_TEXTS = Object.freeze({
  basic: "通常のコーギくん",
  welcome: "歓迎するコーギくん",
  idea: "ひらめいたコーギくん",
  thinking: "考え中のコーギくん",
  studying: "学習するコーギくん",
  reading: "資料を読むコーギくん",
  explaining: "説明するコーギくん",
  cheer: "応援するコーギくん",
  surprised: "驚いたコーギくん",
  apology: "お詫びするコーギくん",
  thanks: "感謝するコーギくん",
  rest: "休憩するコーギくん",
});

// ==================================================
// 4. コーギくん共通管理クラス
// ==================================================

class CorgiManager {
  constructor() {
    this.element = null;
    this.currentState = null;
    this.isInitialized = false;

    // 切り替え処理の管理
    this.requestId = 0;
    this.transitionTimer = null;
  }

  // ----------------------------------------------
  // 初期化
  // ----------------------------------------------

  initialize(element, initialState = "basic") {
    if (!element || !(element instanceof HTMLImageElement)) {
      console.error(
        "LumiA: コーギくんの画像表示要素が正しく指定されていません。",
      );

      return false;
    }

    if (this.isInitialized) {
      console.error("LumiA: コーギくんはすでに初期化されています。");

      return false;
    }

    // 初期状態の検証
    if (!CORGI_IMAGES[initialState]) {
      console.error(`LumiA: 未定義の初期状態です。${initialState}`);

      return false;
    }

    this.element = element;
    this.isInitialized = true;

    // 初期画像を設定
    return this.setState(initialState);
  }

  // ----------------------------------------------
  // キャラクター切り替え
  // ----------------------------------------------

  setState(state) {
    if (!this.isInitialized || !this.element) {
      console.error("LumiA: コーギくんが初期化されていません。");

      return false;
    }

    const imageName = CORGI_IMAGES[state];

    if (!imageName) {
      console.error(`LumiA: 未定義のコーギくん状態です。${state}`);

      return false;
    }

    // 同じ状態なら再読み込みしない
    if (this.currentState === state) {
      return true;
    }

    // 古い切り替え処理を無効化
    this.requestId += 1;

    const currentRequestId = this.requestId;

    if (this.transitionTimer !== null) {
      window.clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }

    // 画像URLを生成
    const imageUrl = new URL(imageName, CORGI_IMAGE_PATH);

    // 画像を先読み
    const preloadImage = new Image();

    // --------------------------------------------
    // 画像読み込み成功
    // --------------------------------------------

    preloadImage.onload = () => {
      // 古いリクエストなら処理しない
      if (currentRequestId !== this.requestId) {
        return;
      }

      // フェードアウト開始
      this.element.classList.add("is-changing");

      this.transitionTimer = window.setTimeout(() => {
        // 処理中に新しい指示が来ていないか確認
        if (currentRequestId !== this.requestId) {
          return;
        }

        // 画像と代替テキストを更新
        this.element.src = imageUrl.href;
        this.element.alt = CORGI_ALT_TEXTS[state];

        // 現在の状態を更新
        this.currentState = state;

        // フェードイン開始
        this.element.classList.remove("is-changing");

        this.transitionTimer = null;
      }, 180);
    };

    // --------------------------------------------
    // 画像読み込み失敗
    // --------------------------------------------

    preloadImage.onerror = () => {
      // 古いリクエストのエラーは無視
      if (currentRequestId !== this.requestId) {
        return;
      }

      console.error(
        `LumiA: コーギくんの画像を読み込めませんでした。${imageName}`,
      );

      // 表示が消えたままにならないようにする
      this.element.classList.remove("is-changing");

      this.transitionTimer = null;
    };

    // 画像読み込み開始
    preloadImage.src = imageUrl.href;

    return true;
  }

  // ----------------------------------------------
  // 現在の状態を取得
  // ----------------------------------------------

  getState() {
    return this.currentState;
  }
}

// ==================================================
// 5. 画面ごとのコーギくん管理
// ==================================================

// SPAで画面を切り替えても、画面ごとに別の画像要素を管理できるようにする。
const corgiManagers = new WeakMap();
let activeCorgiManager = null;

// ==================================================
// 6. 外部公開API
// ==================================================

/**
 * コーギくんを初期化する。
 *
 * @param {HTMLImageElement} element 表示する画像要素
 * @param {string} initialState 初期状態
 * @returns {boolean} 初期化結果
 */
export function initializeCorgi(element, initialState = "basic") {
  if (!element || !(element instanceof HTMLImageElement)) {
    console.error(
      "LumiA: コーギくんの画像表示要素が正しく指定されていません。",
    );

    return false;
  }

  let manager = corgiManagers.get(element);

  if (!manager) {
    manager = new CorgiManager();
    corgiManagers.set(element, manager);
  }

  activeCorgiManager = manager;

  if (manager.isInitialized) {
    return manager.setState(initialState);
  }

  return manager.initialize(element, initialState);
}

/**
 * コーギくんの表示状態を変更する。
 *
 * @param {string} state 表示する状態
 * @param {HTMLImageElement|null} element 対象の画像要素
 * @returns {boolean} 切り替え処理の開始結果
 */
export function setCorgiState(state, element = null) {
  const manager = element ? corgiManagers.get(element) : activeCorgiManager;

  if (!manager) {
    console.error("LumiA: コーギくんが初期化されていません。");
    return false;
  }

  activeCorgiManager = manager;

  return manager.setState(state);
}

/**
 * 現在の状態を取得する。
 *
 * @param {HTMLImageElement|null} element 対象の画像要素
 * @returns {string|null} 現在の状態
 */
export function getCorgiState(element = null) {
  const manager = element ? corgiManagers.get(element) : activeCorgiManager;

  return manager ? manager.getState() : null;
}
