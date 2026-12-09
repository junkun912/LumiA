/*
==================================================
LumiA
ファイル名：home.js

【ファイル概要】
LumiAホーム画面のJavaScript管理。

【主な役割】
・コーギくん共通管理機能との連携
・ホーム画面の初期表示
・質問フォームの初期化

==================================================
*/

"use strict";

import { initializeCorgi } from "./corgi.js";
import { initializeQuestionForm } from "./question.js";

// ==================================================
// 1. 初期化状態
// ==================================================

let initializedHomeElement = null;

// ==================================================
// 2. 質問フォーム初期化
// ==================================================

function initializeHomeQuestion() {
  try {
    initializeQuestionForm();
  } catch (error) {
    console.error(
      "LumiA: 質問フォームを初期化できませんでした。",
      error?.name || "QuestionFormError",
    );
  }
}

// ==================================================
// 3. コーギくん初期化
// ==================================================

function initializeHomeCorgi() {
  const corgiElement = document.querySelector(".home-intro__mascot");

  if (!corgiElement) {
    console.error("LumiA: コーギくんの表示領域が見つかりません。");
    return false;
  }

  try {
    initializeCorgi(corgiElement, "idea");
    return true;
  } catch (error) {
    console.error(
      "LumiA: コーギくんを初期化できませんでした。",
      error?.name || "CorgiError",
    );
    return false;
  }
}

// ==================================================
// 4. ホーム画面初期化
// ==================================================

export function initializeHomePage() {
  const homeElement = document.querySelector(".home-screen");

  if (!homeElement) {
    console.error("LumiA: ホーム画面が見つかりません。");
    return;
  }

  // 同じ画面の二重初期化を防止
  if (initializedHomeElement === homeElement) {
    return;
  }

  initializedHomeElement = homeElement;

  // 質問フォームを初期化
  initializeHomeQuestion();

  // コーギくんを初期化
  initializeHomeCorgi();
}

// ==================================================
// 5. ホーム画面の初期化を実行
// ==================================================

initializeHomePage();
