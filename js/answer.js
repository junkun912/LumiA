/*
==================================================
LumiA
ファイル名：answer.js
バージョン：v2.6

【ファイル概要】
LumiAの回答画面に関するJavaScriptファイル。

【主な役割】
・質問内容の表示
・AI回答の表示
・追加質問処理
・回答生成中の状態管理
・専用ローディング画面の表示
・共通エラー処理との連携
・回答失敗時の再試行
・APIエラーの種類に応じた処理
・コーギくんの状態切り替え
・回答可能／未回答の判定
・未回答専用メッセージの表示
・質問履歴画面への遷移

【回答状態】
LOADING    ：資料を確認中
SUCCESS    ：回答できた
UNANSWERED ：公開資料から回答を確認できなかった
ERROR      ：通信・システムなどのエラー

【v2.6 変更内容】
・回答生成中の専用ローディング画面を追加
・ローディング画面はJavaScriptで動的に生成
・既存の回答生成・認証・エラー処理は維持

==================================================
*/

"use strict";

import { initializeCorgi, setCorgiState } from "./corgi.js";
import { sendSchoolQuestion, sendGuestQuestion, ApiError } from "./api.js";

// ==================================================
// 1. 設定
// ==================================================

const STORAGE_KEY = "lumia_current_question";

const ANSWER_PAGE_URL = "./answer.html";
const HOME_PAGE_URL = "./home.html";
const HISTORY_PAGE_URL = "./history.html";
const ERROR_PAGE_URL = "./error.html";

// 回答状態
const ANSWER_STATE = Object.freeze({
  LOADING: "loading",
  SUCCESS: "success",
  UNANSWERED: "unanswered",
  ERROR: "error",
});

// ゲスト利用時の未回答メッセージ
const UNANSWERED_MESSAGES = ["公開資料から確認できませんでした。"];

// 学校ログイン時の未回答判定コード
const UNANSWERED_REASON_CODES = ["INSUFFICIENT_INFORMATION"];

// 絵本風エラー表示の共通設定
// 通信・システムエラー専用
const STORYBOOK_ERROR_OPTIONS = Object.freeze({
  description:
    "ごめんなさい。今は学校の資料をうまく確認できなかったようです。質問はちゃんと残っています。通信やシステムが落ち着いたら、もう一度答えを探してみますね。",
  retryLabel: "もう一度、答えを探す",
  note: "入力した質問は保持されています。",
  variant: "storybook",
});

// ==================================================
// 2. DOM要素
// ==================================================

const elements = {
  screen: null,
  question: null,
  answerBody: null,
  scrollHint: null,

  questionForm: null,
  questionInput: null,
  questionModeLabel: null,
  submitButton: null,

  homeButton: null,
  historyButton: null,

  corgi: null,
  loadingOverlay: null,
};

// ==================================================
// 3. 状態管理
// ==================================================

let isGenerating = false;
let initializedAnswerScreen = null;
let answerPageGenerationId = 0;

// ==================================================
// 4. 初期化
// ==================================================

export function initializeAnswerPage() {
  const currentScreen = document.querySelector(".answer-screen");

  if (!currentScreen) {
    return;
  }

  // 同じ画面への二重初期化を防止する。
  // 新しい画面要素の場合は、再初期化する。
  if (initializedAnswerScreen === currentScreen) {
    return;
  }

  initializedAnswerScreen = currentScreen;
  answerPageGenerationId += 1;
  isGenerating = false;

  // DOM要素を取得
  elements.screen = currentScreen;
  elements.question = document.querySelector("#answer-question");
  elements.answerBody = document.querySelector("#answer-body");
  elements.scrollHint = document.querySelector("#answerScrollHint");

  elements.questionForm = document.querySelector("#answer-question-form");
  elements.questionInput = document.querySelector("#answer-question-input");
  elements.questionModeLabel = document.querySelector("#question-mode-label");

  elements.submitButton = document.querySelector(
    "#answer-question-form button[type='submit']",
  );

  elements.homeButton = document.querySelector("#home-button");
  elements.historyButton = document.querySelector("#history-button");

  elements.corgi = document.querySelector(".answer-book__mascot");

  // 必要なHTML要素を確認
  if (
    !elements.question ||
    !elements.answerBody ||
    !elements.questionForm ||
    !elements.questionInput ||
    !elements.corgi
  ) {
    console.error("LumiA: 回答画面に必要なHTML要素が見つかりません。");

    redirectToError("system");
    return;
  }

  try {
    // 専用ローディング画面を準備
    createLoadingOverlay(currentScreen);

    // コーギくん初期化
    initializeCorgi(elements.corgi, "reading");

    // イベント設定
    setupEventListeners();

    // 回答スクロール案内の設定
    setupAnswerScrollHint();

    // 質問内容を取得
    const question = getStoredQuestion();

    if (!question) {
      showEmptyQuestionMessage();
      return;
    }

    // 質問内容を表示
    displayQuestion(question);

    // 最初の質問に対する回答生成を開始
    generateAnswer(question);
  } catch (error) {
    console.error(
      "LumiA: 回答画面の初期化に失敗しました。",
      error?.name || "InitializationError",
    );

    redirectToError("system");
  }
}

// ==================================================
// 5. 質問内容の取得
// ==================================================

function getStoredQuestion() {
  try {
    const question = sessionStorage.getItem(STORAGE_KEY);

    if (typeof question !== "string") {
      return "";
    }

    return question.trim();
  } catch (error) {
    throw new ApiError(
      "質問内容を取得できませんでした。",
      0,
      null,
      "DATA",
      error,
    );
  }
}

// ==================================================
// 6. 質問内容の保存
// ==================================================

function preserveQuestion(question) {
  if (typeof question !== "string" || !question.trim()) {
    return false;
  }

  try {
    sessionStorage.setItem(STORAGE_KEY, question.trim());

    return true;
  } catch (error) {
    console.error(
      "LumiA: 質問内容を保存できませんでした。",
      error?.name || "StorageError",
    );

    return false;
  }
}

// ==================================================
// 7. 質問内容の表示
// ==================================================

function displayQuestion(question) {
  const element = elements.question;

  element.textContent = question;

  // 以前の文字サイズクラスをリセット
  element.classList.remove("answer-question--short", "answer-question--medium");

  // 質問の文字数でサイズを切り替える
  const length = [...question].length;

  if (length <= 30) {
    element.classList.add("answer-question--short");
  } else if (length <= 60) {
    element.classList.add("answer-question--medium");
  }
}

// ==================================================
// 8. 質問が存在しない場合
// ==================================================

function showEmptyQuestionMessage() {
  if (window.LumiAError?.redirect) {
    window.LumiAError.redirect("not-found");
    return;
  }

  elements.question.textContent = "質問が入力されていません。";

  elements.answerBody.textContent = "ホーム画面から質問を入力してください。";

  elements.questionForm.hidden = true;

  setAnswerState(ANSWER_STATE.ERROR);
}

// ==================================================
// 9. イベント設定
// ==================================================

function setupEventListeners() {
  // 追加質問フォーム
  elements.questionForm.addEventListener("submit", handleAdditionalQuestion);

  // ホームへ戻る
  if (elements.homeButton) {
    elements.homeButton.addEventListener("click", () => {
      navigateToPage("home", HOME_PAGE_URL);
    });
  }

  // 質問履歴へ移動
  if (elements.historyButton) {
    elements.historyButton.addEventListener("click", () => {
      navigateToPage("history", HISTORY_PAGE_URL);
    });
  }
}

// ==================================================
// 10. 追加質問処理
// ==================================================

function navigateToPage(pageName, fallbackUrl) {
  const app = window.LumiaApp;

  if (typeof app?.showPage === "function") {
    app.showPage(pageName).catch((error) => {
      console.error("LumiA: 画面遷移に失敗しました。", error);
      redirectToError("system");
    });

    return;
  }

  window.location.href = fallbackUrl;
}

async function handleAdditionalQuestion(event) {
  event.preventDefault();

  if (isGenerating) {
    return;
  }

  const question = elements.questionInput.value.trim();

  // 空欄チェック
  if (!question) {
    elements.questionInput.focus();
    return;
  }

  // 質問内容を保存
  if (!preserveQuestion(question)) {
    showInlineError(
      "質問を保存できませんでした。もう一度お試しください。",
      null,
      {
        title: "質問を保存できませんでした",
        description:
          "入力した質問を保存できなかったため、もう一度入力内容をご確認ください。",
        retryLabel: "もう一度試す",
        note: "入力欄の内容はそのまま残しています。",
      },
    );

    return;
  }

  // 質問内容を表示
  displayQuestion(question);

  // 回答生成
  await generateAnswer(question, {
    clearInputOnSuccess: true,
  });
}

// ==================================================
// 11. 回答生成処理
// ==================================================

async function generateAnswer(question, options = {}) {
  if (isGenerating) {
    return false;
  }

  const generationId = answerPageGenerationId;
  isGenerating = true;

  try {
    // 質問内容を保持
    if (!preserveQuestion(question)) {
      throw new ApiError("質問内容を保存できませんでした。", 0, null, "DATA");
    }

    // 前の回答をクリア
    clearPreviousAnswer();

    // 調べ中の状態へ切り替え
    setLoadingState();

    // APIから回答を取得
    const result = await requestAnswer(question);

    // 画面を離れた後に返ってきた古い結果は反映しない。
    if (
      generationId !== answerPageGenerationId ||
      !elements.answerBody?.isConnected
    ) {
      return false;
    }

    // 回答データの確認
    validateAnswerResult(result);

    // 未回答かどうかを判定
    if (isUnansweredResult(result)) {
      displayUnansweredMessage();

      setAnswerState(ANSWER_STATE.UNANSWERED);

      // 未回答の場合は入力内容を保持
      return false;
    }

    // 通常の回答内容を表示
    displayAnswer(result);

    // 追加質問の場合、回答成功後に入力欄をクリア
    if (
      options.clearInputOnSuccess &&
      elements.questionInput.value.trim() === question
    ) {
      elements.questionInput.value = "";
    }

    // 回答完了の状態へ切り替え
    setAnswerState(ANSWER_STATE.SUCCESS);

    return true;
  } catch (error) {
    // 画面を離れた後に発生したエラーは、現在の画面に表示しない。
    if (
      generationId !== answerPageGenerationId ||
      !elements.answerBody?.isConnected
    ) {
      return false;
    }

    console.error(
      "LumiA: 回答の取得に失敗しました。",
      error?.name || "UnknownError",
      error?.code || "",
    );

    // エラーの種類に応じて処理
    showAnswerError(error, () => generateAnswer(question, options), question);

    return false;
  } finally {
    // 古いリクエストが新しい画面の状態を変更しないようにする。
    if (
      generationId === answerPageGenerationId &&
      elements.questionForm?.isConnected
    ) {
      isGenerating = false;

      // 入力欄を再び有効にする
      setQuestionFormDisabled(false);
    }
  }
}

// ==================================================
// 12. 回答データの確認
// ==================================================

function validateAnswerResult(result) {
  if (!result || typeof result.answer !== "string" || !result.answer.trim()) {
    throw new ApiError("回答データの形式が正しくありません。", 0, null, "DATA");
  }
}

// ==================================================
// 13. 未回答判定
// ==================================================

function isUnansweredResult(result) {
  if (!result || typeof result.answer !== "string") {
    return false;
  }

  // ----------------------------------------------
  // 学校ログイン時の未回答判定
  // ----------------------------------------------

  // Lambdaから返される未回答理由コードを確認する。
  // API側でreasonCodeが返される場合は、回答文に依存せず判定する。
  if (
    typeof result.reasonCode === "string" &&
    UNANSWERED_REASON_CODES.includes(result.reasonCode)
  ) {
    return true;
  }

  // ----------------------------------------------
  // ゲスト利用時の未回答判定
  // ----------------------------------------------

  // ゲスト版の既存判定は変更しない。
  const answer = result.answer.replace(/\s+/g, "").trim();

  return UNANSWERED_MESSAGES.some((message) => {
    const normalizedMessage = message.replace(/\s+/g, "").trim();

    return answer === normalizedMessage;
  });
}

// ==================================================
// 14. 未回答専用メッセージ
// ==================================================

function displayUnansweredMessage() {
  // 回答欄をクリア
  elements.answerBody.replaceChildren();

  // 未回答専用エリア
  const container = document.createElement("section");

  container.className = "lumia-unanswered";
  container.setAttribute("role", "status");
  container.setAttribute("aria-live", "polite");

  // ----------------------------------------------
  // メインメッセージ
  // ----------------------------------------------

  const title = document.createElement("h3");

  title.className = "lumia-unanswered__title";
  title.textContent = "今回は答えが見つからなかったよ。";

  container.appendChild(title);

  // ----------------------------------------------
  // 説明文
  // ----------------------------------------------

  const description = document.createElement("p");

  description.className = "lumia-unanswered__description";

  // 前半部分
  description.append(
    document.createTextNode(
      "ごめんなさい。今公開されている学校資料からは、答えを見つける",
    ),
  );

  // 意味のつながる語句をひとまとまりにする
  const keepTogether = document.createElement("span");

  keepTogether.className = "lumia-no-break";
  keepTogether.textContent = "ことが";

  description.appendChild(keepTogether);

  // 後半部分
  description.append(document.createTextNode("できませんでした。"));

  container.appendChild(description);

  // ----------------------------------------------
  // 次の行動への案内
  // ----------------------------------------------

  const guide = document.createElement("div");

  guide.className = "lumia-unanswered__guide";

  const guideTitle = document.createElement("p");

  guideTitle.className = "lumia-unanswered__guide-title";

  guideTitle.textContent = "質問を少し変えてみると、見つかるかもしれません。";

  guide.appendChild(guideTitle);

  const guideDescription = document.createElement("p");

  guideDescription.className = "lumia-unanswered__guide-description";

  guideDescription.textContent =
    "言葉を変えたり、もう少し詳しく聞いてみたりしてね。";

  guide.appendChild(guideDescription);

  container.appendChild(guide);

  // ----------------------------------------------
  // 補足
  // ----------------------------------------------

  const note = document.createElement("p");

  note.className = "lumia-unanswered__note";
  note.textContent = "入力した質問は残っています。";

  container.appendChild(note);

  // 回答欄に追加
  elements.answerBody.appendChild(container);
}

// ==================================================
// 15. 専用ローディング画面
// ==================================================

function createLoadingOverlay(screen) {
  // 既に生成済みの場合は再利用する。
  const existingOverlay = screen.querySelector("#answer-loading-overlay");

  if (existingOverlay) {
    elements.loadingOverlay = existingOverlay;
    return;
  }

  const overlay = document.createElement("div");

  overlay.id = "answer-loading-overlay";
  overlay.className = "answer-loading";
  overlay.hidden = true;
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");
  overlay.setAttribute("aria-label", "回答を準備しています");

  overlay.innerHTML = `
    <div class="answer-loading__panel">
      <div class="answer-loading__visual" aria-hidden="true">
        <span class="answer-loading__orbit answer-loading__orbit--outer"></span>
        <span class="answer-loading__orbit answer-loading__orbit--inner"></span>
        <span class="answer-loading__core"></span>
        <span class="answer-loading__spark answer-loading__spark--one"></span>
        <span class="answer-loading__spark answer-loading__spark--two"></span>
        <span class="answer-loading__spark answer-loading__spark--three"></span>
      </div>
      <p class="answer-loading__eyebrow">LUMIA / KNOWLEDGE SEARCH</p>
      <p class="answer-loading__title">あなたの質問を、整理しています。</p>
      <p class="answer-loading__description">学校の資料を確認し、質問に合った情報を探しています。</p>
      <div class="answer-loading__indicator" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
    </div>
  `;

  screen.appendChild(overlay);
  elements.loadingOverlay = overlay;
}

// ==================================================
// 16. コーギくんの状態切り替え
// ==================================================

function updateCorgiState(state) {
  try {
    setCorgiState(state);
  } catch (error) {
    // コーギくんの表示エラーで回答処理を止めない
    console.error(
      "LumiA: コーギくんの状態を変更できませんでした。",
      error?.name || "CorgiError",
    );
  }
}

// ==================================================
// 17. 回答状態の切り替え
// ==================================================

function setAnswerState(state) {
  document.body.dataset.answerState = state;

  if (elements.loadingOverlay) {
    elements.loadingOverlay.hidden = state !== ANSWER_STATE.LOADING;
  }

  switch (state) {
    // ----------------------------------------------
    // 資料を確認中
    // ----------------------------------------------

    case ANSWER_STATE.LOADING:
      updateCorgiState("reading");

      if (elements.questionModeLabel) {
        elements.questionModeLabel.textContent =
          "学校の資料を確認しています...";
      }

      break;

    // ----------------------------------------------
    // 回答成功
    // ----------------------------------------------

    case ANSWER_STATE.SUCCESS:
      updateCorgiState("explaining");

      if (elements.questionModeLabel) {
        elements.questionModeLabel.textContent = "ほかの質問はありますか？";
      }

      break;

    // ----------------------------------------------
    // 公開資料から回答を確認できなかった
    // ----------------------------------------------

    case ANSWER_STATE.UNANSWERED:
      updateCorgiState("apology");

      if (elements.questionModeLabel) {
        elements.questionModeLabel.textContent = "別の質問も試してみてね。";
      }

      break;

    // ----------------------------------------------
    // 通信・システムなどのエラー
    // ----------------------------------------------

    case ANSWER_STATE.ERROR:
      updateCorgiState("apology");

      if (elements.questionModeLabel) {
        elements.questionModeLabel.textContent =
          "もう一度質問することができます。";
      }

      break;

    default:
      console.error("LumiA: 不明な回答状態です。", state);
  }
}

// ==================================================
// 18. 調べ中の表示
// ==================================================

function setLoadingState() {
  setAnswerState(ANSWER_STATE.LOADING);

  elements.answerBody.textContent =
    "学校の資料を確認し、回答を準備しています。";

  setQuestionFormDisabled(true);
}

// ==================================================
// 19. 質問フォームの有効・無効
// ==================================================

function setQuestionFormDisabled(disabled) {
  if (elements.questionInput) {
    elements.questionInput.disabled = disabled;
  }

  if (elements.submitButton) {
    elements.submitButton.disabled = disabled;
  }
}

// ==================================================
// 20. 前の回答をクリア
// ==================================================

function clearPreviousAnswer() {
  elements.answerBody.replaceChildren();

  // スクロール案内を非表示
  if (elements.scrollHint) {
    elements.scrollHint.hidden = true;
  }

  // 既存のインラインエラーも削除
  if (window.LumiAError?.clearInline) {
    window.LumiAError.clearInline(elements.answerBody);
  }
}

// ==================================================
// 21. API接続処理
// ==================================================

async function requestAnswer(question) {
  const authMode = window.LumiaApp?.getAuthMode?.();

  if (authMode === "school") {
    return sendSchoolQuestion(question);
  }

  if (authMode === "guest") {
    return sendGuestQuestion(question);
  }

  throw new ApiError(
    "ログイン状態を確認できません。もう一度ログインしてください。",
    401,
    null,
    "AUTH_REQUIRED",
  );
}

// ==================================================
// 21.5 回答スクロール案内
// ==================================================

function updateAnswerScrollHint() {
  const answerBody = elements.answerBody;
  const scrollHint = elements.scrollHint;

  if (!answerBody || !scrollHint) {
    return;
  }

  // 成功した回答以外（初期表示・確認中・未回答・エラー）では表示しない。
  if (document.body.dataset.answerState !== ANSWER_STATE.SUCCESS) {
    scrollHint.hidden = true;
    return;
  }

  // 本文が実際にスクロール可能か確認
  const canScroll = answerBody.scrollHeight > answerBody.clientHeight + 5;

  // 最下部まで読んだか確認
  const isAtBottom =
    answerBody.scrollTop + answerBody.clientHeight >=
    answerBody.scrollHeight - 5;

  // スクロール不要、または最後まで読んだ場合は空白ごと非表示
  scrollHint.hidden = !canScroll || isAtBottom;
}

// スクロール案内のイベント設定
function setupAnswerScrollHint() {
  const answerBody = elements.answerBody;
  const scrollHint = elements.scrollHint;

  if (!answerBody || !scrollHint) {
    return;
  }

  // 本文をスクロールしたときに再判定
  answerBody.addEventListener("scroll", updateAnswerScrollHint, {
    passive: true,
  });

  // 画面サイズ変更時にも再判定
  window.addEventListener("resize", updateAnswerScrollHint);

  // 回答内容や本文サイズの変化を監視
  const mutationObserver = new MutationObserver(() => {
    requestAnimationFrame(updateAnswerScrollHint);
  });

  mutationObserver.observe(answerBody, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  // フォント読み込みや画面幅変更による本文サイズの変化も監視
  if ("ResizeObserver" in window) {
    const resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(updateAnswerScrollHint);
    });

    resizeObserver.observe(answerBody);
  }

  // 初期状態は非表示
  scrollHint.hidden = true;
}

// ==================================================
// 22. AI回答の表示
// ==================================================

function displayAnswer(result) {
  // 回答データの確認
  validateAnswerResult(result);

  // 回答本文を取得
  // 改行コードをLFに統一する
  const answerText = result.answer.replace(/\r\n?/g, "\n").trim();

  // 回答本文専用の段落要素を作成
  const answerParagraph = document.createElement("p");

  answerParagraph.className = "answer-body__text";

  // textContentを使用して安全に表示する
  // HTMLタグなどを実行させない
  answerParagraph.textContent = answerText;

  // 回答欄をクリアして本文を追加
  elements.answerBody.replaceChildren(answerParagraph);

  // 回答本文の表示後にスクロール案内を判定
  requestAnimationFrame(updateAnswerScrollHint);
}

// ==================================================
// 23. エラーの種類に応じた処理
// ==================================================

function showAnswerError(error, retryCallback, question) {
  // エラー状態へ切り替え
  setAnswerState(ANSWER_STATE.ERROR);

  const errorCode = error?.code || "UNKNOWN";

  // ----------------------------------------------
  // 認証エラー
  // ----------------------------------------------

  if (errorCode === "AUTH_REQUIRED") {
    preserveQuestion(question);

    if (window.LumiAError?.redirect) {
      window.LumiAError.redirect("auth");
      return;
    }

    showInlineError(
      "ログインが必要です。ログイン画面から認証してください。",
      null,
      {
        title: "ログインが必要です",
        description: "ログイン後、もう一度質問をお試しください。",
        note: "入力した質問は保持されています。",
      },
    );

    return;
  }

  // ----------------------------------------------
  // API設定エラー
  // ----------------------------------------------

  if (errorCode === "CONFIG") {
    redirectToError("system");
    return;
  }

  // ----------------------------------------------
  // アクセス権限エラー
  // ----------------------------------------------

  if (errorCode === "FORBIDDEN") {
    showInlineError("この操作を行う権限がありません。", null, {
      title: "アクセスできませんでした",
      description:
        "この操作を行う権限がないようです。必要に応じて管理者にお問い合わせください。",
      note: "入力した質問は保持されています。",
    });

    return;
  }

  // ----------------------------------------------
  // 認証セッション取得エラー
  // ----------------------------------------------

  if (errorCode === "AUTH_SESSION_FAILED") {
    preserveQuestion(question);

    redirectToError("auth");
    return;
  }

  // ----------------------------------------------
  // 認証設定エラー
  // ----------------------------------------------

  if (errorCode === "AUTH_CONFIG_ERROR") {
    redirectToError("system");
    return;
  }

  // ----------------------------------------------
  // 認証処理エラー
  // ----------------------------------------------

  if (errorCode === "AUTH_OPERATION_FAILED") {
    redirectToError("system");
    return;
  }

  // ----------------------------------------------
  // 通信・サーバーエラー
  // ----------------------------------------------

  if (
    errorCode === "NETWORK" ||
    errorCode === "TIMEOUT" ||
    errorCode === "SERVER"
  ) {
    showInlineError(
      "少し時間をおいて、もう一度。",
      retryCallback,
      STORYBOOK_ERROR_OPTIONS,
    );

    return;
  }

  // ----------------------------------------------
  // データエラー
  // ----------------------------------------------

  if (errorCode === "DATA") {
    showInlineError("回答をうまく準備できませんでした。", retryCallback, {
      ...STORYBOOK_ERROR_OPTIONS,
      description:
        "回答データを正しく処理できなかったようです。質問内容は残っていますので、もう一度答えを探してみましょう。",
    });

    return;
  }

  // ----------------------------------------------
  // その他のエラー
  // ----------------------------------------------

  showInlineError(
    "少し時間をおいて、もう一度。",
    retryCallback,
    STORYBOOK_ERROR_OPTIONS,
  );
}

// ==================================================
// 24. 共通エラー画面への遷移
// ==================================================

function redirectToError(type) {
  if (window.LumiAError?.redirect) {
    window.LumiAError.redirect(type);
    return;
  }

  // 共通エラーハンドラーが利用できない場合
  window.location.href = ERROR_PAGE_URL;
}

// ==================================================
// 25. 共通インラインエラー表示
// ==================================================

function showInlineError(message, retryCallback = null, options = {}) {
  /*
   * 重要：
   * 調べ中の表示や古い回答を残さない。
   * エラー表示を行う前に回答欄を一度空にする。
   */

  elements.answerBody.replaceChildren();

  // 共通エラーハンドラーを利用
  if (window.LumiAError?.showInline) {
    window.LumiAError.showInline(
      elements.answerBody,
      message,
      retryCallback,
      options,
    );

    return;
  }

  // ----------------------------------------------
  // 共通エラーハンドラーが利用できない場合
  // ----------------------------------------------

  const errorContainer = document.createElement("section");

  const isStorybook = options.variant === "storybook";

  errorContainer.className = isStorybook
    ? "lumia-inline-error lumia-inline-error--storybook"
    : "lumia-inline-error";

  errorContainer.setAttribute("role", "alert");
  errorContainer.setAttribute("aria-live", "assertive");

  // タイトル
  // Storybook形式ではタイトルを表示しない
  if (!isStorybook && options.title) {
    const titleElement = document.createElement("h3");

    titleElement.className = "lumia-inline-error__title";

    titleElement.textContent = options.title;

    errorContainer.appendChild(titleElement);
  }

  // メッセージ
  const messageElement = document.createElement("p");

  messageElement.className = "lumia-inline-error__message";

  messageElement.textContent = message;

  errorContainer.appendChild(messageElement);

  // 説明文
  if (options.description) {
    const descriptionElement = document.createElement("p");

    descriptionElement.className = "lumia-inline-error__description";

    descriptionElement.textContent = options.description;

    errorContainer.appendChild(descriptionElement);
  }

  // 再試行ボタン
  if (typeof retryCallback === "function") {
    const retryButton = document.createElement("button");

    retryButton.type = "button";
    retryButton.className = "lumia-inline-error__retry";

    retryButton.textContent = options.retryLabel || "もう一度試す";

    retryButton.addEventListener("click", async () => {
      if (retryButton.disabled) {
        return;
      }

      retryButton.disabled = true;

      retryButton.setAttribute("aria-busy", "true");

      try {
        await retryCallback();
      } catch (error) {
        // 再試行処理側でエラー表示を管理する
      } finally {
        if (retryButton.isConnected) {
          retryButton.disabled = false;
          retryButton.removeAttribute("aria-busy");
        }
      }
    });

    errorContainer.appendChild(retryButton);
  }

  // 注意書き
  if (options.note) {
    const noteElement = document.createElement("p");

    noteElement.className = "lumia-inline-error__note";

    noteElement.textContent = options.note;

    errorContainer.appendChild(noteElement);
  }

  elements.answerBody.appendChild(errorContainer);
}

// ==================================================
// 26. 初期化処理の実行
// ==================================================

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeAnswerPage, {
    once: true,
  });
} else {
  initializeAnswerPage();
}
