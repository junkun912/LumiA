/*
==================================================
LumiA

ファイル名：history.js

質問履歴画面専用JavaScript

【主な機能】
・AWS APIから質問履歴を取得
・回答済み／未回答の絞り込み
・キーワード検索
・最初の5件表示
・すべて表示／5件に戻す
・履歴なし／検索結果なしの表示
・未回答理由の表示
・次の質問への改善ヒント表示
・回答済みカードのAI回答アコーディオン表示
・API通信エラーの表示

【API】
GET /history

【認証】
学校の共通認証アクセストークンを使用
==================================================
*/

"use strict";

import { apiGet, ApiError } from "./api.js";

// ==================================================
// 1. 設定
// ==================================================

const HISTORY_DISPLAY_LIMIT = 5;

// 公開検索確認コードの形式
const PUBLIC_VERIFICATION_CODE_PATTERN = /\bLUMIA-[A-Z0-9]+-PUBLIC-\d+\b/gi;

// ==================================================
// 2. DOM取得
// ==================================================

let historyList = null;
let historyCount = null;
let historySearchInput = null;
let historyFilterButtons = [];
let historyMore = null;
let historyMoreButton = null;
let historyMoreLabel = null;
let historyEmpty = null;
let historyEmptyTitle = null;
let historyEmptyDescription = null;
let historyErrorContainer = null;

// ==================================================
// 3. 状態管理
// ==================================================

let historyData = [];

let currentFilter = "all";
let currentKeyword = "";
let isShowingAll = false;

// 展開中の回答IDを管理
let expandedAnswerIds = new Set();

let initializedHistoryScreen = null;

// ==================================================
// 4. 初期化
// ==================================================

export function initializeHistory() {
  const currentScreen = document.querySelector(".history-screen");

  if (!currentScreen) {
    return;
  }

  // 同じ画面へのイベント二重登録を防止
  if (initializedHistoryScreen === currentScreen) {
    return;
  }

  historyList = currentScreen.querySelector("#history-list");
  historyCount = currentScreen.querySelector("#history-count");
  historySearchInput = currentScreen.querySelector("#history-search-input");

  historyFilterButtons = Array.from(
    currentScreen.querySelectorAll(".history-filter__button"),
  );

  historyMore = currentScreen.querySelector("#history-more");
  historyMoreButton = currentScreen.querySelector("#history-more-button");
  historyMoreLabel = currentScreen.querySelector("#history-more-label");

  historyEmpty = currentScreen.querySelector("#history-empty");
  historyEmptyTitle = currentScreen.querySelector("#history-empty-title");

  historyEmptyDescription = currentScreen.querySelector(
    "#history-empty-description",
  );

  historyErrorContainer = currentScreen.querySelector(
    "#history-error-container",
  );

  if (!historyList || !historyCount || !historySearchInput || !historyEmpty) {
    console.error("LumiA: 質問履歴画面の必要なHTML要素が見つかりません。");
    return;
  }

  initializedHistoryScreen = currentScreen;

  historyData = [];
  currentFilter = "all";
  currentKeyword = "";
  isShowingAll = false;
  expandedAnswerIds = new Set();

  setupSearch();
  setupFilter();
  setupMoreButton();
  setupAnswerToggle();

  // AWS APIから履歴を取得
  loadHistory();
}

// ==================================================
// 5. AWS APIから履歴を取得
// ==================================================

async function loadHistory() {
  if (!historyList) {
    return;
  }

  historyList.setAttribute("aria-busy", "true");

  hideHistoryError();

  try {
    const response = await apiGet("history");

    if (!response || !Array.isArray(response.items)) {
      throw new ApiError(
        "履歴データの形式が正しくありません。",
        0,
        response,
        "DATA",
      );
    }

    historyData = response.items.map((item) => normalizeHistoryItem(item));

    // 新しい履歴から順番に表示
    historyData.sort((a, b) => b.createdAt - a.createdAt);

    renderHistory();
  } catch (error) {
    console.error("LumiA: 質問履歴の取得に失敗しました。", error);

    historyData = [];
    expandedAnswerIds = new Set();

    renderHistory();

    showHistoryError(getHistoryErrorMessage(error));
  } finally {
    historyList.setAttribute("aria-busy", "false");
  }
}

// ==================================================
// 6. 公開検索確認コードの除外
// ==================================================

function removePublicVerificationCode(value) {
  return (
    String(value ?? "")
      // 確認コードだけの行を削除
      .replace(/^[ \t]*LUMIA-[A-Z0-9]+-PUBLIC-\d+[ \t]*$/gim, "")
      // 文章中に含まれる確認コードも削除
      .replace(PUBLIC_VERIFICATION_CODE_PATTERN, "")
      // 不要な空行を整理
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

// ==================================================
// 7. APIレスポンスの変換
// ==================================================

function normalizeHistoryItem(item) {
  if (!item || typeof item !== "object") {
    throw new ApiError("履歴データの形式が正しくありません。", 0, item, "DATA");
  }

  const questionId = item.questionId;

  if (typeof questionId !== "string" || !questionId.trim()) {
    throw new ApiError("履歴IDを取得できませんでした。", 0, item, "DATA");
  }

  let status;

  if (item.result === "SUCCESS") {
    status = "answered";
  } else if (item.result === "UNANSWERED") {
    status = "unanswered";
  } else {
    throw new ApiError(
      "履歴の回答状態を判定できませんでした。",
      0,
      item,
      "DATA",
    );
  }

  const createdAt = Number(item.createdAt);

  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    throw new ApiError("履歴の日時を取得できませんでした。", 0, item, "DATA");
  }

  return {
    id: questionId,
    question: String(item.question ?? ""),

    // 公開検索確認コードを除外した回答本文
    answer:
      item.answer == null ? null : removePublicVerificationCode(item.answer),

    answerId: item.answerId ?? null,
    createdAt,
    date: formatHistoryDate(createdAt),
    status,

    // APIから情報が返ってきた場合のみ使用
    reasonCode: item.reasonCode ?? null,
    reasonTitle: item.reasonTitle ?? null,
    reason: item.reason ?? null,
    suggestion: item.suggestion ?? null,
  };
}

// ==================================================
// 8. 検索機能
// ==================================================

function setupSearch() {
  historySearchInput.addEventListener("input", (event) => {
    currentKeyword = event.target.value.trim().toLowerCase();

    // 検索条件変更時は5件表示に戻す
    isShowingAll = false;

    renderHistory();
  });
}

// ==================================================
// 9. 絞り込み機能
// ==================================================

function setupFilter() {
  historyFilterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const selectedFilter = button.dataset.filter;

      if (!["all", "answered", "unanswered"].includes(selectedFilter)) {
        return;
      }

      currentFilter = selectedFilter;

      // ボタンの選択状態を更新
      historyFilterButtons.forEach((filterButton) => {
        const isActive = filterButton.dataset.filter === currentFilter;

        filterButton.classList.toggle(
          "history-filter__button--active",
          isActive,
        );

        filterButton.setAttribute("aria-pressed", String(isActive));
      });

      // 絞り込み変更時は5件表示に戻す
      isShowingAll = false;

      renderHistory();
    });
  });
}

// ==================================================
// 10. すべて表示ボタン
// ==================================================

function setupMoreButton() {
  if (!historyMoreButton) {
    return;
  }

  historyMoreButton.addEventListener("click", () => {
    isShowingAll = !isShowingAll;

    renderHistory();
  });
}

// ==================================================
// 11. AI回答のアコーディオン
// ==================================================

function setupAnswerToggle() {
  if (!historyList) {
    return;
  }

  // イベント委譲により、再描画後も動作させる
  historyList.addEventListener("click", (event) => {
    const target =
      event.target instanceof Element
        ? event.target
        : event.target.parentElement;

    const button = target?.closest("[data-history-answer-toggle]");

    if (!button || !historyList.contains(button)) {
      return;
    }

    const questionId = button.dataset.historyId;

    if (!questionId) {
      return;
    }

    // 展開・折りたたみを切り替える
    if (expandedAnswerIds.has(questionId)) {
      expandedAnswerIds.delete(questionId);
    } else {
      expandedAnswerIds.add(questionId);
    }

    renderHistory();
  });
}

// ==================================================
// 12. 履歴データの絞り込み
// ==================================================

function getFilteredHistory() {
  return historyData.filter((item) => {
    // 回答状態による絞り込み
    const matchesStatus =
      currentFilter === "all" || item.status === currentFilter;

    // 質問内容・回答内容・未回答理由・改善ヒントを検索対象にする
    const searchableText = [
      item.question,
      item.answer,
      item.reasonTitle,
      item.reason,
      item.suggestion,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    const matchesKeyword =
      !currentKeyword || searchableText.includes(currentKeyword);

    return matchesStatus && matchesKeyword;
  });
}

// ==================================================
// 13. HTMLエスケープ
// ==================================================

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };

    return entities[character];
  });
}

// ==================================================
// 14. 回答パネルID生成
// ==================================================

function createAnswerPanelId(questionId) {
  const safeId = String(questionId).replace(/[^a-zA-Z0-9_-]/g, "-");

  return `history-answer-${safeId}`;
}

// ==================================================
// 15. 日付表示
// ==================================================

function formatHistoryDate(timestamp) {
  const date = new Date(timestamp * 1000);

  if (Number.isNaN(date.getTime())) {
    return "日時不明";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");

  return `${year}/${month}/${day} ${hours}:${minutes}`;
}

// ==================================================
// 16. 未回答理由・改善ヒント生成
// ==================================================

function createUnansweredDetails(item) {
  if (item.status !== "unanswered") {
    return "";
  }

  // APIから理由・ヒントが返っていない場合は表示しない
  if (!item.reason && !item.suggestion && !item.reasonTitle) {
    return "";
  }

  const reasonTitle = item.reasonTitle || "回答できなかった理由";

  const reason = item.reason ? escapeHTML(item.reason) : "";

  const suggestion = item.suggestion ? escapeHTML(item.suggestion) : "";

  return `
    <div class="history-item__details">

      ${
        reason || item.reasonTitle
          ? `
            <section
              class="history-item__reason"
              aria-label="回答できなかった理由"
            >
              <div class="history-item__details-heading">
                <span
                  class="history-item__details-icon"
                  aria-hidden="true"
                >
                  !
                </span>

                <h3 class="history-item__details-title">
                  回答できなかった理由
                </h3>
              </div>

              <span class="history-item__reason-label">
                ${escapeHTML(reasonTitle)}
              </span>

              ${
                reason
                  ? `
                    <p class="history-item__details-text">
                      ${reason}
                    </p>
                  `
                  : ""
              }
            </section>
          `
          : ""
      }

      ${
        suggestion
          ? `
            <section
              class="history-item__suggestion"
              aria-label="次の質問へのヒント"
            >
              <div class="history-item__details-heading">
                <span
                  class="history-item__suggestion-icon"
                  aria-hidden="true"
                >
                  ?
                </span>

                <h3 class="history-item__details-title">
                  次の質問へのヒント
                </h3>
              </div>

              <p class="history-item__details-text">
                ${suggestion}
              </p>
            </section>
          `
          : ""
      }

    </div>
  `;
}

// ==================================================
// 17. AI回答パネル生成
// ==================================================

function createAnswerDetails(item) {
  if (item.status !== "answered") {
    return "";
  }

  const answer = String(item.answer ?? "").trim();

  // 回答データがない場合
  if (!answer) {
    return `
      <p class="history-item__details-text">
        回答内容を取得できませんでした。
      </p>
    `;
  }

  const isExpanded = expandedAnswerIds.has(item.id);
  const panelId = createAnswerPanelId(item.id);

  return `
    <div class="history-item__answer-area">

      <button
        type="button"
        class="history-item__link history-item__answer-button"
        data-history-answer-toggle
        data-history-id="${escapeHTML(item.id)}"
        aria-expanded="${isExpanded}"
        aria-controls="${panelId}"
      >
        ${isExpanded ? "回答を閉じる" : "回答を見る"}

        <svg
          class="history-item__answer-icon ${
            isExpanded ? "history-item__answer-icon--open" : ""
          }"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6"></path>
        </svg>
      </button>

      <div
        id="${panelId}"
        class="history-item__details"
        ${isExpanded ? "" : "hidden"}
      >
        <section
          class="history-item__suggestion"
          style="grid-column: 1 / -1;"
          aria-label="AIの回答"
        >
          <div class="history-item__details-heading">

            <span
              class="history-item__suggestion-icon"
              aria-hidden="true"
            >
              ✦
            </span>

            <h3 class="history-item__details-title">
              AIの回答
            </h3>

          </div>

          <p class="history-item__details-text">
            ${escapeHTML(answer).replace(/\r?\n/g, "<br>")}
          </p>
        </section>
      </div>

    </div>
  `;
}

// ==================================================
// 18. 履歴カード生成
// ==================================================

function createHistoryItem(item) {
  const isAnswered = item.status === "answered";

  const statusClass = isAnswered
    ? "history-item__status--answered"
    : "history-item__status--unanswered";

  const statusLabel = isAnswered ? "回答済み" : "未回答";

  const statusIcon = isAnswered
    ? ""
    : `
      <span
        class="history-item__status-icon"
        aria-hidden="true"
      >
        !
      </span>
    `;

  const details = isAnswered
    ? createAnswerDetails(item)
    : createUnansweredDetails(item);

  return `
    <article
      class="history-item ${
        isAnswered ? "history-item--answered" : "history-item--unanswered"
      }"
      data-history-id="${escapeHTML(item.id)}"
    >

      <div class="history-item__main">

        <div class="history-item__meta">

          <time class="history-item__date">
            ${escapeHTML(item.date)}
          </time>

          <span class="history-item__status ${statusClass}">
            ${statusIcon}
            ${statusLabel}
          </span>

        </div>

        <p class="history-item__question">
          ${escapeHTML(item.question)}
        </p>

      </div>

      ${details}

    </article>
  `;
}

// ==================================================
// 19. 履歴件数表示
// ==================================================

function updateHistoryCount(totalCount) {
  historyCount.textContent = `${totalCount}件の質問`;
}

// ==================================================
// 20. 展開ボタン表示
// ==================================================

function updateMoreButton(totalCount) {
  if (!historyMore || !historyMoreButton || !historyMoreLabel) {
    return;
  }

  // 5件以下ならボタンを表示しない
  const shouldShowButton = totalCount > HISTORY_DISPLAY_LIMIT;

  historyMore.hidden = !shouldShowButton;

  if (!shouldShowButton) {
    return;
  }

  if (isShowingAll) {
    historyMoreLabel.textContent = "5件に戻す";
    historyMoreButton.setAttribute("aria-expanded", "true");
  } else {
    historyMoreLabel.textContent = "すべて表示";
    historyMoreButton.setAttribute("aria-expanded", "false");
  }
}

// ==================================================
// 21. 履歴なし・検索結果なし
// ==================================================

function updateEmptyState(totalCount) {
  const isEmpty = totalCount === 0;

  historyEmpty.hidden = !isEmpty;

  if (!isEmpty) {
    return;
  }

  if (historyData.length === 0) {
    if (historyEmptyTitle) {
      historyEmptyTitle.textContent = "質問履歴はまだありません";
    }

    if (historyEmptyDescription) {
      historyEmptyDescription.textContent =
        "LumiAに質問すると、ここに履歴が表示されます。";
    }
  } else {
    if (historyEmptyTitle) {
      historyEmptyTitle.textContent = "該当する質問が見つかりませんでした";
    }

    if (historyEmptyDescription) {
      historyEmptyDescription.textContent =
        "検索キーワードや絞り込み条件を変更してみてください。";
    }
  }
}

// ==================================================
// 22. エラー表示
// ==================================================

function showHistoryError(message) {
  if (!historyErrorContainer) {
    return;
  }

  historyErrorContainer.textContent = message;
  historyErrorContainer.hidden = false;
}

function hideHistoryError() {
  if (!historyErrorContainer) {
    return;
  }

  historyErrorContainer.textContent = "";
  historyErrorContainer.hidden = true;
}

function getHistoryErrorMessage(error) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "AUTH_REQUIRED":
        return "ログイン情報を確認できませんでした。再度ログインしてください。";

      case "FORBIDDEN":
        return "質問履歴を取得する権限がありません。";

      case "NETWORK":
      case "TIMEOUT":
        return "通信に失敗しました。ネットワークを確認して、再度お試しください。";

      case "DATA":
        return "履歴データを正しく読み取れませんでした。";

      default:
        return error.message || "質問履歴を取得できませんでした。";
    }
  }

  return "質問履歴を取得できませんでした。時間をおいて再度お試しください。";
}

// ==================================================
// 23. 履歴一覧の描画
// ==================================================

function renderHistory() {
  if (!historyList) {
    return;
  }

  historyList.setAttribute("aria-busy", "true");

  try {
    // 検索・絞り込み後の履歴を取得
    const filteredHistory = getFilteredHistory();

    const totalCount = filteredHistory.length;

    // 初期表示は5件、展開後は全件
    const displayHistory = isShowingAll
      ? filteredHistory
      : filteredHistory.slice(0, HISTORY_DISPLAY_LIMIT);

    // 表示対象から外れた回答の展開状態を整理
    const visibleIds = new Set(displayHistory.map((item) => item.id));

    expandedAnswerIds = new Set(
      [...expandedAnswerIds].filter((id) => visibleIds.has(id)),
    );

    // 履歴カードを生成
    historyList.innerHTML = displayHistory
      .map((item) => createHistoryItem(item))
      .join("");

    // 件数を更新
    updateHistoryCount(totalCount);

    // 展開ボタンを更新
    updateMoreButton(totalCount);

    // 空状態を更新
    updateEmptyState(totalCount);

    // 履歴がない場合は一覧を非表示
    historyList.hidden = totalCount === 0;
  } finally {
    historyList.setAttribute("aria-busy", "false");
  }
}

// ==================================================
// 24. 初期化実行
// ==================================================

initializeHistory();
