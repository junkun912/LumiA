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
・API通信エラーの表示

【API】
GET /history

【認証】
Cognitoアクセストークンを使用
==================================================
*/

"use strict";

import { apiGet, ApiError } from "./api.js";

// ==================================================
// 1. 設定
// ==================================================

const HISTORY_DISPLAY_LIMIT = 5;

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

  setupSearch();
  setupFilter();
  setupMoreButton();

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

    renderHistory();

    showHistoryError(getHistoryErrorMessage(error));
  } finally {
    historyList.setAttribute("aria-busy", "false");
  }
}

// ==================================================
// 6. APIレスポンスの変換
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
    answer: item.answer ?? null,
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
// 7. 検索機能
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
// 8. 絞り込み機能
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
// 9. すべて表示ボタン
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
// 10. 履歴データの絞り込み
// ==================================================

function getFilteredHistory() {
  return historyData.filter((item) => {
    // 回答状態による絞り込み
    const matchesStatus =
      currentFilter === "all" || item.status === currentFilter;

    // 質問内容・未回答理由・改善ヒントを検索対象にする
    const searchableText = [
      item.question,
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
// 11. HTMLエスケープ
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
// 12. 日付表示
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
// 13. 未回答理由・改善ヒント生成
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
// 14. 履歴カード生成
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

  const unansweredDetails = createUnansweredDetails(item);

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

      ${unansweredDetails}

    </article>
  `;
}

// ==================================================
// 15. 履歴件数表示
// ==================================================

function updateHistoryCount(totalCount) {
  historyCount.textContent = `${totalCount}件の質問`;
}

// ==================================================
// 16. 展開ボタン表示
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
// 17. 履歴なし・検索結果なし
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
// 18. エラー表示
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
// 19. 履歴一覧の描画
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
// 20. 初期化実行
// ==================================================

initializeHistory();
