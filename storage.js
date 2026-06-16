/**
 * storage.js
 * ============================================================
 * localStorage への読み書きをまとめたファイル
 *
 * 保存するデータは2種類：
 *   1. 対戦履歴  (LS_HISTORY)
 *   2. 苦手問題  (LS_WEAK)  ← v2: question/answer フィールドに変更
 *
 * ※ キー末尾のバージョン番号を上げると古いデータと区別できます。
 *    データ構造を変えた場合は必ず番号を上げてください。
 * ============================================================
 */

// localStorage キー名
const LS_HISTORY     = 'kanken_history_v1';  // 対戦履歴（形式変更なし）
const LS_WEAK        = 'kanken_weak_v2';     // 苦手問題（v2: question/answer に変更）
const LS_LAST_PLAYED = 'kanken_lastplayed_v1'; // 最終プレイ日（級ごと）

// ============================================================
// 共通：低レベル読み書き
// ============================================================

/**
 * localStorage から値を取得する
 * @param {string} key
 * @returns {any|null}
 */
function lsGet(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.warn('[storage] lsGet 失敗:', key, e);
    return null;
  }
}

/**
 * localStorage に値を保存する
 * @param {string} key
 * @param {any}    value
 */
function lsSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('[storage] lsSet 失敗:', key, e);
  }
}

// ============================================================
// 対戦履歴
//
// 形式: Array of {
//   date:       string   "2026/05/27 14:30"
//   grade:      number|'all'
//   gradeLabel: string   "漢検8級"
//   win:        boolean
//   correct:    number
//   miss:       number
//   avgSpeed:   string|null  "2.1"
//   bestSpeed:  string|null  "0.8"
// }
// 新しい順（先頭が最新）、最大50件
// ============================================================

/** 対戦履歴を全件取得する */
function loadHistory() {
  return lsGet(LS_HISTORY) || [];
}

/** 対戦履歴を全件保存する */
function saveHistory(records) {
  lsSet(LS_HISTORY, records);
}

/**
 * 対戦履歴に1件追加する（先頭に追加、最大50件）
 * @param {Object} record
 */
function addHistory(record) {
  const list = loadHistory();
  list.unshift(record);
  if (list.length > 50) list.pop();
  saveHistory(list);
}

/** 対戦履歴をすべて削除する */
function clearHistory() {
  lsSet(LS_HISTORY, []);
}

// ============================================================
// 苦手問題
//
// 形式: Object（辞書）{
//   "問題文字列": {
//     question:  string   出題文字（漢字など）
//     answer:    string   正解（読みなど）
//     category:  string   "kanji" など
//     level:     string   "漢検8級" など
//     kanken:    number   漢検級番号
//     missCount: number   ← 同じ問題をミスするたびに +1
//   },
//   ...
// }
// ============================================================

/** 苦手問題データを全件取得する */
function loadWeak() {
  return lsGet(LS_WEAK) || {};
}

/** 苦手問題データを全件保存する */
function saveWeak(data) {
  lsSet(LS_WEAK, data);
}

/**
 * 苦手問題に1件追加（同じ問題なら missCount を +1）
 * @param {{ question, answer, category, level, kanken }} quizItem
 */
function addWeakKanji(quizItem) {
  const data  = loadWeak();
  const key   = quizItem.question; // 問題文字列をキーにする
  const today = todayStr();

  if (data[key]) {
    // すでに記録あり → ミス回数を増やす
    data[key].missCount++;
    // ミス日付の履歴を追加（同日内の複数ミスは1回だけ記録）
    if (!data[key].missDates) data[key].missDates = []; // 既存データへの後方互換
    if (!data[key].missDates.includes(today)) {
      data[key].missDates.push(today);
    }
  } else {
    // 初めてのミス → 新規追加
    data[key] = {
      question:  quizItem.question,
      answer:    quizItem.answer,
      category:  quizItem.category,
      level:     quizItem.level,
      kanken:    quizItem.kanken,
      missCount: 1,
      missDates: [today],
    };
  }

  saveWeak(data);
}

/** 苦手問題データをすべて削除する */
function clearWeak() {
  lsSet(LS_WEAK, {});
}

/**
 * 苦手問題を1件削除する（特訓モードで正解→卒業時に使用）
 * @param {string} questionKey - 問題文字列（例："海"）
 */
function removeWeakKanji(questionKey) {
  const data = loadWeak();
  if (data[questionKey]) {
    delete data[questionKey];
    saveWeak(data);
  }
}

/**
 * 苦手問題をミス回数の多い順に並べた配列で返す
 * @returns {Array}
 */
function weakAsSortedArray() {
  const data = loadWeak();
  return Object.values(data).sort((a, b) => b.missCount - a.missCount);
}

// ============================================================
// 最終プレイ日
//
// 形式: Object {
//   "kanji:10": "2025-06-06",
//   "kanji:9":  "2025-06-04",
//   "kanji:all": "2025-06-06",
//   "english:5": "2025-06-01",   ← 将来の拡張例
//   ...
// }
// キー形式: "category:grade" で将来の拡張にも対応
// ============================================================

/** 最終プレイ日データを全件取得する */
function loadLastPlayed() {
  return lsGet(LS_LAST_PLAYED) || {};
}

/** 最終プレイ日データを全件保存する */
function saveLastPlayed(data) {
  lsSet(LS_LAST_PLAYED, data);
}

/**
 * 最終プレイ日を記録する（ゲーム終了時に呼ぶ）
 * @param {string}        category - "kanji" | "english" | ...
 * @param {number|string} grade    - 漢検級番号(10〜1) or 'all'
 */
function setLastPlayed(category, grade) {
  const data = loadLastPlayed();
  const key  = category + ':' + grade;
  data[key]  = todayStr(); // "YYYY-MM-DD" ローカル時刻
  saveLastPlayed(data);
}

/**
 * 最終プレイ日を取得する
 * @param {string}        category
 * @param {number|string} grade
 * @returns {string|null} "YYYY-MM-DD" or null（未プレイ）
 */
function getLastPlayed(category, grade) {
  const data = loadLastPlayed();
  return data[category + ':' + grade] || null;
}

// ============================================================
// 日付ヘルパー
// ============================================================

/** 今日の日付を "YYYY-MM-DD" で返す（ローカル時刻） */
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// ============================================================
// 日別学習ログ（カレンダー用）
//
// 形式: Object {
//   "2025-06-06": {
//     sessions: [
//       { category:"kanji",    grade:10,      totalQ:15, correct:12, miss:3 },
//       { category:"kanji",    grade:"all",   totalQ:20, correct:18, miss:2 },
//       { category:"training", grade:"training", totalQ:8, correct:6, miss:2 }
//     ]
//   },
//   ...
// }
// ============================================================

const LS_DAILY_LOG = 'kanken_daily_v1';

/** 日別ログを全件取得する */
function loadDailyLog() {
  return lsGet(LS_DAILY_LOG) || {};
}

/** 日別ログを保存する */
function saveDailyLog(data) {
  lsSet(LS_DAILY_LOG, data);
}

/**
 * 今日のログにセッションを1件追加する
 * @param {Object} session - { category, grade, totalQ, correct, miss }
 */
function logDailySession(session) {
  const log   = loadDailyLog();
  const today = todayStr();
  if (!log[today]) log[today] = { sessions: [] };
  log[today].sessions.push(session);
  saveDailyLog(log);
}

// ============================================================
// 級別累積成績（級別成績タブ用）
//
// 形式: Object {
//   "kanji:10":  { totalQ:120, correct:98, miss:22 },
//   "kanji:9":   { totalQ:50,  correct:42, miss:8 },
//   "kanji:all": { totalQ:30,  correct:25, miss:5 },
//   ...
// }
// lastPlayed は LS_LAST_PLAYED 側で管理（重複させない）
// ============================================================

const LS_GRADE_STATS = 'kanken_gradestats_v1';

/** 級別成績を全件取得する */
function loadGradeStats() {
  return lsGet(LS_GRADE_STATS) || {};
}

/** 級別成績を保存する */
function saveGradeStats(data) {
  lsSet(LS_GRADE_STATS, data);
}

/**
 * 級別成績を累積更新する
 * @param {string}        category - "kanji" など
 * @param {number|string} grade    - 10〜1 or "all"
 * @param {number}        correct
 * @param {number}        miss
 */
function updateGradeStats(category, grade, correct, miss) {
  const stats = loadGradeStats();
  const key   = category + ':' + grade;
  if (!stats[key]) {
    stats[key] = { totalQ: 0, correct: 0, miss: 0 };
  }
  stats[key].totalQ  += correct + miss;
  stats[key].correct += correct;
  stats[key].miss    += miss;
  saveGradeStats(stats);
}

// ============================================================
// 直近50問の正答率（級別ローリングウィンドウ）
//
// 「累計ではなく今の実力」を見せるための仕組み。
// 1問解くたびに結果（正解/ミス）を追加し、古いものから50問を超えた分は捨てる。
//
// 形式: Object {
//   "kanji:8":   [1, 0, 1, 1, 0, ...],  // 1=正解 / 0=ミス、末尾が最新、最大50件
//   "kanji:all": [1, 1, 0, ...],
//   ...
// }
// ============================================================

const LS_RECENT = 'kanken_recent_v1';

/** 直近結果データを全件取得 */
function loadRecent() {
  return lsGet(LS_RECENT) || {};
}

/** 直近結果データを保存 */
function saveRecent(data) {
  lsSet(LS_RECENT, data);
}

/**
 * 1問の結果を直近リストに追加する（ローリング・最大50件）
 * @param {string}        category  - "kanji" など
 * @param {number|string} grade     - 漢検級番号 or "all"
 * @param {boolean}       isCorrect - true=正解 / false=ミス
 */
function logQuestionResult(category, grade, isCorrect) {
  const data = loadRecent();
  const key  = category + ':' + grade;
  if (!data[key]) data[key] = [];
  data[key].push(isCorrect ? 1 : 0);
  // 50件を超えたら古いものから削除（先頭を切り捨て）
  if (data[key].length > 50) {
    data[key].splice(0, data[key].length - 50);
  }
  saveRecent(data);
}

/**
 * 直近の正答率を計算して返す
 * @param {string}        category
 * @param {number|string} grade
 * @returns {{ correct:number, total:number, accuracy:number }|null}
 *          - データがなければ null
 */
function getRecentAccuracy(category, grade) {
  const data = loadRecent();
  const key  = category + ':' + grade;
  const arr  = data[key];
  if (!arr || arr.length === 0) return null;
  const correct = arr.reduce((s, v) => s + v, 0);
  const total   = arr.length;
  return {
    correct,
    total,
    accuracy: Math.round((correct / total) * 100),
  };
}

// ============================================================
// 前回プレイ結果の取得
//
// 日別ログ（LS_DAILY_LOG）から派生して、
// 「最新セッションがどんな成績だったか」を返す。
// 別ストレージは作らず、既存データを利用する（重複排除）。
// ============================================================

/**
 * 指定した級の直近セッション情報を返す
 * @param {string}        category - "kanji" など
 * @param {number|string} grade    - 数値（10〜1）or "all"
 * @returns {{ totalQ:number, correct:number, miss:number, date:string }|null}
 */
function getLastSession(category, grade) {
  const log      = loadDailyLog();
  const dates    = Object.keys(log).sort().reverse();  // 新しい順
  const gradeStr = String(grade); // 文字列で比較（型ゆれ吸収）

  for (const date of dates) {
    const day = log[date];
    if (!day || !day.sessions) continue;
    // 同じ日内では配列末尾が最新セッション
    for (let i = day.sessions.length - 1; i >= 0; i--) {
      const s = day.sessions[i];
      if (s.category === category && String(s.grade) === gradeStr) {
        return {
          totalQ:  s.totalQ  || 0,
          correct: s.correct || 0,
          miss:    s.miss    || 0,
          date:    date,
        };
      }
    }
  }
  return null;
}