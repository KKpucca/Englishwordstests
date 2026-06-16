/**
 * quiz.js
 * ============================================================
 * TOEIC 英単語クイズのロジック（シンプル版）
 *
 * 2つの出題形式に対応：
 *   'choice' … 4択（単語＋例文を見せて、意味を日本語4択で選ぶ）
 *   'spell'  … スペル入力（日本語の意味を見せて、英単語をタイプする）
 *
 * 画面遷移：
 *   ホーム（Day選択＋形式選択）→ クイズ → 結果 → ホーム
 *
 * データは wordData.js の WORDS 配列を使う。
 * ============================================================
 */

// ── 状態 ──
let quizMode   = 'choice';  // 'choice' | 'spell'
let currentDay = null;      // 選択中のDay番号
let deck       = [];        // 出題待ちの問題リスト（シャッフル済み）
let current    = null;      // 今出題中の問題
let qIndex     = 0;         // 何問目か（0始まり）
let totalQ     = 0;         // 全問題数
let correctCount = 0;       // 正解数
let wrongWords   = [];      // 間違えた単語（結果表示用）
let answered     = false;   // この問題に回答済みか（二重回答防止）
let isReview     = false;   // 復習クイズ中か（正解で単語を卒業させる）

// ============================================================
// ユーティリティ
// ============================================================

/** 配列をシャッフルして新しい配列を返す（Fisher–Yates） */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ============================================================
// 復習データ（間違えた単語）の保存・読み出し
//   localStorage に「間違えた単語」を貯める。
//   形式: { "単語": { word, meaning, example, exampleJa, day, missCount } }
//   同じ単語を間違えるたび missCount を +1。
//   復習で正解したら削除（＝卒業）。
// ============================================================
const LS_WRONG = 'toeic_wrong_v1';

/** 復習データを全件読む */
function loadWrong() {
  try {
    const raw = localStorage.getItem(LS_WRONG);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    console.warn('[wrong] 読み込み失敗', e);
    return {};
  }
}

/** 復習データを保存する */
function saveWrong(data) {
  try {
    localStorage.setItem(LS_WRONG, JSON.stringify(data));
  } catch (e) {
    console.warn('[wrong] 保存失敗', e);
  }
}

/** 間違えた単語を1件追加（同じ単語なら missCount +1） */
function saveWrongWord(q) {
  const data = loadWrong();
  const key  = q.word;
  if (data[key]) {
    data[key].missCount++;
  } else {
    data[key] = {
      word: q.word, meaning: q.meaning,
      example: q.example, exampleJa: q.exampleJa,
      choices: q.choices, day: q.day,
      missCount: 1,
    };
  }
  saveWrong(data);
}

/** 復習単語を1件削除（復習で正解＝卒業） */
function removeWrongWord(word) {
  const data = loadWrong();
  if (data[word]) {
    delete data[word];
    saveWrong(data);
  }
}

/** 復習単語をミス回数の多い順に配列で返す */
function wrongAsArray() {
  return Object.values(loadWrong()).sort((a, b) => b.missCount - a.missCount);
}


/** HTMLエスケープ（例文・選択肢の安全表示用） */
function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** スペル比較用の正規化（小文字化＋前後空白除去＋連続空白を1つに） */
function normalize(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** データに存在するDay番号を昇順で返す */
function availableDays() {
  const set = new Set(WORDS.map(w => w.day));
  return [...set].sort((a, b) => a - b);
}

/** 指定Dayの単語だけ取り出す */
function wordsOfDay(day) {
  return WORDS.filter(w => w.day === day);
}

// ============================================================
// 画面切り替え
// ============================================================
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(el => {
    el.classList.toggle('active', el.id === 'screen-' + name);
  });
}

// ============================================================
// ホーム画面の組み立て
// ============================================================
function buildHome() {
  // 出題形式ボタンの状態を反映
  document.querySelectorAll('#mode-select .mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === quizMode);
  });

  // 復習（間違えた単語）の件数をホームに表示
  const wrongCount = wrongAsArray().length;
  const sub = document.getElementById('review-count-sub');
  if (sub) sub.textContent = wrongCount + '語';
  const reviewBtn = document.getElementById('review-open-btn');
  if (reviewBtn) reviewBtn.classList.toggle('has-words', wrongCount > 0);

  // Dayボタンを生成
  const grid = document.getElementById('day-grid');
  grid.innerHTML = '';
  const days = availableDays();

  if (days.length === 0) {
    grid.innerHTML = '<div class="empty">単語データがありません</div>';
    return;
  }

  days.forEach(day => {
    const count = wordsOfDay(day).length;
    const btn = document.createElement('button');
    btn.className = 'day-btn';
    btn.innerHTML =
      '<span class="day-num">Day' + day + '</span>' +
      '<span class="day-count">' + count + '語</span>';
    btn.onclick = () => startQuiz(day);
    grid.appendChild(btn);
  });
}

/** 出題形式を切り替える */
function setMode(mode) {
  quizMode = (mode === 'spell') ? 'spell' : 'choice';
  buildHome();
}

// ============================================================
// クイズ開始
// ============================================================
// 1回のプレイで出題する最大問題数
const QUESTIONS_PER_QUIZ = 20;

function startQuiz(day) {
  currentDay   = day;
  isReview     = false;
  // その日の単語をシャッフルし、先頭から最大20問だけ使う
  deck         = shuffle(wordsOfDay(day)).slice(0, QUESTIONS_PER_QUIZ);
  totalQ       = deck.length;
  qIndex       = 0;
  correctCount = 0;
  wrongWords   = [];

  document.getElementById('quiz-day-label').textContent =
    'Day' + day + '（' + (quizMode === 'choice' ? '4択' : 'スペル入力') + '）';

  showScreen('quiz');
  nextQuestion();
}

// ============================================================
// 次の問題を出す
// ============================================================
function nextQuestion() {
  if (deck.length === 0) {
    finishQuiz();
    return;
  }

  current  = deck.pop();
  answered = false;

  // 進捗表示
  qIndex++;
  document.getElementById('progress-text').textContent = qIndex + ' / ' + totalQ;
  document.getElementById('progress-fill').style.width =
    Math.round(((qIndex - 1) / totalQ) * 100) + '%';

  // 結果メッセージ・次へボタンをリセット
  const feedback = document.getElementById('feedback');
  feedback.textContent = '';
  feedback.className = 'feedback';
  document.getElementById('next-btn').style.display = 'none';

  // モード別に問題を描画
  if (quizMode === 'choice') {
    renderChoiceQuestion(current);
  } else {
    renderSpellQuestion(current);
  }
}

// ============================================================
// 【4択モード】単語＋例文を見せて、意味を選ぶ
// ============================================================
function renderChoiceQuestion(q) {
  // 例文は単語を空所にしたまま表示
  document.getElementById('q-card').innerHTML =
    '<div class="q-word">' + esc(q.word) + '</div>' +
    '<div class="q-example">' + esc(q.example) + '</div>' +
    '<div class="q-hint">意味を選ぼう</div>';

  // 選択肢エリアを4択に
  const area = document.getElementById('answer-area');
  area.innerHTML = '<div class="choice-grid" id="choice-grid"></div>';
  const grid = document.getElementById('choice-grid');

  const options = shuffle([q.meaning, ...(q.choices || [])]).slice(0, 4);
  options.forEach(opt => {
    const btn = document.createElement('button');
    btn.className = 'choice-btn';
    btn.textContent = opt;
    btn.onclick = () => judgeChoice(opt, btn);
    grid.appendChild(btn);
  });
}

/** 4択の判定 */
function judgeChoice(selected, btnEl) {
  if (answered) return;
  answered = true;

  const isCorrect = (selected === current.meaning);
  const buttons = document.querySelectorAll('#choice-grid .choice-btn');

  buttons.forEach(b => {
    b.disabled = true;
    if (b.textContent === current.meaning) b.classList.add('correct');
  });
  if (!isCorrect) btnEl.classList.add('wrong');

  recordResult(isCorrect);
}

// ============================================================
// 【スペル入力モード】意味＋例文を見せて、英単語をタイプ
// ============================================================
function renderSpellQuestion(q) {
  document.getElementById('q-card').innerHTML =
    '<div class="q-meaning">' + esc(q.meaning) + '</div>' +
    '<div class="q-example">' + esc(q.example) + '</div>' +
    '<div class="q-hint">英単語を入力</div>';

  const area = document.getElementById('answer-area');
  area.innerHTML =
    '<div class="spell-row">' +
      '<input class="spell-input" id="spell-input" type="text" ' +
        'placeholder="英単語をタイプ" autocomplete="off" ' +
        'autocapitalize="off" autocorrect="off" spellcheck="false">' +
      '<button class="spell-btn" id="spell-btn">回答</button>' +
    '</div>';

  const input = document.getElementById('spell-input');
  const btn   = document.getElementById('spell-btn');
  btn.onclick = judgeSpell;
  input.onkeydown = (e) => { if (e.key === 'Enter') judgeSpell(); };
  input.focus();
}

/** スペル入力の判定 */
function judgeSpell() {
  if (answered) return;
  const input = document.getElementById('spell-input');
  const val = input.value;
  if (!normalize(val)) return; // 空欄なら無視

  answered = true;
  const isCorrect = (normalize(val) === normalize(current.word));

  input.disabled = true;
  input.onkeydown = null; // 回答後の Enter 連打で次へ誤発火するのを防ぐ
  document.getElementById('spell-btn').disabled = true;
  input.classList.add(isCorrect ? 'correct' : 'wrong');

  recordResult(isCorrect);
}

// ============================================================
// 共通：判定後の処理（正誤表示 → 次へボタン）
// ============================================================
function recordResult(isCorrect) {
  const feedback = document.getElementById('feedback');

  if (isCorrect) {
    correctCount++;
    // 復習クイズで正解 → その単語を卒業（復習リストから削除）
    if (isReview) removeWrongWord(current.word);
    // スペルモードでは正解の単語も見せる（綴り確認のため）
    if (quizMode === 'spell') {
      feedback.innerHTML = '○ 正解！　<b>' + esc(current.word) + '</b>'
        + (isReview ? '　— 卒業！' : '');
    } else {
      feedback.textContent = '○ 正解！' + (isReview ? '　— 卒業！' : '');
    }
    feedback.className = 'feedback correct';
  } else {
    wrongWords.push(current);
    // 不正解 → 正解（単語＋意味）を表示
    feedback.innerHTML =
      '✗ 正解：<b>' + esc(current.word) + '</b>（' + esc(current.meaning) + '）';
    feedback.className = 'feedback wrong';
    // 間違えた単語を復習用にlocalStorageへ保存
    saveWrongWord(current);
  }

  // 進捗バーを進める
  document.getElementById('progress-fill').style.width =
    Math.round((qIndex / totalQ) * 100) + '%';

  // 次へボタン（最後なら「結果を見る」）
  const nextBtn = document.getElementById('next-btn');
  nextBtn.textContent = (deck.length === 0) ? '結果を見る ▶' : '次の問題へ ▶';
  nextBtn.style.display = 'block';
  // すぐ focus すると回答時の Enter がそのまま「次へ」を押してしまい
  // フィードバックが一瞬で消えるため、少し遅らせてからフォーカスする
  setTimeout(() => nextBtn.focus(), 250);
}

// ============================================================
// 結果画面
// ============================================================
function finishQuiz() {
  showScreen('result');

  const pct = totalQ === 0 ? 0 : Math.round((correctCount / totalQ) * 100);
  document.getElementById('result-score').textContent = correctCount + ' / ' + totalQ;
  document.getElementById('result-pct').textContent = pct + '%';

  // 点数に応じたひとこと
  let msg;
  if (pct === 100)      msg = '🎉 全問正解！完璧です';
  else if (pct >= 80)   msg = '👍 よくできました';
  else if (pct >= 50)   msg = '📚 もう一息！';
  else                  msg = '🔥 復習して再挑戦しよう';
  document.getElementById('result-msg').textContent = msg;

  // 間違えた単語の一覧
  const wrongBox = document.getElementById('wrong-list');
  if (wrongWords.length === 0) {
    wrongBox.innerHTML = '<div class="wrong-empty">間違いなし！</div>';
  } else {
    wrongBox.innerHTML =
      '<div class="wrong-title">▼ 間違えた単語（' + wrongWords.length + '）</div>' +
      wrongWords.map(w =>
        '<div class="wrong-item">' +
          '<span class="wi-word">' + esc(w.word) + '</span>' +
          '<span class="wi-meaning">' + esc(w.meaning) + '</span>' +
        '</div>'
      ).join('');
  }

  // 復習に貯まった単語があるときだけ「復習する」ボタンを出す
  const reviewBtn = document.getElementById('result-review-btn');
  if (reviewBtn) {
    reviewBtn.style.display = (wrongAsArray().length > 0) ? 'block' : 'none';
  }
}

/** 同じDay（または復習）をもう一度 */
function retryQuiz() {
  if (isReview) {
    startReviewQuiz();
  } else {
    startQuiz(currentDay);
  }
}

/** ホームに戻る */
function goHome() {
  isReview = false;
  showScreen('home');
  buildHome();
}

// ============================================================
// 復習（間違えた単語）
// ============================================================

/** 復習画面を開く（一覧表示） */
function openReview() {
  isReview = false; // まだクイズは始めない
  renderReviewList();
  showScreen('review');
}

/** 復習一覧を描画 */
function renderReviewList() {
  const list  = wrongAsArray();
  const box   = document.getElementById('review-list');
  const total = document.getElementById('review-total');
  const startBtn = document.getElementById('review-start-btn');

  total.textContent = list.length + '語';

  if (list.length === 0) {
    box.innerHTML = '<div class="wrong-empty">間違えた単語はありません 🎉<br>クイズで間違えるとここに貯まります</div>';
    startBtn.style.display = 'none';
    return;
  }

  startBtn.style.display = 'block';
  box.innerHTML = list.map(w =>
    '<div class="review-item">' +
      '<div class="ri-main">' +
        '<span class="ri-word">' + esc(w.word) + '</span>' +
        '<span class="ri-meaning">' + esc(w.meaning) + '</span>' +
      '</div>' +
      '<div class="ri-side">' +
        '<span class="ri-miss">' + w.missCount + '回ミス</span>' +
        '<button class="ri-del" onclick="deleteOneWrong(\'' +
          encodeURIComponent(w.word) + '\')">✕</button>' +
      '</div>' +
    '</div>'
  ).join('');
}

/** 復習一覧から1件削除 */
function deleteOneWrong(encodedWord) {
  removeWrongWord(decodeURIComponent(encodedWord));
  renderReviewList();
  buildHome(); // ホームの件数表示も更新
}

/** 復習リストを全消去 */
function clearAllWrong() {
  if (!window.confirm('間違えた単語をすべて消去しますか？')) return;
  saveWrong({});
  renderReviewList();
  buildHome();
}

/** 復習クイズを始める（間違えた単語だけを出題） */
function startReviewQuiz() {
  const list = wrongAsArray();
  if (list.length === 0) return;

  isReview     = true;
  currentDay   = null;
  // 復習も最大20問。ミスの多い順だが出題はシャッフル
  deck         = shuffle(list).slice(0, QUESTIONS_PER_QUIZ);
  totalQ       = deck.length;
  qIndex       = 0;
  correctCount = 0;
  wrongWords   = [];

  document.getElementById('quiz-day-label').textContent =
    '⚠ 復習（' + (quizMode === 'choice' ? '4択' : 'スペル入力') + '）';

  showScreen('quiz');
  nextQuestion();
}

// ============================================================
// 起動
// ============================================================
window.addEventListener('DOMContentLoaded', () => {
  buildHome();
  showScreen('home');
});
