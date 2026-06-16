/**
 * script.js
 * ============================================================
 * 漢検バトル ゲームロジック（自動進行版）
 *
 * 依存ファイル（index.html で先に読み込まれていること）:
 *   1. kanjiData.js  → QUIZ_DB, KANKEN_GRADES, gradeColor(), getPromptText()
 *   2. storage.js    → loadHistory(), addHistory(), addWeakKanji(),
 *                       weakAsSortedArray(), clearWeak()
 * ============================================================
 */

// ============================================================
// ゲーム設定（定数）
// ============================================================
const MAX_HP         = 100;   // 最大HP
const TIMER_SEC      = 5;      // 1問の制限時間（秒）
const RESULT_DELAY   = 1500;   // 結果表示から次の問題までの待ち時間（ms）

// ============================================================
// ゲーム状態変数
// ============================================================
let playerHp     = MAX_HP;
let botHp        = MAX_HP;

let currentGrade = null;   // 選択中の級（数値 or 'all'）
let gradePool    = [];     // プレイヤー・Bot 共通の出題プール
let deck         = [];     // 出題用デッキ（gradePool をシャッフル）

let currentQuestion = null;   // 今出題中の問題オブジェクト

// 出題形式： 'input' = 日本語→英単語を入力 / 'choice' = 例文付き4択（意味を選ぶ）
let quizMode = 'input';

// ターン状態フラグ
let roundActive = false;   // 今ラウンドが進行中か
let botAnswered = false;   // Bot が行動したか（成功・失敗問わず）
let botWon      = false;   // Bot が正解してラウンドを終わらせたか
let inputLocked = false;   // プレイヤー入力がロックされているか
let isPaused    = false;   // 一時停止中か

// タイマー・Bot 管理ID
let timerHandle       = null;  // カウントダウン用 setInterval
let botHandle         = null;  // Bot 回答用 setTimeout
let botProgressHandle = null;  // Bot プログレスバー用 setInterval
let autoNextHandle    = null;  // 自動で次の問題へ進む setTimeout

// 時間管理
let timeLeft       = TIMER_SEC;  // 残り時間（秒）
let botTotalDelay  = 0;          // Bot が回答するまでの総時間（ms）
let botRemainingMs = 0;          // 一時停止時に保存する Bot 残り時間（ms）
let botStartMs     = 0;          // Bot 開始時刻（一時停止を考慮して調整）

// 統計（今回のゲーム）
let statCorrect   = 0;
let statMiss      = 0;
let statSpeedList = [];   // 正解時の経過秒リスト

// 今回ミスした問題（結果画面表示用）
let sessionMissed    = [];
let sessionMissedSet = new Set();

// ── 特訓モード状態変数 ──
let isTrainingMode    = false;  // 特訓モード中か
let trainingDeck      = [];     // 特訓用の問題リスト
let trainingTotal     = 0;      // 今回の特訓問題の総数
let trainingCorrect   = 0;      // 卒業（正解）した問題数
let trainingWrong     = 0;      // 不正解だった問題数
let trainingAutoNext  = null;   // 自動進行 setTimeout のID

// ============================================================
// 日付ヘルパー（最終プレイ日の表示に使用）
// ============================================================

/** "YYYY-MM-DD" から今日までの日数を計算 */
function daysSince(dateStr) {
  const then = new Date(dateStr + 'T00:00:00');
  const now  = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.max(0, Math.floor((now - then) / (1000 * 60 * 60 * 24)));
}

/** 日数を「今日」「昨日」「3日前」などに変換 */
function daysAgoText(days) {
  if (days === 0) return '今日';
  if (days === 1) return '昨日';
  return days + '日前';
}

/** 日数に応じたCSSクラス名を返す（色分け用） */
function recencyClass(days) {
  if (days <= 2)  return 'recency-fresh';    // 緑
  if (days <= 6)  return 'recency-ok';       // 黄色
  if (days <= 13) return 'recency-stale';    // 赤
  return 'recency-urgent';                    // 濃い赤
}

/** 日数に応じた復習バッジHTMLを返す */
function recencyBadge(days) {
  if (days >= 14) return '<span class="recency-badge danger">要復習</span>';
  if (days >= 7)  return '<span class="recency-badge warn">復習推奨</span>';
  return '';
}

/** 最終プレイ日の表示HTMLを生成する */
function lastPlayedHtml(category, grade) {
  const dateStr = getLastPlayed(category, grade);
  if (!dateStr) {
    return '<span class="grade-last-played recency-none">未プレイ</span>';
  }
  const days  = daysSince(dateStr);
  const text  = daysAgoText(days);
  const cls   = recencyClass(days);
  const badge = recencyBadge(days);
  return `<span class="grade-last-played ${cls}">最終: ${text}${badge}</span>`;
}

// ============================================================
// 対戦相手レベルの切り替え（ボタンの見た目のみ。Bot挙動は共通）
// ※ 元アプリで未実装だったボタン用の最小実装
// ============================================================
function setBotLevel(level) {
  document.querySelectorAll('#diff-btns .diff-btn').forEach(btn => {
    btn.classList.toggle('diff-btn-active', btn.dataset.level === level);
  });
}

// ============================================================
// 出題形式（入力 / 4択）の切り替え
// ============================================================
function setQuizMode(mode) {
  quizMode = (mode === 'choice') ? 'choice' : 'input';

  // ボタンのアクティブ表示を更新
  document.querySelectorAll('#mode-btns .mode-btn').forEach(btn => {
    btn.classList.toggle('mode-btn-active', btn.dataset.mode === quizMode);
  });
}

// ============================================================
// 回答エリアの準備
//   入力モード：テキスト入力欄を表示／4択ボタンを隠す
//   4択モード ：4択ボタンを生成／入力欄を隠す
// ※ 漢字など英単語以外は常に入力モード扱い
// ============================================================
function setupAnswerArea(q) {
  const inputRow   = document.getElementById('input-row');
  const choiceGrid = document.getElementById('choice-grid');
  const input      = document.getElementById('quiz-input');

  const useChoice = isEnglishQuestion(q) && effectiveMode() === 'choice';

  if (useChoice) {
    // ── 4択モード ──
    inputRow.style.display   = 'none';
    choiceGrid.style.display = 'grid';
    buildChoiceButtons(q);
  } else {
    // ── 入力モード ──
    inputRow.style.display   = 'flex';
    choiceGrid.style.display = 'none';
    choiceGrid.innerHTML     = '';
    // プレースホルダを言語に合わせて変更
    input.placeholder = isEnglishQuestion(q) ? '英単語を入力' : 'ひらがなで入力';
  }
}

// 4択ボタンを生成する（正解の意味＋誤答3つをシャッフル）
function buildChoiceButtons(q) {
  const grid = document.getElementById('choice-grid');
  grid.innerHTML = '';

  // 4択モードの「正解」は日本語訳（＝q.question）、誤答は q.choices
  const correct = q.question;
  const options = shuffle([correct, ...(q.choices || [])]).slice(0, 4);

  options.forEach(opt => {
    const btn = document.createElement('button');
    btn.className   = 'choice-btn';
    btn.textContent = opt;
    btn.onclick     = () => submitChoice(opt, correct, btn);
    grid.appendChild(btn);
  });
}

// 4択の選択を処理する
function submitChoice(selected, correct, btnEl) {
  if (isPaused || inputLocked) return;
  if (botWon) return; // Botが先に正解済みなら無効

  const isCorrect = (selected === correct);

  if (isCorrect) {
    // 入力モードの submitAnswer 正解処理と同じ流れに合流させる
    clearInterval(timerHandle);
    clearTimeout(botHandle);
    clearInterval(botProgressHandle);

    const elapsed = TIMER_SEC - timeLeft;
    const dmg     = timeLeft >= 4.0 ? 10 : timeLeft >= 2.0 ? 7 : 5;
    const label   = timeLeft >= 4.0 ? '神速！' : timeLeft >= 2.0 ? '早い！' : '正解！';

    statCorrect++;
    statSpeedList.push(elapsed);

    if (btnEl) btnEl.classList.add('choice-correct');
    showJudgeEffect('○', 'correct');
    setBotStatus('あなたが先に答えた！');
    lockPlayerInput();
    finishRound('win', dmg, label);
  } else {
    // 誤答：そのボタンを無効化して再挑戦可能（時間内なら）
    if (btnEl) {
      btnEl.classList.add('choice-wrong');
      btnEl.disabled = true;
    }
    const rm = document.getElementById('result-msg');
    rm.textContent = '✗ 違います…';
    rm.className   = 'result-msg lose';
  }
}

// ============================================================
// 起動時：ホーム画面の級ボタンを生成
// ============================================================
function buildSelectScreen() {
  const grid = document.getElementById('grade-grid');
  grid.innerHTML = '';

  KANKEN_GRADES.forEach(g => {
    const btn     = document.createElement('button');
    btn.className = 'grade-btn';
    btn.disabled  = !g.availableNow;
    const color   = gradeColor(g.grade);
    btn.style.borderColor = g.availableNow ? color : '';
    btn.style.color       = g.availableNow ? color : '';

    // 最終プレイ日を表示（利用可能な級のみ）
    const lpHtml = g.availableNow ? lastPlayedHtml('kanji', g.grade) : '';

    btn.innerHTML =
      `<span>${g.label}</span>` +
      `<span class="grade-sub">${g.sub}</span>` +
      lpHtml +
      (!g.availableNow ? '<span class="coming-soon">準備中</span>' : '');

    if (g.availableNow) btn.onclick = () => startGame(g.grade);
    grid.appendChild(btn);
  });

  // 全級混合ボタン
  const availGrades = KANKEN_GRADES.filter(g => g.availableNow);
  const maxG = Math.max(...availGrades.map(g => g.grade));
  const minG = Math.min(...availGrades.map(g => g.grade));
  const allLpHtml = lastPlayedHtml('kanji', 'all');
  const allBtn     = document.createElement('button');
  allBtn.className = 'grade-btn all-btn';
  allBtn.innerHTML = `<span>全級混合</span><span class="grade-sub">${maxG}〜${minG}級すべて</span>${allLpHtml}`;
  allBtn.onclick   = () => startGame('all');
  grid.appendChild(allBtn);

  // 復習おすすめ通知を更新
  renderReviewNotification();
}

// ページ読み込み時に実行
buildSelectScreen();

// ============================================================
// 復習おすすめ通知
// ホーム画面に 3〜9日未プレイの級を表示する
// ・0〜2日  → 十分新鮮なので非表示
// ・3〜9日  → ホーム画面に通知
// ・10日以上 → ホームでは非表示（統計画面でのみ確認）
// ============================================================
function renderReviewNotification() {
  const container = document.getElementById('review-notify');
  if (!container) return;

  const checkGrades = [
    ...KANKEN_GRADES.filter(g => g.availableNow).map(g => ({ grade: g.grade, label: g.label })),
    { grade: 'all', label: '全級混合' },
  ];

  const items = [];
  checkGrades.forEach(({ grade, label }) => {
    const dateStr = getLastPlayed('kanji', grade);
    if (!dateStr) return;
    const days = daysSince(dateStr);
    if (days >= 3 && days <= 9) {
      items.push({ label, days });
    }
  });

  if (items.length === 0) {
    container.innerHTML = '';
    return;
  }

  items.sort((a, b) => b.days - a.days);

  const itemsHtml = items.map(item => {
    const daysCls = item.days <= 5 ? 'review-days-mild' : 'review-days-warn';
    return `<div class="review-notify-item">
      <span class="review-notify-grade">${item.label}</span>
      <span class="review-notify-days ${daysCls}">${item.days}日未学習</span>
    </div>`;
  }).join('');

  container.innerHTML =
    `<div class="review-notify-header">📚 復習おすすめ</div>
     <div class="review-notify-list">${itemsHtml}</div>`;
}

// ============================================================
// 回答の正規化・判定ヘルパー
// 英単語は大文字小文字・前後空白を無視して判定する。
// （日本語＝漢字読みのときは従来どおり完全一致）
// ============================================================
function isEnglishQuestion(q) {
  return q && q.category === 'english';
}

/** 比較用に答えを正規化する（英単語：小文字化＋空白圧縮） */
function normalizeAnswer(str, q) {
  const s = (str || '').trim();
  if (isEnglishQuestion(q)) {
    return s.toLowerCase().replace(/\s+/g, ' ');
  }
  return s;
}

// 現在の実効的な出題形式を返す（特訓中は常に入力モード）
function effectiveMode() {
  return isTrainingMode ? 'input' : quizMode;
}

/** 入力が正解かどうか判定する */
function isAnswerCorrect(input, q) {
  return normalizeAnswer(input, q) === normalizeAnswer(q.answer, q);
}

/**
 * 結果メッセージ用の「正解」テキストを返す。
 * 英単語：4択（意味を問う）なら「英単語（意味）」、入力なら英単語。
 * 漢字など：従来どおり answer（読み）。
 */
function correctAnswerText(q) {
  if (isEnglishQuestion(q)) {
    return effectiveMode() === 'choice'
      ? q.answer + '（' + q.question + '）'
      : q.answer;
  }
  return q.answer;
}

// ============================================================
// 自動正解判定（oninput イベントで呼ばれる）
// 入力値が正解と完全一致した瞬間に自動で submitAnswer() を呼ぶ。
// Enter キーや「回答」ボタンを押さなくても判定される。
//
// ※ 英単語モードでは綴り途中での誤判定を避けるため自動送信しない
//   （Enter キー or「回答」ボタンで確定する）。
// ============================================================
function checkAutoSubmit() {
  // ロック中・一時停止中・問題未設定はスキップ
  if (inputLocked || isPaused || !currentQuestion) return;

  // 英単語は自動送信オフ（途中一致での誤爆防止）
  if (isEnglishQuestion(currentQuestion)) return;

  const input = document.getElementById('quiz-input');
  if (!input || input.disabled) return;

  const val = input.value.trim();
  if (!val) return;

  // 正解と一致した瞬間に判定実行
  if (isAnswerCorrect(val, currentQuestion)) {
    submitAnswer();
  }
}

// ============================================================
// ゲーム開始
// grade: 数値(10〜1) または 'all'
// ============================================================
function startGame(grade) {
  // 念のためタブ画面が裏に残っていれば閉じる（旧z-indexバグの再発防止）
  document.getElementById('tab-screen').classList.remove('show');

  currentGrade = grade;

  // 出題プール（プレイヤー・Bot 共通）を作る
  if (grade === 'all') {
    const avail = KANKEN_GRADES.filter(g => g.availableNow).map(g => g.grade);
    gradePool   = QUIZ_DB.filter(q => avail.includes(q.kanken));
  } else {
    gradePool   = QUIZ_DB.filter(q => q.kanken === grade);
  }

  deck = shuffle([...gradePool]);

  // 状態リセット
  playerHp         = MAX_HP;
  botHp            = MAX_HP;
  statCorrect      = 0;
  statMiss         = 0;
  statSpeedList    = [];
  sessionMissed    = [];
  sessionMissedSet = new Set();
  isPaused         = false;

  updateHpBar('player', playerHp);
  updateHpBar('bot',    botHp);
  clearMissBar();

  // 級表示を更新
  const gradeLabel = gradeLabelText(grade);
  document.getElementById('ctrl-grade').textContent = gradeLabel;

  // 画面切り替え
  document.getElementById('select-screen').classList.add('hidden');
  document.getElementById('game-ctrl').classList.add('visible'); // コントロールバー表示
  resetPauseBtn();

  // 最初の問題を開始
  startTurn();
}

// ============================================================
// 1問を開始する（自動出題）
// ※ カード選択を廃止し、自動でプールから1問選ぶ
// ============================================================
function startTurn() {
  // 状態リセット
  roundActive = true;
  botAnswered = false;
  botWon      = false;
  inputLocked = false;

  // 念のため前の自動進行タイマーを止める
  clearTimeout(autoNextHandle);

  // UI リセット
  document.getElementById('result-msg').textContent  = '';
  document.getElementById('result-msg').className     = 'result-msg';
  document.getElementById('next-btn').style.display   = 'none';  // ボタンは使わない
  document.getElementById('quiz-input').value         = '';
  document.getElementById('quiz-input').disabled      = false;
  document.getElementById('answer-btn').disabled      = false;
  document.getElementById('bot-status').textContent   = '待機中…';
  const pf = document.getElementById('bot-progress-fill');
  pf.style.width      = '0%';
  pf.style.background  = 'var(--muted)';
  pf.classList.remove('pulse');
  document.getElementById('bot-progress-pct').textContent = '';

  // 出題する問題を選ぶ
  if (deck.length === 0) refillDeck();
  currentQuestion = deck.pop();

  // 問題カードと出題プロンプトを表示
  renderQuestionCard(currentQuestion);
  document.getElementById('question-label').textContent =
    getPromptText(currentQuestion.category, quizMode);

  // 出題形式に応じて入力欄 or 4択ボタンを準備
  setupAnswerArea(currentQuestion);

  // バトル開始
  startBattle();
}

// ============================================================
// 問題カードの中身を更新する
// ============================================================
function renderQuestionCard(q) {
  const color = gradeColor(q.kanken);
  const card  = document.getElementById('question-card');

  card.style.borderColor = color;
  card.style.boxShadow   = `0 0 28px ${color}55`;

  // ── 英単語モード ──
  if (isEnglishQuestion(q)) {
    card.classList.add('eng-mode');
    renderEnglishCard(q, color, card);
  } else {
    card.classList.remove('eng-mode');
    const row = card.closest('.question-row');
    if (row) row.classList.remove('eng-row');
    // ── 従来の漢字モード ──
    const len = q.question.length;
    const cardWidth  = len <= 1 ? '96px'
                     : len <= 2 ? '128px'
                     : len <= 3 ? '165px' : '190px';
    const fontSize   = len <= 1 ? '3.4rem'
                     : len <= 2 ? '2.4rem'
                     : len <= 3 ? '1.8rem'
                     : len <= 4 ? '1.4rem' : '1.1rem';
    card.style.width = cardWidth;
    card.innerHTML =
      `<span class="grade-badge" style="color:${color}">${q.level}</span>` +
      `<span class="question-kanji" style="color:${color}; font-size:${fontSize}">${q.question}</span>`;
  }

  // 登場アニメーションを再生（終了後にクラスを外して transform を消す→ぼやけ防止）
  card.classList.remove('pop-in');
  void card.offsetWidth; // リフロー
  card.classList.add('pop-in');
}

// ============================================================
// 英単語カードの描画
//   ・'input'  モード：日本語訳を大きく表示（例文は伏せ字なしで参考表示）
//   ・'choice' モード：例文を主役にして 4択ボタンを描画
// ============================================================
function renderEnglishCard(q, color, card) {
  card.style.width = 'min(92vw, 560px)';

  // カードとタイマーを縦並びにする（横長カード用）
  const row = card.closest('.question-row');
  if (row) row.classList.add('eng-row');

  if (effectiveMode() === 'choice') {
    // 4択：例文（空所付き）＋日本語訳は伏せる → 意味を4択で当てる
    const exampleHtml = q.example
      ? `<div class="eng-example">${escapeHtml(q.example)}</div>`
      : '';
    card.innerHTML =
      `<span class="grade-badge" style="color:${color}">${q.level}</span>` +
      `<div class="eng-word" style="color:${color}">${escapeHtml(q.answer)}</div>` +
      exampleHtml +
      `<div class="eng-hint">↓ 意味を選ぼう</div>`;
  } else {
    // 入力：日本語訳を見せて英単語を入力させる（例文はヒントとして空所付き表示）
    const exampleHtml = q.example
      ? `<div class="eng-example">${escapeHtml(q.example)}</div>`
      : '';
    card.innerHTML =
      `<span class="grade-badge" style="color:${color}">${q.level}</span>` +
      `<div class="eng-meaning" style="color:${color}">${escapeHtml(q.question)}</div>` +
      exampleHtml;
  }
}

/** 簡易HTMLエスケープ（例文・選択肢の安全表示用） */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================
// バトル開始（タイマー・入力欄・Bot処理）
// ============================================================
function startBattle() {
  document.getElementById('quiz-wrap').style.display = 'flex';
  document.getElementById('quiz-input').focus();

  // タイマー開始
  timeLeft    = TIMER_SEC;
  renderTimer(timeLeft);
  timerHandle = setInterval(tickTimer, 100);

  // Bot 回答をスケジュール
  scheduleBotAnswer();
}

// ============================================================
// タイマー処理（100ms ごと）
// ============================================================
function tickTimer() {
  if (isPaused) return; // 一時停止中は進めない（安全策）

  timeLeft -= 0.1;
  timeLeft  = Math.max(0, timeLeft);
  renderTimer(timeLeft);

  if (timeLeft <= 0) {
    clearInterval(timerHandle);
    if (!botWon) {
      // Bot も正解していない → 両者ミス
      finishRound('draw', 0);
    }
  }
}

function renderTimer(t) {
  const num  = document.getElementById('timer-num');
  const fill = document.getElementById('timer-fill');

  num.textContent  = t.toFixed(1);
  fill.style.width = (t / TIMER_SEC * 100) + '%';

  if (t <= 1) {
    num.classList.add('danger');
    fill.style.background = 'var(--red)';
  } else if (t <= 2.5) {
    num.classList.remove('danger');
    fill.style.background = 'var(--hp-warn)';
  } else {
    num.classList.remove('danger');
    fill.style.background = 'var(--gold)';
  }
}

// ============================================================
// Bot の回答スケジュール（0.6〜4.5秒後 / 正解70% ミス30%）
// ============================================================
function scheduleBotAnswer() {
  botTotalDelay  = 600 + Math.random() * 3900; // ms
  botRemainingMs = botTotalDelay;
  botStartMs     = Date.now();

  botHandle         = setTimeout(executeBotAnswer, botTotalDelay);
  botProgressHandle = setInterval(updateBotProgress, 50);
}

// Bot のプログレスバー＆思考テキストを更新（進行に応じて緊張感UP）
function updateBotProgress() {
  if (isPaused) return;

  const elapsed = Date.now() - botStartMs;
  const pct     = Math.min(99, (elapsed / botTotalDelay) * 100);

  const fill = document.getElementById('bot-progress-fill');
  const pctL = document.getElementById('bot-progress-pct');
  fill.style.width    = pct + '%';
  pctL.textContent    = Math.floor(pct) + '%';

  // 進行度に応じて色・テキストを変える
  if (pct < 30) {
    fill.style.background = 'var(--muted)';
    fill.classList.remove('pulse');
    setBotStatus('読解中…');
  } else if (pct < 55) {
    fill.style.background = 'var(--gold)';
    setBotStatus('考え中…');
  } else if (pct < 75) {
    fill.style.background = 'var(--hp-warn)';
    setBotStatus('入力中…');
  } else if (pct < 90) {
    fill.style.background = '#ff7733';
    setBotStatus('⚡ 回答直前…');
  } else {
    fill.style.background = 'var(--red)';
    fill.classList.add('pulse');
    setBotStatus('💥 もうすぐ回答！');
  }
}

// Bot のステータステキストを更新（同じ文字列なら書き換えない）
let _lastBotStatus = '';
function setBotStatus(text) {
  if (text !== _lastBotStatus) {
    _lastBotStatus = text;
    document.getElementById('bot-status').textContent = text;
  }
}

// Bot が実際に回答するときの処理
function executeBotAnswer() {
  if (isPaused || timeLeft <= 0) return;

  clearInterval(botProgressHandle);
  botAnswered = true;

  const fill = document.getElementById('bot-progress-fill');
  fill.style.width = '100%';
  fill.classList.remove('pulse');
  document.getElementById('bot-progress-pct').textContent = '100%';

  if (Math.random() < 0.70) {
    // ── Bot 正解 ──
    botWon = true;
    clearInterval(timerHandle);

    const dmg = timeLeft >= 4.0 ? 10 : timeLeft >= 2.0 ? 7 : 5;
    fill.style.background = 'var(--red)';
    setBotStatus('⚡ Bot正解！');
    lockPlayerInput();
    finishRound('lose', dmg);

  } else {
    // ── Bot ミス ── プレイヤーはまだ回答できる
    fill.style.background = 'var(--muted)';
    fill.style.width = '0%';
    document.getElementById('bot-progress-pct').textContent = 'ミス';
    setBotStatus('✗ Botミス！ チャンス！');
  }
}

// ============================================================
// プレイヤー回答
// ============================================================
function submitAnswer() {
  if (isPaused) return;

  const input = document.getElementById('quiz-input');
  const ans   = input.value.trim();
  if (!ans || input.disabled) return;

  // ── 特訓モードなら専用ハンドラへ ──
  if (isTrainingMode) {
    handleTrainingAnswer(ans);
    return;
  }

  // Bot が正解済みなら受け付けない（Botミス時は通過する）
  if (botWon) return;

  if (isAnswerCorrect(ans, currentQuestion)) {
    // ── 正解 ──
    clearInterval(timerHandle);
    clearTimeout(botHandle);
    clearInterval(botProgressHandle);

    const elapsed = TIMER_SEC - timeLeft;
    const dmg     = timeLeft >= 4.0 ? 10  : timeLeft >= 2.0 ? 7  : 5;
    const label   = timeLeft >= 4.0 ? '神速！' : timeLeft >= 2.0 ? '早い！' : '正解！';

    statCorrect++;
    statSpeedList.push(elapsed);

    showJudgeEffect('○', 'correct');
    setBotStatus('あなたが先に読んだ！');
    lockPlayerInput();
    finishRound('win', dmg, label);

  } else {
    // ── 入力ミス（再挑戦可能） ──
    const rm = document.getElementById('result-msg');
    rm.textContent = '✗ 違います…';
    rm.className   = 'result-msg lose';
    input.value    = '';
  }
}

// ============================================================
// ラウンド終了処理
// outcome: 'win' | 'lose' | 'draw'
// ============================================================
function finishRound(outcome, dmg, label) {
  roundActive = false;
  lockPlayerInput();
  clearInterval(botProgressHandle);

  // ── 直近50問のローリング記録 ──
  // outcome === 'win' のとき、プレイヤーが先に正解した = プレイヤー正解
  // それ以外（lose / draw）はプレイヤー側がミス扱い
  // ※ 特訓モードはここを通らない（handleTrainingAnswer に分岐）ので除外不要
  if (currentGrade !== null) {
    logQuestionResult('kanji', currentGrade, outcome === 'win');
  }

  const rm = document.getElementById('result-msg');

  if (outcome === 'win') {
    rm.textContent = (label || '') + ' 敵に ' + dmg + ' ダメージ！';
    rm.className   = 'result-msg win';
    applyDamage('bot', dmg);

  } else if (outcome === 'lose') {
    rm.textContent = 'Botが先！ 正解「' + correctAnswerText(currentQuestion) + '」 -' + dmg + 'HP';
    rm.className   = 'result-msg lose';
    applyDamage('player', dmg);
    showJudgeEffect('×', 'wrong');
    statMiss++;
    recordSessionMiss(currentQuestion);

  } else {
    rm.textContent = '時間切れ！ 正解は「' + correctAnswerText(currentQuestion) + '」';
    rm.className   = 'result-msg draw';
    setBotStatus('時間切れ…');
    statMiss++;
    recordSessionMiss(currentQuestion);
  }

  renderTimer(0);

  // 勝敗チェック → ゲーム終了
  if (botHp    <= 0) { setTimeout(() => showResult('win'),  900); return; }
  if (playerHp <= 0) { setTimeout(() => showResult('lose'), 900); return; }

  // ★ 自動で次の問題へ（ボタン不要・テンポ重視）★
  // 一時停止中でなければ RESULT_DELAY 後に次の問題を開始
  autoNextHandle = setTimeout(() => {
    if (!isPaused) startTurn();
  }, RESULT_DELAY);
}

// ============================================================
// HP 処理
// ============================================================
function applyDamage(target, amount) {
  if (target === 'bot') {
    botHp = Math.max(0, botHp - amount);
    updateHpBar('bot', botHp);
    spawnDmgPop('bot', amount);
  } else {
    playerHp = Math.max(0, playerHp - amount);
    updateHpBar('player', playerHp);
    spawnDmgPop('player', amount);
  }
}

function updateHpBar(who, hp) {
  const pct  = (hp / MAX_HP) * 100;
  const fill = document.getElementById(who + '-hp-fill');
  const txt  = document.getElementById(who + '-hp-txt');
  fill.style.width = pct + '%';
  fill.style.background =
    pct > 50 ? 'var(--hp-green)' :
    pct > 25 ? 'var(--hp-warn)'  : 'var(--hp-crit)';
  txt.textContent = Math.ceil(hp) + ' / ' + MAX_HP;
}

// ダメージポップを HPセクションに表示
function spawnDmgPop(who, amount) {
  const section = document.getElementById(who + '-hp-section');
  const pop     = document.createElement('div');
  pop.className   = 'dmg-pop';
  pop.textContent = '-' + amount;
  pop.style.cssText = 'top:2px; right:22px;';
  section.appendChild(pop);
  setTimeout(() => pop.remove(), 1000);
}

function lockPlayerInput() {
  inputLocked = true;
  document.getElementById('quiz-input').disabled = true;
  document.getElementById('answer-btn').disabled = true;
  // 4択ボタンもすべて無効化
  document.querySelectorAll('#choice-grid .choice-btn').forEach(b => {
    b.disabled = true;
  });
}

// ============================================================
// ○×エフェクト
// ============================================================
function showJudgeEffect(symbol, cls) {
  const el = document.getElementById('judge-effect');
  el.textContent = symbol;
  el.className   = 'judge-effect ' + cls;
  void el.offsetWidth;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 750);
}

// ============================================================
// 苦手記録
// ============================================================
function recordSessionMiss(q) {
  if (!sessionMissedSet.has(q.question)) {
    sessionMissedSet.add(q.question);
    sessionMissed.push(q);

    const bar = document.getElementById('miss-bar');
    const tag = document.createElement('span');
    tag.className   = 'miss-tag';
    tag.textContent = q.question + '（' + q.answer + '）';
    bar.appendChild(tag);
  }
  addWeakKanji(q); // storage.js（missCount++）
}

function clearMissBar() {
  document.getElementById('miss-bar')
    .querySelectorAll('.miss-tag')
    .forEach(tag => tag.remove());
}

// デッキ補充（級は変わらない）
function refillDeck() {
  deck = shuffle([...gradePool]);
}

// ============================================================
// 一時停止 / 再開
// ============================================================
function togglePause() {
  // ラウンドが進行中でないなら何もしない
  if (!roundActive && !isPaused) return;
  if (isPaused) resumeGame();
  else          pauseGame();
}

function pauseGame() {
  if (isPaused) return;
  isPaused = true;

  // タイマー・Bot を停止
  clearInterval(timerHandle);
  clearTimeout(botHandle);
  clearInterval(botProgressHandle);
  clearTimeout(autoNextHandle);

  // Bot の残り時間を保存（再開時に使う）
  if (botAnswered) {
    botRemainingMs = 0;
  } else {
    botRemainingMs = botTotalDelay - (Date.now() - botStartMs);
    if (botRemainingMs < 0) botRemainingMs = 0;
  }

  // 入力停止
  document.getElementById('quiz-input').disabled = true;
  document.getElementById('answer-btn').disabled = true;

  // ポーズボタンの見た目変更
  const pb = document.getElementById('pause-btn');
  pb.textContent = '▶ 再開';
  pb.classList.add('paused');

  // ポーズ画面を表示
  document.getElementById('pause-overlay').classList.add('show');
}

function resumeGame() {
  if (!isPaused) return;
  isPaused = false;

  document.getElementById('pause-overlay').classList.remove('show');
  resetPauseBtn();

  // ラウンドがすでに終わっていた場合（結果表示中に停止していた）
  if (!roundActive) {
    // 自動進行を再スケジュール
    autoNextHandle = setTimeout(() => { if (!isPaused) startTurn(); }, RESULT_DELAY);
    return;
  }

  // タイマー再開
  timerHandle = setInterval(tickTimer, 100);

  // 入力ロックされていなければ再有効化
  if (!inputLocked) {
    document.getElementById('quiz-input').disabled = false;
    document.getElementById('answer-btn').disabled = false;
    document.getElementById('quiz-input').focus();
  }

  // Bot を残り時間で再スケジュール（まだ回答していなければ）
  if (!botAnswered && !botWon && botRemainingMs > 0) {
    botStartMs        = Date.now() - (botTotalDelay - botRemainingMs);
    botHandle         = setTimeout(executeBotAnswer, botRemainingMs);
    botProgressHandle = setInterval(updateBotProgress, 50);
  }
}

function resetPauseBtn() {
  const pb = document.getElementById('pause-btn');
  pb.textContent = '⏸ 一時停止';
  pb.classList.remove('paused');
}

// ============================================================
// ホームへ戻る（試合終了・完全リセット）
// ============================================================
function goHome() {
  // すべてのタイマーを停止
  clearInterval(timerHandle);
  clearTimeout(botHandle);
  clearInterval(botProgressHandle);
  clearTimeout(autoNextHandle);
  clearTimeout(trainingAutoNext);

  isPaused        = false;
  roundActive     = false;
  inputLocked     = false;
  isTrainingMode  = false;

  // 特訓モードのクリーンアップ
  document.body.classList.remove('training-mode');

  // オーバーレイを閉じる
  document.getElementById('pause-overlay').classList.remove('show');
  document.getElementById('gameover').classList.remove('show');
  document.getElementById('training-result').classList.remove('show');
  resetPauseBtn();

  // コントロールバーを隠す
  document.getElementById('game-ctrl').classList.remove('visible');

  // 画面状態をリセット
  document.getElementById('quiz-wrap').style.display     = 'none';
  document.getElementById('next-btn').style.display      = 'none';
  document.getElementById('result-msg').textContent      = '';
  document.getElementById('question-label').textContent  = 'カードを選んでください';
  document.getElementById('question-card').innerHTML     = '';
  document.getElementById('timer-num').textContent       = '－';
  document.getElementById('timer-num').classList.remove('danger');
  document.getElementById('timer-fill').style.width      = '100%';
  document.getElementById('timer-fill').style.background = 'var(--gold)';
  document.getElementById('bot-status').textContent      = '待機中…';
  document.getElementById('bot-progress-fill').style.width = '0%';
  document.getElementById('bot-progress-pct').textContent  = '';
  clearMissBar();

  // ホーム画面を表示（最終プレイ日を最新に更新）
  buildSelectScreen();
  document.getElementById('select-screen').classList.remove('hidden');
}

// ============================================================
// 結果画面（ゲーム終了）
// ============================================================
function showResult(outcome) {
  // 念のため自動進行を止める
  clearTimeout(autoNextHandle);
  roundActive = false;

  // 統計を計算
  const avg = statSpeedList.length > 0
    ? (statSpeedList.reduce((a, b) => a + b, 0) / statSpeedList.length).toFixed(1)
    : null;
  const best = statSpeedList.length > 0
    ? Math.min(...statSpeedList).toFixed(1)
    : null;

  // 対戦履歴を保存
  const gradeLabel = gradeLabelText(currentGrade);
  addHistory({
    date: new Date().toLocaleString('ja-JP', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }),
    grade:      currentGrade,
    gradeLabel: gradeLabel,
    win:        outcome === 'win',
    correct:    statCorrect,
    miss:       statMiss,
    avgSpeed:   avg,
    bestSpeed:  best,
  });

  // 最終プレイ日を記録
  setLastPlayed('kanji', currentGrade);

  // 日別ログに今回のセッションを記録（カレンダー表示用 / 前回プレイ結果の派生元）
  logDailySession({
    category: 'kanji',
    grade:    currentGrade,
    totalQ:   statCorrect + statMiss,
    correct:  statCorrect,
    miss:     statMiss,
  });

  // ※ 累計成績 (updateGradeStats) の更新は廃止しました。
  //    「直近50問」「前回プレイ」だけを表示する方針に変更したためです。
  //    過去データは localStorage に残るが新規追加はしない。

  // タイトル
  const title = document.getElementById('gameover-title');
  if (outcome === 'win') {
    title.textContent = '🏆 あなたの勝ち！';
    title.className   = 'gameover-title win';
  } else {
    title.textContent = '💀 あなたの負け…';
    title.className   = 'gameover-title lose';
  }

  // 統計表示
  document.getElementById('stat-correct').textContent = statCorrect;
  document.getElementById('stat-miss').textContent    = statMiss;
  document.getElementById('stat-avg').textContent     = avg  || '－';
  document.getElementById('stat-best').textContent    = best || '－';

  // 今回の苦手漢字
  const missEl = document.getElementById('miss-list-result');
  missEl.innerHTML = '';
  if (sessionMissed.length === 0) {
    missEl.innerHTML = '<span style="font-size:0.6rem;color:var(--muted)">苦手なし！完璧！</span>';
  } else {
    sessionMissed.forEach(q => {
      const item = document.createElement('span');
      item.className         = 'miss-item';
      item.style.color       = gradeColor(q.kanken);
      item.style.borderColor = gradeColor(q.kanken);
      item.textContent       = q.question + '  ' + q.answer;
      missEl.appendChild(item);
    });
  }

  // コントロールバーを隠して結果画面を表示
  document.getElementById('game-ctrl').classList.remove('visible');
  document.getElementById('gameover').classList.add('show');
}

// ============================================================
// タブ画面（対戦履歴 / 苦手漢字）
// ============================================================
function openTabScreen(tab) {
  renderTabContent();
  switchTab(tab);
  document.getElementById('tab-screen').classList.add('show');
}

function closeTabScreen() {
  document.getElementById('tab-screen').classList.remove('show');
}

// タブ設定（ボタンID・ペインID・タイトルをまとめて管理）
const TAB_CONFIG = {
  calendar:   { btn: 'tab-btn-calendar',   pane: 'tab-pane-calendar',   title: '📅 学習カレンダー' },
  gradestats: { btn: 'tab-btn-gradestats', pane: 'tab-pane-gradestats', title: '📊 級別成績' },
  history:    { btn: 'tab-btn-history',    pane: 'tab-pane-history',    title: '📜 対戦履歴' },
  weak:       { btn: 'tab-btn-weak',       pane: 'tab-pane-weak',       title: '⚠ 苦手単語一覧' },
};

function switchTab(tab) {
  Object.entries(TAB_CONFIG).forEach(([key, cfg]) => {
    const isActive = (key === tab);
    const btn  = document.getElementById(cfg.btn);
    const pane = document.getElementById(cfg.pane);
    if (btn)  btn.classList.toggle('active',  isActive);
    if (pane) pane.classList.toggle('active', isActive);
  });
  const title = document.getElementById('tab-title');
  if (TAB_CONFIG[tab]) title.textContent = TAB_CONFIG[tab].title;
}

function renderTabContent() {
  renderCalendarTab();
  renderGradeStatsTab();
  renderHistoryTab();
  renderWeakTab();
}

// ---- 対戦履歴タブ ----
function renderHistoryTab() {
  const pane    = document.getElementById('tab-pane-history');
  const records = loadHistory();
  pane.innerHTML = '';

  if (records.length === 0) {
    pane.innerHTML = '<div class="empty-msg">まだ対戦記録がありません</div>';
    return;
  }

  records.forEach(r => {
    const card = document.createElement('div');
    card.className = 'hist-card ' + (r.win ? 'is-win' : 'is-lose');

    // 正答率を計算
    const total = r.correct + r.miss;
    const rate  = total > 0 ? Math.round((r.correct / total) * 100) : 0;

    // 速度欄（データがあれば表示）
    const speedHtml = r.avgSpeed
      ? `<div class="hist-stat">
           <span class="hist-stat-label">平均速度</span>
           <span class="hist-stat-value">${r.avgSpeed}<small>秒</small></span>
         </div>`
      : '';

    card.innerHTML =
      `<div class="hist-card-head">
         <span class="hist-badge ${r.win ? 'win' : 'lose'}">${r.win ? '🏆 勝利' : '💀 敗北'}</span>
         <span class="hist-grade" style="color:${gradeColor(r.grade)}; border-color:${gradeColor(r.grade)}">${r.gradeLabel}</span>
       </div>
       <div class="hist-date">🕐 ${r.date}</div>
       <div class="hist-stats-grid">
         <div class="hist-stat">
           <span class="hist-stat-label">正解</span>
           <span class="hist-stat-value">${r.correct}</span>
         </div>
         <div class="hist-stat">
           <span class="hist-stat-label">ミス</span>
           <span class="hist-stat-value">${r.miss}</span>
         </div>
         <div class="hist-stat">
           <span class="hist-stat-label">正答率</span>
           <span class="hist-stat-value">${rate}<small>%</small></span>
         </div>
         ${speedHtml}
       </div>`;
    pane.appendChild(card);
  });
}

// ---- 苦手漢字タブ ----
function renderWeakTab() {
  const pane   = document.getElementById('tab-pane-weak');
  const sorted = weakAsSortedArray();
  pane.innerHTML = '';

  if (sorted.length === 0) {
    pane.innerHTML = '<div class="empty-msg">苦手単語はまだありません 🎉</div>';
    return;
  }

  const list = document.createElement('div');
  list.className = 'weak-card-list';

  sorted.forEach(w => {
    const card  = document.createElement('div');
    card.className = 'weak-card';
    const color = gradeColor(w.kanken);
    card.style.borderLeftColor = color;

    // ── 文字数に応じてフォントサイズを調整（熟語対応）──
    const wLen      = w.question.length;
    const wFontSize = wLen <= 1 ? '2.6rem' : wLen <= 2 ? '1.9rem' : '1.5rem';
    const wWidth    = wLen <= 1 ? '50px'   : 'auto';

    // ミス日付履歴を整形（後方互換：古いデータには missDates が無い）
    const dates       = (w.missDates || []).slice();
    const lastDate    = dates.length > 0 ? dates[dates.length - 1].replace(/-/g, '/') : '記録なし';
    const historyText = dates.length > 0
      ? dates.map(d => d.replace(/-/g, '/')).join(' · ')
      : '（旧データのため履歴なし）';

    card.innerHTML =
      `<div class="weak-card-main">
         <div class="weak-card-kanji" style="color:${color}; font-size:${wFontSize}; width:${wWidth}">${w.question}</div>
         <div class="weak-card-info">
           <div class="weak-card-reading">答え：<b>${w.answer}</b></div>
           <div class="weak-card-level" style="color:${color}; border-color:${color}">Day${w.kanken}</div>
         </div>
         <div class="weak-card-miss">
           <span class="weak-miss-count">${w.missCount}</span>
           <span class="weak-miss-label">回ミス</span>
         </div>
       </div>
       <div class="weak-card-history">
         <div class="weak-history-line">
           <span class="weak-history-label">最後にミス:</span>
           <span class="weak-history-value recent">${lastDate}</span>
         </div>
         <div class="weak-history-line">
           <span class="weak-history-label">履歴:</span>
           <span class="weak-history-value">${historyText}</span>
         </div>
       </div>`;
    list.appendChild(card);
  });
  pane.appendChild(list);

  // リセットボタン
  const clearBtn       = document.createElement('button');
  clearBtn.className   = 'weak-clear-btn';
  clearBtn.textContent = '🗑 苦手リストをリセット';
  clearBtn.onclick = () => {
    if (confirm('苦手単語リストをすべて削除しますか？')) {
      clearWeak();
      renderWeakTab();
    }
  };
  pane.appendChild(clearBtn);
}

// ============================================================
// ■■ 学習カレンダータブ ■■
// ============================================================

// カレンダー表示中の年月・選択中の日付
let calYear     = new Date().getFullYear();
let calMonth    = new Date().getMonth();  // 0〜11
let selectedCalDay = null;                 // "YYYY-MM-DD" or null

/** カレンダータブを描画 */
function renderCalendarTab() {
  const pane = document.getElementById('tab-pane-calendar');
  if (!pane) return;

  const monthLabel = calYear + '年 ' + (calMonth + 1) + '月';

  // 月の初日の曜日（0=日〜6=土）と日数
  const firstWeekday = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth  = new Date(calYear, calMonth + 1, 0).getDate();

  const log       = loadDailyLog();
  const todayDate = todayStr(); // ローカル時刻（storage.js）

  // 各日のセルを組み立てる
  let cells = '';

  // 月初の前に空セルを入れる（曜日合わせ）
  for (let i = 0; i < firstWeekday; i++) {
    cells += '<div class="cal-day cal-empty"></div>';
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr =
      calYear + '-' +
      String(calMonth + 1).padStart(2, '0') + '-' +
      String(d).padStart(2, '0');

    // その日のセッション数（プレイ回数）を計算
    let sessionCount = 0;
    if (log[dateStr] && log[dateStr].sessions) {
      sessionCount = log[dateStr].sessions.length;
    }

    // プレイ回数に応じた色クラス
    // 0回: 灰色（クラスなし）/ 1〜2回: 赤 / 3〜4回: 黄色 / 5回以上: 緑
    let levelCls = '';
    if (sessionCount >= 1 && sessionCount <= 2) levelCls = 'level-1';
    if (sessionCount >= 3 && sessionCount <= 4) levelCls = 'level-2';
    if (sessionCount >= 5)                      levelCls = 'level-3';

    const todayCls    = (dateStr === todayDate)      ? 'is-today'    : '';
    const selectedCls = (dateStr === selectedCalDay) ? 'is-selected' : '';

    cells +=
      `<div class="cal-day ${levelCls} ${todayCls} ${selectedCls}"
            onclick="selectCalDay('${dateStr}')">${d}</div>`;
  }

  // カレンダー全体のHTML
  pane.innerHTML = `
    <div class="cal-container">
      <div class="cal-header">
        <button class="cal-nav-btn" onclick="calPrev()">◀</button>
        <div class="cal-month-label">${monthLabel}</div>
        <button class="cal-nav-btn" onclick="calNext()" id="cal-next-btn">▶</button>
      </div>
      <div class="cal-weekdays">
        <div class="cal-sun">日</div><div>月</div><div>火</div><div>水</div>
        <div>木</div><div>金</div><div class="cal-sat">土</div>
      </div>
      <div class="cal-grid">${cells}</div>
      <div class="cal-legend">
        <div class="cal-legend-item">
          <span class="cal-legend-swatch" style="background:#0c0c16;border-color:#1a1a28"></span>0
        </div>
        <div class="cal-legend-item">
          <span class="cal-legend-swatch" style="background:#3a0f0f;border-color:#5a1f1f"></span>1〜2戦
        </div>
        <div class="cal-legend-item">
          <span class="cal-legend-swatch" style="background:#3a3000;border-color:#5a4a00"></span>3〜4戦
        </div>
        <div class="cal-legend-item">
          <span class="cal-legend-swatch" style="background:#1a3a1a;border-color:#2a5a2a"></span>5戦+
        </div>
      </div>
      <div class="cal-day-detail" id="cal-day-detail"></div>
    </div>
  `;

  // ▶ボタン：当月なら無効化
  const _nb = document.getElementById('cal-next-btn');
  if (_nb) {
    const _now = new Date();
    const _atMax = (calYear > _now.getFullYear()) ||
                   (calYear === _now.getFullYear() && calMonth >= _now.getMonth());
    _nb.disabled = _atMax;
    _nb.style.opacity = _atMax ? '0.3' : '';
  }

  // 選択中の日付があれば詳細も描画
  if (selectedCalDay) {
    renderDayDetail(selectedCalDay);
  } else {
    document.getElementById('cal-day-detail').innerHTML =
      '<div class="cal-day-detail-empty">📅 日付をクリックすると、その日の学習内容が表示されます</div>';
  }
}

/** 前月へ */
function calPrev() {
  calMonth--;
  if (calMonth < 0) { calMonth = 11; calYear--; }
  renderCalendarTab();
}

/** 翌月へ（当月より先には進めない） */
function calNext() {
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth();
  // すでに当月なら何もしない
  if (calYear > curY || (calYear === curY && calMonth >= curM)) return;
  calMonth++;
  if (calMonth > 11) { calMonth = 0; calYear++; }
  renderCalendarTab();
}

/** 日付をクリックされたとき */
function selectCalDay(dateStr) {
  selectedCalDay = dateStr;
  renderCalendarTab();
}

/** 選択日の学習内容を詳細パネルに描画 */
function renderDayDetail(dateStr) {
  const detail = document.getElementById('cal-day-detail');
  if (!detail) return;

  const log = loadDailyLog();
  const day = log[dateStr];

  // 日付を表示用にフォーマット
  const [y, m, d] = dateStr.split('-');
  const displayDate = y + '/' + m + '/' + d;

  if (!day || !day.sessions || day.sessions.length === 0) {
    detail.innerHTML =
      `<div class="cal-day-detail-date">📅 ${displayDate}</div>
       <div class="cal-day-detail-empty">この日は学習していません</div>`;
    return;
  }

  // 級・カテゴリ別に対戦数を集計（登場順を維持）
  const battleMap  = {};
  const gradeOrder = [];

  day.sessions.forEach(s => {
    let label;
    if (s.category === 'training') {
      label = '🔥 苦手単語特訓';
    } else if (s.grade === 'all') {
      label = '⚔ 全Day混合';
    } else {
      label = '⚔ Day' + s.grade;
    }
    if (!battleMap[label]) {
      battleMap[label] = 0;
      gradeOrder.push(label);
    }
    battleMap[label]++;
  });

  const totalSessions = day.sessions.length;

  const lines = gradeOrder.map(label =>
    `<div class="cal-day-detail-line">
       <span>・${label}</span>
       <span class="cal-detail-count">${battleMap[label]}戦</span>
     </div>`
  ).join('');

  detail.innerHTML =
    `<div class="cal-day-detail-date">📅 ${displayDate}</div>
     ${lines}
     <div class="cal-day-detail-total">合計 ${totalSessions} プレイ</div>`;
}

// ============================================================
// ■■ 級別成績タブ ■■
// ============================================================

/**
 * 級別成績タブを描画する
 *
 * ── 表示方針（累計 → 直近成績への切替）──
 * 過去の累計は「昔できなかった時の数字」が残り続けるため、
 * 「今の実力」が見えなくなる。そこで以下のみを表示する：
 *   ・前回プレイ結果（最新セッションの正解数 / 出題数 / 正答率）
 *   ・直近50問の正答率（級ごとローリング）
 *   ・最終プレイ日（10日以上なら未学習バッジ）
 */
function renderGradeStatsTab() {
  const pane = document.getElementById('tab-pane-gradestats');
  if (!pane) return;

  // プレイ履歴のある級 = 最終プレイ日が記録されている級
  const lpData = loadLastPlayed();
  const grades = Object.keys(lpData)
    .filter(key => key.startsWith('kanji:'))
    .map(key => key.split(':')[1])
    .sort((a, b) => {
      // 'all' は最後、数値は降順（10→1）
      if (a === 'all') return 1;
      if (b === 'all') return -1;
      return Number(b) - Number(a);
    });

  if (grades.length === 0) {
    pane.innerHTML =
      '<div class="empty-msg">まだプレイ記録がありません<br>対戦をプレイして実力を確認しましょう 🎯</div>';
    return;
  }

  const cards = grades.map(grade => {
    const label    = gradeLabelText(grade);
    const color    = grade === 'all' ? 'var(--muted)' : gradeColor(Number(grade));
    // ストレージ側の型ゆれを吸収（数値で保存されているケースに合わせる）
    const gradeVal = grade === 'all' ? 'all' : Number(grade);

    // ── 最終プレイ日 ──
    const lpDate        = getLastPlayed('kanji', gradeVal);
    const lpText        = lpDate ? lpDate.replace(/-/g, '/') : '－';
    const lpDays        = lpDate ? daysSince(lpDate) : null;
    const inactiveBadge = (lpDays !== null && lpDays >= 10)
      ? `<span class="grade-stat-inactive-badge">${lpDays}日未学習</span>`
      : '';

    // ── 前回プレイ結果 ──
    const lastSession = getLastSession('kanji', gradeVal);
    let lastHtml;
    if (lastSession && lastSession.totalQ > 0) {
      const lastAcc = Math.round((lastSession.correct / lastSession.totalQ) * 100);
      lastHtml = `
        <div class="gs-metric">
          <div class="gs-metric-head">
            <span class="gs-metric-label">▶ 前回プレイ</span>
            <span class="gs-metric-value" style="color:${color}">${lastAcc}%</span>
          </div>
          <div class="gs-metric-bar">
            <div class="gs-metric-bar-fill" style="width:${lastAcc}%; background:${color}"></div>
          </div>
          <div class="gs-metric-sub">${lastSession.correct} / ${lastSession.totalQ} 問正解</div>
        </div>
      `;
    } else {
      lastHtml = '<div class="gs-metric-empty">前回データなし</div>';
    }

    // ── 直近の正答率（最大50問） ──
    const recent = getRecentAccuracy('kanji', gradeVal);
    let recentHtml = '';
    if (recent && recent.total > 0) {
      // 50問に満たない場合は「直近N問」と表示
      const recentLabel = recent.total >= 50
        ? '▶ 直近50問'
        : `▶ 直近${recent.total}問`;
      recentHtml = `
        <div class="gs-metric">
          <div class="gs-metric-head">
            <span class="gs-metric-label">${recentLabel}</span>
            <span class="gs-metric-value" style="color:${color}">${recent.accuracy}%</span>
          </div>
          <div class="gs-metric-bar">
            <div class="gs-metric-bar-fill" style="width:${recent.accuracy}%; background:${color}"></div>
          </div>
          <div class="gs-metric-sub">${recent.correct} / ${recent.total} 問正解</div>
        </div>
      `;
    }

    return `
      <div class="grade-stat-card" style="border-left-color:${color}">
        <div class="grade-stat-header">
          <span class="grade-stat-title" style="color:${color}">${label}</span>
          <div class="grade-stat-meta">
            <span class="grade-stat-last">${lpText}</span>
            ${inactiveBadge}
          </div>
        </div>
        ${lastHtml}
        ${recentHtml}
      </div>
    `;
  }).join('');

  pane.innerHTML = '<div class="grade-stat-list">' + cards + '</div>';
}

// ============================================================
// ■■ 苦手漢字特訓モード ■■
// ============================================================

/**
 * 特訓モードを開始する
 * 苦手漢字が0件の場合はメッセージを表示して終了
 */
function startTraining() {
  const weakList = weakAsSortedArray();

  if (weakList.length === 0) {
    // 苦手漢字なし → 結果画面でメッセージを表示
    showTrainingResult(0, 0, true);
    return;
  }

  // 特訓モード初期化
  isTrainingMode  = true;
  trainingDeck    = shuffle([...weakList]);
  trainingTotal   = trainingDeck.length;
  trainingCorrect = 0;
  trainingWrong   = 0;

  // 画面切り替え
  document.getElementById('select-screen').classList.add('hidden');
  document.body.classList.add('training-mode');
  document.getElementById('game-ctrl').classList.add('visible');
  document.getElementById('ctrl-grade').textContent = '🔥 苦手単語特訓';
  resetPauseBtn();

  // 最初の問題を出す
  nextTrainingQuestion();
}

/**
 * 特訓モード：次の問題を出す
 */
function nextTrainingQuestion() {
  clearTimeout(trainingAutoNext);

  // もう問題が無ければ終了
  if (trainingDeck.length === 0) {
    finishTraining();
    return;
  }

  // UI リセット
  document.getElementById('result-msg').textContent  = '';
  document.getElementById('result-msg').className     = 'result-msg';
  document.getElementById('quiz-input').value         = '';
  document.getElementById('quiz-input').disabled      = false;
  document.getElementById('answer-btn').disabled      = false;
  inputLocked = false;

  // 問題を取り出す
  currentQuestion = trainingDeck.pop();

  // 問題カードを表示
  renderQuestionCard(currentQuestion);

  // 回答エリアを準備（特訓中は effectiveMode により常に入力欄）
  setupAnswerArea(currentQuestion);

  // プロンプトにミス回数を表示
  const missInfo = currentQuestion.missCount
    ? '（ミス' + currentQuestion.missCount + '回）'
    : '';
  document.getElementById('question-label').textContent =
    getPromptText(currentQuestion.category, 'input') + ' ' + missInfo;

  // 進捗をタイマー欄に表示
  updateTrainingProgress();

  // 入力欄を表示＆フォーカス
  document.getElementById('quiz-wrap').style.display = 'flex';
  document.getElementById('quiz-input').focus();
}

/**
 * 特訓モード：進捗表示を更新
 * タイマー表示欄を再利用して「3/8」のように表示する
 */
function updateTrainingProgress() {
  const done = trainingTotal - trainingDeck.length;
  const pct  = (done / trainingTotal) * 100;

  document.getElementById('timer-num').textContent       = done + '/' + trainingTotal;
  document.getElementById('timer-num').classList.remove('danger');
  document.getElementById('timer-fill').style.width      = pct + '%';
  document.getElementById('timer-fill').style.background = 'var(--green)';
}

/**
 * 特訓モード：回答処理
 * 正解 → 苦手漢字から削除（卒業）
 * 不正解 → 苦手漢字に残る（次回また出る）
 */
function handleTrainingAnswer(ans) {
  const input = document.getElementById('quiz-input');
  const rm    = document.getElementById('result-msg');

  // 入力をロック（二重回答防止）
  input.disabled = true;
  document.getElementById('answer-btn').disabled = true;
  inputLocked = true;

  if (isAnswerCorrect(ans, currentQuestion)) {
    // ── 正解 → 卒業！ ──
    removeWeakKanji(currentQuestion.question);
    trainingCorrect++;

    rm.textContent = '✓ 正解！ この単語を卒業！';
    rm.className   = 'result-msg win';
    showJudgeEffect('○', 'correct');

    updateTrainingProgress();
    trainingAutoNext = setTimeout(nextTrainingQuestion, 1200);

  } else {
    // ── 不正解 → 苦手に残る ──
    trainingWrong++;

    rm.textContent = '✗ 正解は「' + correctAnswerText(currentQuestion) + '」';
    rm.className   = 'result-msg lose';
    showJudgeEffect('×', 'wrong');

    updateTrainingProgress();
    trainingAutoNext = setTimeout(nextTrainingQuestion, 1800);
  }
}

/**
 * 特訓モード終了
 */
function finishTraining() {
  const remaining = weakAsSortedArray().length; // 最新の苦手漢字数
  showTrainingResult(trainingCorrect, remaining, false);
}

/**
 * 特訓結果画面を表示する
 * @param {number}  cleared  - 卒業した漢字数
 * @param {number}  remaining - まだ苦手な漢字数
 * @param {boolean} isEmpty  - 苦手漢字が0件で開始した場合
 */
function showTrainingResult(cleared, remaining, isEmpty) {
  const icon  = document.getElementById('training-result-icon');
  const title = document.getElementById('training-result-title');
  const msg   = document.getElementById('training-result-msg');
  const card  = document.getElementById('training-stat-card');

  // 実際に特訓を行った場合のみ、日別ログに記録（空状態では記録しない）
  if (!isEmpty) {
    logDailySession({
      category: 'training',
      grade:    'training',
      totalQ:   cleared + trainingWrong,
      correct:  cleared,
      miss:     trainingWrong,
    });
  }

  if (isEmpty) {
    // 苦手漢字なし
    icon.textContent  = '✨';
    title.textContent = '苦手単語はありません';
    title.className   = 'gameover-title win';
    msg.textContent   = '対戦モードで間違えた漢字がここに追加されます';
    card.style.display = 'none';

  } else if (remaining === 0) {
    // 全問クリア
    icon.textContent  = '🎉';
    title.textContent = '全問クリア！';
    title.className   = 'gameover-title win';
    msg.textContent   = 'すべての苦手単語を卒業しました！';
    card.style.display = 'grid';

  } else {
    // 一部残り
    icon.textContent  = '💪';
    title.textContent = '特訓完了！';
    title.className   = 'gameover-title win';
    msg.textContent   = '残りの苦手単語はまた特訓しましょう';
    card.style.display = 'grid';
  }

  document.getElementById('training-stat-cleared').textContent = cleared;
  document.getElementById('training-stat-remain').textContent  = remaining;

  // コントロールバーを隠して結果を表示
  document.getElementById('game-ctrl').classList.remove('visible');
  document.getElementById('quiz-wrap').style.display = 'none';
  document.getElementById('training-result').classList.add('show');
}

// ============================================================
// 配列シャッフル（Fisher-Yates）
// ============================================================
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}