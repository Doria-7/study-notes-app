import {
  requestPersistentStorage,
  loadAllLocalState,
  saveChapters,
  saveProgress,
  saveMeta
} from './db.js';
import {
  encodeBindingCode,
  decodeBindingCode,
  syncWithGitHub,
  verifyGitHubConfig
} from './sync.js';
import {
  AI_CHAPTER_PROMPT,
  parseChapterFromText,
  normalizeChapterData
} from './importer.js';

// ---------- Global App State ----------
const app = {
  chapters: {},
  progress: { questions: {}, mastered: {} },
  meta: {
    activeChapterId: 'fg_ch1',
    theme: 'light',
    quizMode: 'single',
    syncConfig: null,
    lastSyncedAt: null
  },
  // UI ephemeral state
  activeTab: 'quiz',
  quizKind: 'practice',
  quizIndex: 0,
  studySubTab: 'kaodian',
  studySearch: '',
  blurMode: false,
  collapsedKd: {},
  wrongStatus: 'active', // 'active' | 'solved'
  wrongChapter: 'all',
  wrongRedo: {},         // { [qKey]: { active: bool, chosen: [], graded: null } }
  syncing: false
};

// ---------- Helpers ----------
function qKey(chapterId, kind, qId) {
  return `${chapterId}::${kind}::${qId}`;
}

function kdKey(chapterId, kdId) {
  return `${chapterId}::${kdId}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderClozeText(text) {
  let s = escapeHtml(text);
  s = s.replace(/\{\{([^}]+)\}\}/g, '<span class="cloze">$1</span>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\n/g, '<br/>');
  return s;
}

function renderExplain(explain) {
  if (!explain) return '暂无解析';
  // If already contains HTML tags (e.g. Chapter 1 legacy data), keep formatting
  if (/<(strong|br|p|div|ul|li|span)\b/i.test(explain)) {
    return explain;
  }
  return renderClozeText(explain);
}

function parseOptionParts(optStr, idx) {
  const s = String(optStr || '').trim();
  const m = s.match(/^([A-F])[.、．:\s]+([\s\S]*)$/i);
  if (m) return { key: m[1].toUpperCase(), text: m[2].trim() };
  return { key: String.fromCharCode(65 + idx), text: s };
}

function scoreQuestion(q, chosenArr) {
  const chosen = (chosenArr || []).slice().sort().join('');
  const max = q.type === 'multi' ? 2 : 1;
  if (!chosen) return { score: 0, max, status: 'bad' };
  if (chosen === q.answer) return { score: max, max, status: 'ok' };
  if (q.type === 'multi') {
    const ansSet = new Set(q.answer.split(''));
    if (chosenArr.length > 0 && chosenArr.every((k) => ansSet.has(k))) {
      return { score: chosenArr.length * 0.5, max, status: 'part' };
    }
  }
  return { score: 0, max, status: 'bad' };
}

function getVisibleChapters() {
  return Object.values(app.chapters)
    .filter((ch) => ch && !ch.deleted)
    .sort((a, b) => {
      if (a.builtIn && !b.builtIn) return -1;
      if (!a.builtIn && b.builtIn) return 1;
      return (a.title || '').localeCompare(b.title || '', 'zh-CN');
    });
}

function getActiveChapter() {
  const list = getVisibleChapters();
  if (!list.length) return null;
  const found = app.chapters[app.meta.activeChapterId];
  if (found && !found.deleted) return found;
  app.meta.activeChapterId = list[0].id;
  return list[0];
}

function getActiveQuizList(ch) {
  if (!ch) return [];
  const p = ch.practice || [];
  const r = ch.past || [];
  if (app.quizKind === 'past' && !r.length && p.length) {
    app.quizKind = 'practice';
  } else if (app.quizKind === 'practice' && !p.length && r.length) {
    app.quizKind = 'past';
  }
  return app.quizKind === 'past' ? r : p;
}

function getWrongEntries() {
  const entries = [];
  for (const [key, rec] of Object.entries(app.progress.questions || {})) {
    if (!rec || !rec.wrong) continue;
    const [chapterId, kind, qId] = key.split('::');
    const ch = app.chapters[chapterId];
    if (!ch || ch.deleted) continue;
    const list = kind === 'past' ? (ch.past || []) : (ch.practice || []);
    const q = list.find((item) => item.id === qId);
    if (!q) continue;
    entries.push({ key, chapterId, chapterTitle: ch.title, kind, q, rec });
  }
  // Sort: highest wrongCount first, then most recent
  entries.sort((a, b) => {
    const wc = (b.rec.wrongCount || 1) - (a.rec.wrongCount || 1);
    if (wc !== 0) return wc;
    return (b.rec.updatedAt || 0) - (a.rec.updatedAt || 0);
  });
  return entries;
}

function formatSyncTime(ts) {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${timeStr}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${timeStr}`;
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  return ok;
}

// ---------- Theme ----------
function applyTheme() {
  const isDark = app.meta.theme === 'dark';
  if (isDark) document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const metaColor = document.getElementById('metaThemeColor');
  if (metaColor) metaColor.setAttribute('content', isDark ? '#161B22' : '#FFFFFF');
}

async function toggleTheme() {
  app.meta.theme = app.meta.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  await saveMeta(app.meta);
  renderTopbar();
}

// ---------- Sheet Modal ----------
function openSheet(title, bodyHtml, onBind) {
  document.getElementById('sheetTitle').textContent = title;
  const body = document.getElementById('sheetBody');
  body.innerHTML = bodyHtml;
  document.getElementById('sheetBackdrop').classList.add('open');
  if (onBind) onBind(body);
}

function closeSheet() {
  document.getElementById('sheetBackdrop').classList.remove('open');
}

// ---------- Built-in Chapters Loader ----------
async function ensureBuiltInChapters() {
  try {
    const idxRes = await fetch('./data/index.json');
    if (!idxRes.ok) return;
    const idx = await idxRes.json();
    let changed = false;
    for (const relPath of idx.chapters || []) {
      try {
        const res = await fetch(`./${relPath}`);
        if (!res.ok) continue;
        const ch = await res.json();
        const existing = app.chapters[ch.id];
        if (!existing) {
          app.chapters[ch.id] = ch;
          changed = true;
        }
      } catch {}
    }
    if (changed) {
      await saveChapters(app.chapters);
    }
  } catch {
    // Offline and already cached or already in IndexedDB
  }
}

// ---------- Topbar Render ----------
function renderTopbar() {
  const bar = document.getElementById('topbarInner');
  const ch = getActiveChapter();
  const chLabel = ch ? ch.title : '选择章节';

  if (app.activeTab === 'quiz') {
    const isSingle = app.meta.quizMode !== 'list';
    bar.innerHTML = `
      <button class="chapter-picker-btn" id="btnPickChapter">
        <span class="ch-name">${escapeHtml(chLabel)}</span>
        <span class="ch-chevron">▾</span>
      </button>
      <div class="topbar-actions">
        <button class="icon-pill-btn" id="btnToggleQuizMode">${isSingle ? '整卷' : '逐题'}</button>
        <button class="icon-pill-btn" id="btnGradeAll">交卷</button>
      </div>
    `;
    bar.querySelector('#btnPickChapter').onclick = openChapterPickerSheet;
    bar.querySelector('#btnToggleQuizMode').onclick = async () => {
      app.meta.quizMode = isSingle ? 'list' : 'single';
      await saveMeta(app.meta);
      render();
    };
    bar.querySelector('#btnGradeAll').onclick = gradeCurrentKindAll;
  } else if (app.activeTab === 'study') {
    bar.innerHTML = `
      <button class="chapter-picker-btn" id="btnPickChapter">
        <span class="ch-name">${escapeHtml(chLabel)}</span>
        <span class="ch-chevron">▾</span>
      </button>
      <div class="topbar-actions">
        <button class="icon-pill-btn ${app.blurMode ? 'active' : ''}" id="btnToggleBlur">
          ${app.blurMode ? '遮罩开' : '背诵遮罩'}
        </button>
      </div>
    `;
    bar.querySelector('#btnPickChapter').onclick = openChapterPickerSheet;
    bar.querySelector('#btnToggleBlur').onclick = () => {
      app.blurMode = !app.blurMode;
      document.body.classList.toggle('blur-mode', app.blurMode);
      if (!app.blurMode) {
        document.querySelectorAll('.cloze.revealed').forEach((el) => el.classList.remove('revealed'));
      }
      renderTopbar();
    };
  } else if (app.activeTab === 'wrong') {
    const activeCount = getWrongEntries().filter((e) => !e.rec.solved).length;
    bar.innerHTML = `
      <h1 class="topbar-title">错题本 ${activeCount ? `(${activeCount})` : ''}</h1>
      <div class="topbar-actions">
        <button class="icon-pill-btn ${app.wrongStatus === 'active' ? 'active' : ''}" id="btnWrongActive">待攻克</button>
        <button class="icon-pill-btn ${app.wrongStatus === 'solved' ? 'active' : ''}" id="btnWrongSolved">已攻克</button>
      </div>
    `;
    bar.querySelector('#btnWrongActive').onclick = () => { app.wrongStatus = 'active'; render(); };
    bar.querySelector('#btnWrongSolved').onclick = () => { app.wrongStatus = 'solved'; render(); };
  } else {
    const isDark = app.meta.theme === 'dark';
    bar.innerHTML = `
      <h1 class="topbar-title">题库与同步</h1>
      <div class="topbar-actions">
        <button class="icon-pill-btn" id="btnThemeToggle">${isDark ? '☀️ 浅色' : '🌙 深色'}</button>
      </div>
    `;
    bar.querySelector('#btnThemeToggle').onclick = toggleTheme;
  }
}

// ---------- Wrong Badge ----------
function updateWrongBadge() {
  const cnt = getWrongEntries().filter((e) => !e.rec.solved).length;
  const badge = document.getElementById('wrongTabBadge');
  badge.textContent = cnt > 99 ? '99+' : String(cnt);
  badge.classList.toggle('hidden', cnt === 0);
}

// ---------- Quiz Actions ----------
async function toggleOption(chapterId, kind, q, optKey) {
  const key = qKey(chapterId, kind, q.id);
  const existing = app.progress.questions[key] || { chosen: [], wrong: false, wrongCount: 0, solved: false, note: '' };
  let chosen = Array.isArray(existing.chosen) ? [...existing.chosen] : [];
  if (q.type === 'multi') {
    if (chosen.includes(optKey)) chosen = chosen.filter((k) => k !== optKey);
    else chosen.push(optKey);
    chosen.sort();
  } else {
    chosen = [optKey];
  }
  app.progress.questions[key] = {
    ...existing,
    chosen,
    graded: null,
    updatedAt: Date.now()
  };
  await saveProgress(app.progress);
  renderQuizView();
}

async function gradeOne(chapterId, kind, q) {
  const key = qKey(chapterId, kind, q.id);
  const existing = app.progress.questions[key] || { chosen: [], wrong: false, wrongCount: 0, solved: false, note: '' };
  const chosen = existing.chosen || [];
  if (!chosen.length) {
    showToast('请先选择答案');
    return;
  }
  const res = scoreQuestion(q, chosen);
  const isWrong = res.status !== 'ok';
  app.progress.questions[key] = {
    ...existing,
    chosen,
    graded: res,
    wrong: isWrong ? true : existing.wrong,
    wrongCount: isWrong ? (existing.wrongCount || 0) + 1 : (existing.wrongCount || 0),
    solved: isWrong ? false : (existing.wrong ? true : false),
    updatedAt: Date.now()
  };
  await saveProgress(app.progress);
  updateWrongBadge();
  renderQuizView();
}

async function gradeCurrentKindAll() {
  const ch = getActiveChapter();
  if (!ch) return;
  const list = getActiveQuizList(ch);
  if (!list.length) return;
  let gradedCnt = 0;
  for (const q of list) {
    const key = qKey(ch.id, app.quizKind, q.id);
    const existing = app.progress.questions[key] || { chosen: [], wrong: false, wrongCount: 0, solved: false, note: '' };
    const chosen = existing.chosen || [];
    const res = scoreQuestion(q, chosen);
    const isWrong = res.status !== 'ok';
    const prevWasGradedSame = existing.graded && existing.graded.status === res.status;
    app.progress.questions[key] = {
      ...existing,
      chosen,
      graded: res,
      wrong: isWrong ? true : existing.wrong,
      wrongCount: isWrong && !prevWasGradedSame ? (existing.wrongCount || 0) + 1 : (existing.wrongCount || 0),
      solved: isWrong ? false : (existing.wrong ? true : false),
      updatedAt: Date.now()
    };
    gradedCnt++;
  }
  await saveProgress(app.progress);
  updateWrongBadge();
  renderQuizView();
  showToast(`已批改 ${gradedCnt} 题，错题已自动收录`);
}

async function resetCurrentKindQuiz() {
  const ch = getActiveChapter();
  if (!ch) return;
  if (!confirm('清空当前板块的已选答案并重新作答？（错题本和笔记会保留）')) return;
  const list = getActiveQuizList(ch);
  for (const q of list) {
    const key = qKey(ch.id, app.quizKind, q.id);
    const existing = app.progress.questions[key];
    if (existing) {
      app.progress.questions[key] = {
        ...existing,
        chosen: [],
        graded: null,
        updatedAt: Date.now()
      };
    }
  }
  app.quizIndex = 0;
  await saveProgress(app.progress);
  renderQuizView();
  showToast('已重置本板块作答');
}

async function saveQuestionNote(key, noteText) {
  const existing = app.progress.questions[key] || { chosen: [], graded: null, wrong: false, wrongCount: 0, solved: false, note: '' };
  app.progress.questions[key] = {
    ...existing,
    note: noteText,
    updatedAt: Date.now()
  };
  await saveProgress(app.progress);
}

// ---------- Quiz View Render ----------
function buildQuestionCardHtml(ch, kind, q, idx, total, isSingleMode) {
  const key = qKey(ch.id, kind, q.id);
  const rec = app.progress.questions[key] || {};
  const chosen = rec.chosen || [];
  const graded = rec.graded || null;
  const ansSet = new Set((q.answer || '').split(''));

  const optionsHtml = (q.options || []).map((optStr, i) => {
    const { key: oKey, text } = parseOptionParts(optStr, i);
    let cls = 'q-opt';
    if (graded) {
      if (ansSet.has(oKey)) cls += ' correct-ans';
      else if (chosen.includes(oKey)) cls += ' wrong-ans';
    } else if (chosen.includes(oKey)) {
      cls += ' selected';
    }
    return `
      <div class="${cls}" data-action="pick-opt" data-ch="${escapeHtml(ch.id)}" data-kind="${kind}" data-qid="${escapeHtml(q.id)}" data-key="${oKey}">
        <span class="q-opt-key">${oKey}</span>
        <span class="q-opt-text">${escapeHtml(text)}</span>
      </div>
    `;
  }).join('');

  let resultHtml = '';
  if (graded) {
    const msg = graded.status === 'ok'
      ? `✓ 回答正确 · +${graded.score} 分`
      : graded.status === 'part'
        ? `◐ 少选得分 · +${graded.score}/${graded.max} 分（正确答案 ${q.answer}）`
        : `✕ 答错了 · 正确答案 ${q.answer}`;
    resultHtml = `<div class="q-result-row ${graded.status}"><span>${msg}</span></div>`;
  }

  const listFooter = !isSingleMode ? `
    <div style="margin-top:12px;display:flex;gap:8px;align-items:center;">
      <button class="btn btn-sm btn-primary" data-action="grade-one" data-ch="${escapeHtml(ch.id)}" data-kind="${kind}" data-qid="${escapeHtml(q.id)}">核对此题</button>
      ${rec.wrong ? `<span class="pill pill-wrong">错 ${rec.wrongCount || 1} 次</span>` : ''}
    </div>
  ` : '';

  const noteHtml = graded || rec.note ? `
    <div class="note-box">
      <textarea class="note-input" rows="2" placeholder="记一句复盘笔记（自动保存）..." data-note-key="${escapeHtml(key)}">${escapeHtml(rec.note || '')}</textarea>
    </div>
  ` : '';

  return `
    <article class="q-card">
      <div class="q-head">
        <span class="pill ${q.type === 'multi' ? 'pill-multi' : 'pill-single'}">${q.type === 'multi' ? '多选 · 2分' : '单选 · 1分'}</span>
        ${q.label ? `<span class="pill pill-meta">${escapeHtml(q.label)}</span>` : ''}
        ${q.meta ? `<span class="pill pill-meta">${escapeHtml(q.meta)}</span>` : ''}
      </div>
      <div class="q-stem">${escapeHtml(q.stem)}</div>
      <div class="q-options">${optionsHtml}</div>
      ${listFooter}
      ${resultHtml}
      <details class="q-explain" ${graded ? 'open' : ''}>
        <summary>答案与解析</summary>
        <div class="q-explain-body">
          <strong>参考答案：${escapeHtml(q.answer)}</strong><br/>
          ${renderExplain(q.explain)}
        </div>
      </details>
      ${noteHtml}
    </article>
  `;
}

function renderQuizView() {
  const container = document.getElementById('view-quiz');
  const bottomBar = document.getElementById('quizBottomBar');
  const pageContent = document.getElementById('pageContent');
  const ch = getActiveChapter();

  if (!ch) {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📚</div>
        <div class="empty-title">还没有章节</div>
        <p class="empty-sub">去右下角「题库」导入或同步章节吧</p>
      </div>
    `;
    return;
  }

  const pList = ch.practice || [];
  const rList = ch.past || [];
  const list = getActiveQuizList(ch);

  if (app.quizIndex >= list.length) app.quizIndex = Math.max(0, list.length - 1);

  // Segmented toggle (only show both if chapter has both practice & past)
  let segHtml = '';
  if (pList.length && rList.length) {
    segHtml = `
      <div class="segmented">
        <button class="seg-btn ${app.quizKind === 'practice' ? 'active' : ''}" data-kind-tab="practice">
          巩固练习 <span class="seg-count">${pList.length}</span>
        </button>
        <button class="seg-btn ${app.quizKind === 'past' ? 'active' : ''}" data-kind-tab="past">
          历年真题 <span class="seg-count">${rList.length}</span>
        </button>
      </div>
    `;
  }

  if (!list.length) {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
    container.innerHTML = `${segHtml}
      <div class="empty-state">
        <div class="empty-icon">✍️</div>
        <div class="empty-title">这一章暂无题目</div>
        <p class="empty-sub">去「考点」复习，或在「题库」手动加题</p>
      </div>
    `;
    bindQuizEvents(container, ch, list);
    return;
  }

  // Score summary if any graded
  let totalScore = 0, maxScore = 0, gradedCnt = 0, okCnt = 0;
  list.forEach((q) => {
    const rec = app.progress.questions[qKey(ch.id, app.quizKind, q.id)];
    maxScore += q.type === 'multi' ? 2 : 1;
    if (rec && rec.graded) {
      gradedCnt++;
      totalScore += rec.graded.score;
      if (rec.graded.status === 'ok') okCnt++;
    }
  });

  const scoreStripHtml = gradedCnt > 0 ? `
    <div class="score-strip">
      <div>
        <div class="score-main">得分 ${totalScore} / ${maxScore} 分</div>
        <div class="score-sub">已核对 ${gradedCnt}/${list.length} 题 · 全对 ${okCnt} 题</div>
      </div>
      <button class="btn btn-sm btn-soft" id="btnResetQuiz">重刷</button>
    </div>
  ` : '';

  const isSingle = app.meta.quizMode !== 'list';

  if (isSingle) {
    const q = list[app.quizIndex];
    const pct = Math.round(((app.quizIndex + 1) / list.length) * 100);
    const progressHtml = `
      <div class="quiz-progress-row">
        <span class="progress-text">${app.quizIndex + 1} / ${list.length}</span>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <button class="sheet-trigger-btn" id="btnAnswerSheet">答题卡</button>
      </div>
    `;
    container.innerHTML = segHtml + scoreStripHtml + progressHtml + buildQuestionCardHtml(ch, app.quizKind, q, app.quizIndex, list.length, true);

    // Sticky bottom navigation bar for single-question mode
    if (app.activeTab === 'quiz') {
      const rec = app.progress.questions[qKey(ch.id, app.quizKind, q.id)];
      const isGraded = Boolean(rec && rec.graded);
      bottomBar.classList.remove('hidden');
      pageContent.classList.remove('no-quiz-bar');
      bottomBar.innerHTML = `
        <button class="btn" id="btnPrevQ" ${app.quizIndex === 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn btn-primary btn-flex" id="btnCheckQ">${isGraded ? '已核对' : '核对此题'}</button>
        <button class="btn" id="btnNextQ" ${app.quizIndex >= list.length - 1 ? 'disabled' : ''}>下一题</button>
      `;
      bottomBar.querySelector('#btnPrevQ').onclick = () => {
        if (app.quizIndex > 0) { app.quizIndex--; renderQuizView(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      };
      bottomBar.querySelector('#btnCheckQ').onclick = () => gradeOne(ch.id, app.quizKind, q);
      bottomBar.querySelector('#btnNextQ').onclick = () => {
        if (app.quizIndex < list.length - 1) { app.quizIndex++; renderQuizView(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      };
    }
  } else {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
    const cardsHtml = list.map((q, i) => buildQuestionCardHtml(ch, app.quizKind, q, i, list.length, false)).join('');
    const extraHtml = app.quizKind === 'past' && ch.pastExtraHtml ? ch.pastExtraHtml : '';
    container.innerHTML = segHtml + scoreStripHtml + cardsHtml + extraHtml;
  }

  bindQuizEvents(container, ch, list);
}

function bindQuizEvents(container, ch, list) {
  container.querySelectorAll('[data-kind-tab]').forEach((btn) => {
    btn.onclick = () => {
      app.quizKind = btn.dataset.kindTab;
      app.quizIndex = 0;
      renderQuizView();
    };
  });

  const resetBtn = container.querySelector('#btnResetQuiz');
  if (resetBtn) resetBtn.onclick = resetCurrentKindQuiz;

  const sheetBtn = container.querySelector('#btnAnswerSheet');
  if (sheetBtn) sheetBtn.onclick = () => openAnswerGridSheet(ch, list);

  container.querySelectorAll('[data-action="pick-opt"]').forEach((el) => {
    el.onclick = () => {
      const q = list.find((item) => item.id === el.dataset.qid);
      if (q) toggleOption(el.dataset.ch, el.dataset.kind, q, el.dataset.key);
    };
  });

  container.querySelectorAll('[data-action="grade-one"]').forEach((el) => {
    el.onclick = () => {
      const q = list.find((item) => item.id === el.dataset.qid);
      if (q) gradeOne(el.dataset.ch, el.dataset.kind, q);
    };
  });

  container.querySelectorAll('[data-note-key]').forEach((ta) => {
    ta.onchange = () => {
      saveQuestionNote(ta.dataset.noteKey, ta.value);
      showToast('复盘笔记已保存');
    };
  });
}

function openAnswerGridSheet(ch, list) {
  const buttons = list.map((q, i) => {
    const rec = app.progress.questions[qKey(ch.id, app.quizKind, q.id)];
    let cls = 'grid-num';
    if (i === app.quizIndex) cls += ' current';
    if (rec && rec.graded) cls += ' ' + rec.graded.status;
    else if (rec && rec.chosen && rec.chosen.length) cls += ' answered';
    return `<button class="${cls}" data-jump="${i}">${i + 1}</button>`;
  }).join('');

  openSheet('答题卡', `
    <div class="answer-grid">${buttons}</div>
    <div style="display:flex;gap:10px;">
      <button class="btn btn-primary btn-flex" id="sheetGradeAll">全部交卷</button>
      <button class="btn" id="sheetResetAll">重刷</button>
    </div>
  `, (body) => {
    body.querySelectorAll('[data-jump]').forEach((b) => {
      b.onclick = () => {
        app.quizIndex = Number(b.dataset.jump);
        closeSheet();
        renderQuizView();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
    body.querySelector('#sheetGradeAll').onclick = () => { closeSheet(); gradeCurrentKindAll(); };
    body.querySelector('#sheetResetAll').onclick = () => { closeSheet(); resetCurrentKindQuiz(); };
  });
}

// ---------- Study View (Kaodian & Flashcards) ----------
function buildKaodianBodyHtml(kd) {
  if (kd.bodyHtml) return kd.bodyHtml;
  let html = '';
  if (kd.points && kd.points.length) {
    html += kd.points.map((pt) => `<p>• ${renderClozeText(pt)}</p>`).join('');
  }
  if (kd.quoteText) {
    html += `
      <div class="box box-quote">
        ${kd.quoteTitle ? `<div class="box-title">📜 ${escapeHtml(kd.quoteTitle)}</div>` : ''}
        <p>${renderClozeText(kd.quoteText)}</p>
      </div>
    `;
  }
  if (kd.memoryTip) {
    html += `
      <div class="box box-memory">
        <div class="box-title">★ 速记口诀</div>
        <p>${renderClozeText(kd.memoryTip)}</p>
      </div>
    `;
  }
  return html || '<p style="color:var(--muted);">暂无详细内容</p>';
}

function renderStudyView() {
  const container = document.getElementById('view-study');
  const ch = getActiveChapter();
  if (!ch) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">📖</div><div class="empty-title">暂无章节</div></div>`;
    return;
  }

  const kds = ch.kaodian || [];
  const fcs = ch.flashcards || [];

  const segHtml = (kds.length && (fcs.length || ch.compareTable)) ? `
    <div class="segmented">
      <button class="seg-btn ${app.studySubTab === 'kaodian' ? 'active' : ''}" data-study-tab="kaodian">
        考点精讲 <span class="seg-count">${kds.length}</span>
      </button>
      <button class="seg-btn ${app.studySubTab === 'cards' ? 'active' : ''}" data-study-tab="cards">
        速记闪卡 <span class="seg-count">${fcs.length}</span>
      </button>
    </div>
  ` : '';

  if (app.studySubTab === 'cards' && !fcs.length && !ch.compareTable && kds.length) {
    app.studySubTab = 'kaodian';
  }
  if (app.studySubTab === 'kaodian' && !kds.length && (fcs.length || ch.compareTable)) {
    app.studySubTab = 'cards';
  }

  if (!kds.length && !fcs.length && !ch.compareTable) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📖</div>
        <div class="empty-title">这一章只有练习题</div>
        <p class="empty-sub">点击左下角「刷题」直接开始做题</p>
      </div>
    `;
    return;
  }

  if (app.studySubTab === 'kaodian') {
    const kw = app.studySearch.trim().toLowerCase();
    const filtered = kds.filter((k) => {
      if (!kw) return true;
      const hay = [k.code, k.title, k.module, ...(k.keywords || []), ...(k.points || []), k.bodyHtml || ''].join(' ').toLowerCase();
      return hay.includes(kw);
    });

    let lastModule = null;
    const cardsHtml = filtered.map((k) => {
      let modHtml = '';
      if (k.module && k.module !== lastModule) {
        lastModule = k.module;
        modHtml = `<div class="module-label">${escapeHtml(k.module)}</div>`;
      }
      const mKey = kdKey(ch.id, k.id);
      const isMastered = Boolean(app.progress.mastered[mKey] && app.progress.mastered[mKey].value);
      const isCollapsed = Boolean(app.collapsedKd[mKey]);
      return `
        ${modHtml}
        <article class="kd-card ${isCollapsed ? 'collapsed' : ''}" data-kd-card="${escapeHtml(mKey)}">
          <div class="kd-head" data-toggle-kd="${escapeHtml(mKey)}">
            <div class="kd-head-left">
              <span class="kd-code">${escapeHtml(k.code)}</span>
              <span class="kd-title">${escapeHtml(k.title)}</span>
            </div>
            <button class="kd-master-btn ${isMastered ? 'done' : ''}" data-master-kd="${escapeHtml(mKey)}">
              ${isMastered ? '✓ 已掌握' : '标记掌握'}
            </button>
          </div>
          <div class="kd-body">${buildKaodianBodyHtml(k)}</div>
        </article>
      `;
    }).join('');

    container.innerHTML = `
      ${segHtml}
      <input type="search" class="search-bar" id="studySearchInput" placeholder="搜索考点关键词..." value="${escapeHtml(app.studySearch)}" />
      ${cardsHtml || '<div class="empty-state"><div class="empty-title">没有匹配的考点</div></div>'}
    `;

    const searchInput = container.querySelector('#studySearchInput');
    searchInput.oninput = (e) => {
      app.studySearch = e.target.value;
      renderStudyView();
      const el = document.getElementById('studySearchInput');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    };

    container.querySelectorAll('[data-toggle-kd]').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest('[data-master-kd]')) return;
        const key = el.dataset.toggleKd;
        app.collapsedKd[key] = !app.collapsedKd[key];
        const card = container.querySelector(`[data-kd-card="${CSS.escape(key)}"]`);
        if (card) card.classList.toggle('collapsed', app.collapsedKd[key]);
      };
    });

    container.querySelectorAll('[data-master-kd]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const key = btn.dataset.masterKd;
        const cur = Boolean(app.progress.mastered[key] && app.progress.mastered[key].value);
        app.progress.mastered[key] = { value: !cur, updatedAt: Date.now() };
        await saveProgress(app.progress);
        btn.classList.toggle('done', !cur);
        btn.textContent = !cur ? '✓ 已掌握' : '标记掌握';
      };
    });
  } else {
    const fcHtml = fcs.map((fc) => `
      <div class="fc-card">
        <div class="fc-tag">${escapeHtml(fc.tag)}</div>
        <div class="fc-q">${escapeHtml(fc.q)}</div>
        <details class="fc-details">
          <summary>查看答案</summary>
          <div class="fc-a">${fc.aHtml ? fc.aHtml : renderClozeText(fc.a)}</div>
        </details>
      </div>
    `).join('');

    let cmpHtml = '';
    if (ch.compareTable && ch.compareTable.rows && ch.compareTable.rows.length) {
      const ths = (ch.compareTable.headers || []).map((h) => `<th>${escapeHtml(h)}</th>`).join('');
      const trs = ch.compareTable.rows.map((row) =>
        `<tr>${row.map((cell) => `<td>${/<[a-z]/i.test(cell) ? cell : escapeHtml(cell)}</td>`).join('')}</tr>`
      ).join('');
      cmpHtml = `
        <div class="module-label">${escapeHtml(ch.compareTable.title || '易混对比')}</div>
        <div class="kd-card" style="padding:10px 12px;">
          <div class="table-wrap" style="margin:0;">
            <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
          </div>
        </div>
      `;
    }

    container.innerHTML = segHtml + fcHtml + cmpHtml;
  }

  container.querySelectorAll('[data-study-tab]').forEach((btn) => {
    btn.onclick = () => {
      app.studySubTab = btn.dataset.studyTab;
      renderStudyView();
    };
  });
}

// ---------- Wrong Book View (Cross-chapter + Redo + Notes) ----------
function renderWrongView() {
  const container = document.getElementById('view-wrong');
  const allWrong = getWrongEntries();
  const byStatus = allWrong.filter((e) => (app.wrongStatus === 'solved' ? e.rec.solved : !e.rec.solved));

  // Chapter filter chips
  const chapterMap = new Map();
  byStatus.forEach((e) => chapterMap.set(e.chapterId, e.chapterTitle));
  if (app.wrongChapter !== 'all' && !chapterMap.has(app.wrongChapter)) {
    app.wrongChapter = 'all';
  }

  const chipsHtml = chapterMap.size > 1 ? `
    <div class="chip-row">
      <button class="chip ${app.wrongChapter === 'all' ? 'active' : ''}" data-wch="all">全部 (${byStatus.length})</button>
      ${Array.from(chapterMap.entries()).map(([cid, ctitle]) => {
        const cnt = byStatus.filter((e) => e.chapterId === cid).length;
        return `<button class="chip ${app.wrongChapter === cid ? 'active' : ''}" data-wch="${escapeHtml(cid)}">${escapeHtml(ctitle)} (${cnt})</button>`;
      }).join('')}
    </div>
  ` : '';

  const shown = app.wrongChapter === 'all' ? byStatus : byStatus.filter((e) => e.chapterId === app.wrongChapter);

  if (!shown.length) {
    container.innerHTML = `
      ${chipsHtml}
      <div class="empty-state">
        <div class="empty-icon">${app.wrongStatus === 'solved' ? '🗂️' : '🎉'}</div>
        <div class="empty-title">${app.wrongStatus === 'solved' ? '还没有已攻克的错题' : '当前没有待攻克的错题'}</div>
        <p class="empty-sub">${app.wrongStatus === 'solved' ? '在错题本里复盘掌握后，可标记为已攻克' : '刷题核对后，答错或漏选的题会自动汇总到这里'}</p>
      </div>
    `;
    return;
  }

  const cardsHtml = shown.map((entry) => {
    const { key, chapterTitle, kind, q, rec } = entry;
    const redo = app.wrongRedo[key] || { active: false, chosen: [], graded: null };
    const ansSet = new Set((q.answer || '').split(''));
    const lastChosen = (rec.chosen || []).join('') || '未选';

    const optsHtml = (q.options || []).map((optStr, i) => {
      const { key: oKey, text } = parseOptionParts(optStr, i);
      let cls = 'q-opt';
      if (redo.active) {
        if (redo.graded) {
          if (ansSet.has(oKey)) cls += ' correct-ans';
          else if (redo.chosen.includes(oKey)) cls += ' wrong-ans';
        } else if (redo.chosen.includes(oKey)) {
          cls += ' selected';
        }
      } else {
        // Static review view: highlight correct answer subtly when not redoing
        if (ansSet.has(oKey)) cls += ' correct-ans';
      }
      return `
        <div class="${cls}" ${redo.active ? `data-redo-opt="${escapeHtml(key)}" data-okey="${oKey}"` : 'style="cursor:default;"'}>
          <span class="q-opt-key">${oKey}</span>
          <span class="q-opt-text">${escapeHtml(text)}</span>
        </div>
      `;
    }).join('');

    let redoResHtml = '';
    if (redo.active && redo.graded) {
      const msg = redo.graded.status === 'ok'
        ? '✓ 重做全对！可以点下方标记已攻克'
        : `✕ 还是错了（正确答案 ${q.answer}）`;
      redoResHtml = `<div class="q-result-row ${redo.graded.status}"><span>${msg}</span></div>`;
    }

    return `
      <article class="q-card">
        <div class="q-head">
          <span class="pill pill-wrong">错 ${rec.wrongCount || 1} 次</span>
          <span class="pill ${q.type === 'multi' ? 'pill-multi' : 'pill-single'}">${q.type === 'multi' ? '多选' : '单选'}</span>
          <span class="pill pill-meta">${escapeHtml(chapterTitle)}</span>
          <span class="pill pill-meta">${kind === 'past' ? '真题' : '练习'} · 上次选 ${escapeHtml(lastChosen)}</span>
        </div>
        <div class="q-stem">${escapeHtml(q.stem)}</div>
        <div class="q-options">${optsHtml}</div>
        ${redoResHtml}
        <details class="q-explain" ${redo.active && !redo.graded ? '' : 'open'}>
          <summary>答案与解析</summary>
          <div class="q-explain-body">
            <strong>参考答案：${escapeHtml(q.answer)}</strong><br/>
            ${renderExplain(q.explain)}
          </div>
        </details>
        <div class="note-box">
          <textarea class="note-input" rows="2" placeholder="写下你的错因或复盘要点..." data-note-key="${escapeHtml(key)}">${escapeHtml(rec.note || '')}</textarea>
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
          ${redo.active
            ? `<button class="btn btn-sm btn-primary" data-redo-check="${escapeHtml(key)}">核对重做</button>
               <button class="btn btn-sm" data-redo-cancel="${escapeHtml(key)}">退出重做</button>`
            : `<button class="btn btn-sm btn-soft" data-redo-start="${escapeHtml(key)}">再做一遍</button>`
          }
          ${app.wrongStatus === 'active'
            ? `<button class="btn btn-sm btn-green" data-mark-solved="${escapeHtml(key)}">✓ 已攻克</button>`
            : `<button class="btn btn-sm" data-mark-unsolved="${escapeHtml(key)}">移回待攻克</button>`
          }
        </div>
      </article>
    `;
  }).join('');

  container.innerHTML = chipsHtml + cardsHtml;

  container.querySelectorAll('[data-wch]').forEach((chip) => {
    chip.onclick = () => { app.wrongChapter = chip.dataset.wch; renderWrongView(); };
  });

  container.querySelectorAll('[data-redo-start]').forEach((btn) => {
    btn.onclick = () => {
      app.wrongRedo[btn.dataset.redoStart] = { active: true, chosen: [], graded: null };
      renderWrongView();
    };
  });

  container.querySelectorAll('[data-redo-cancel]').forEach((btn) => {
    btn.onclick = () => {
      delete app.wrongRedo[btn.dataset.redoCancel];
      renderWrongView();
    };
  });

  container.querySelectorAll('[data-redo-opt]').forEach((el) => {
    el.onclick = () => {
      const key = el.dataset.redoOpt;
      const oKey = el.dataset.okey;
      const entry = shown.find((e) => e.key === key);
      if (!entry) return;
      const redo = app.wrongRedo[key] || { active: true, chosen: [], graded: null };
      redo.graded = null;
      if (entry.q.type === 'multi') {
        if (redo.chosen.includes(oKey)) redo.chosen = redo.chosen.filter((k) => k !== oKey);
        else redo.chosen.push(oKey);
        redo.chosen.sort();
      } else {
        redo.chosen = [oKey];
      }
      app.wrongRedo[key] = redo;
      renderWrongView();
    };
  });

  container.querySelectorAll('[data-redo-check]').forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.redoCheck;
      const entry = shown.find((e) => e.key === key);
      const redo = app.wrongRedo[key];
      if (!entry || !redo || !redo.chosen.length) {
        showToast('请先选择答案');
        return;
      }
      const res = scoreQuestion(entry.q, redo.chosen);
      redo.graded = res;
      if (res.status !== 'ok') {
        app.progress.questions[key] = {
          ...entry.rec,
          wrongCount: (entry.rec.wrongCount || 1) + 1,
          updatedAt: Date.now()
        };
        await saveProgress(app.progress);
      }
      renderWrongView();
    };
  });

  container.querySelectorAll('[data-mark-solved]').forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.markSolved;
      if (app.progress.questions[key]) {
        app.progress.questions[key] = { ...app.progress.questions[key], solved: true, updatedAt: Date.now() };
        delete app.wrongRedo[key];
        await saveProgress(app.progress);
        updateWrongBadge();
        renderTopbar();
        renderWrongView();
        showToast('已移入“已攻克”');
      }
    };
  });

  container.querySelectorAll('[data-mark-unsolved]').forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.markUnsolved;
      if (app.progress.questions[key]) {
        app.progress.questions[key] = { ...app.progress.questions[key], solved: false, updatedAt: Date.now() };
        await saveProgress(app.progress);
        updateWrongBadge();
        renderTopbar();
        renderWrongView();
        showToast('已移回待攻克');
      }
    };
  });

  container.querySelectorAll('[data-note-key]').forEach((ta) => {
    ta.onchange = () => {
      saveQuestionNote(ta.dataset.noteKey, ta.value);
      showToast('复盘笔记已保存');
    };
  });
}

// ---------- Library & Sync View ----------
function renderLibraryView() {
  const container = document.getElementById('view-library');
  const cfg = app.meta.syncConfig;
  const chapters = getVisibleChapters();

  const chapterItemsHtml = chapters.map((ch) => {
    const qCnt = (ch.practice?.length || 0) + (ch.past?.length || 0);
    const kCnt = ch.kaodian?.length || 0;
    const isCurrent = ch.id === app.meta.activeChapterId;
    return `
      <div class="chapter-item">
        <div class="chapter-item-info">
          <div class="chapter-item-title">${isCurrent ? '● ' : ''}${escapeHtml(ch.title)}</div>
          <div class="chapter-item-meta">${qCnt} 道题${kCnt ? ` · ${kCnt} 个考点` : ''}</div>
        </div>
        <div class="chapter-item-actions">
          <button class="btn btn-sm" data-export-ch="${escapeHtml(ch.id)}">导出</button>
          ${!ch.builtIn ? `<button class="btn btn-sm btn-danger-soft" data-del-ch="${escapeHtml(ch.id)}">删除</button>` : ''}
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <!-- Card 1: Cloud Sync -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">云端同步</h2>
        <span class="status-badge">
          <span class="status-dot ${cfg ? 'online' : ''}"></span>
          ${cfg ? `${escapeHtml(cfg.repo)} (${escapeHtml(cfg.branch || 'main')})` : '未绑定'}
        </span>
      </div>

      ${cfg ? `
        <button class="btn btn-primary btn-block" id="btnSyncNow" ${app.syncing ? 'disabled' : ''}>
          ${app.syncing ? '正在同步...' : '☁️ 同步'}
        </button>
        <p class="helper-note">
          上次同步：${escapeHtml(formatSyncTime(app.meta.lastSyncedAt))}。平时做题会自动存在手机里，断网也能刷；点“同步”可把错题、笔记和新题库双向备份到云端。
        </p>
      ` : `
        <div class="bind-row">
          <input type="text" class="text-input" id="quickBindInput" placeholder="粘贴对方发给你的绑定口令..." />
          <button class="btn btn-primary" id="btnQuickBind">绑定</button>
        </div>
        <p class="helper-note">
          粘贴一次绑定口令就能开启云端同步，之后点“同步”即可备份错题、复盘笔记和你自己导入的新章节。
        </p>
      `}

      <div style="margin-top:8px;">
        <button class="link-btn" id="btnOpenSyncConfig">
          ${cfg ? '管理同步配置 / 生成绑定口令 ▸' : '我是管理员，手动配置或生成口令 ▸'}
        </button>
      </div>
    </div>

    <!-- Card 2: Add New Chapters / Questions -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">添加新题库</h2>
      </div>
      <div class="action-list">
        <button class="action-row-btn" id="btnCopyPrompt">
          <span class="action-row-left"><span>📋</span><span>复制 AI 制题提示词</span></span>
          <span class="action-row-arrow">复制</span>
        </button>
        <button class="action-row-btn" id="btnOpenPasteImport">
          <span class="action-row-left"><span>✨</span><span>粘贴 AI 回复导入新章节</span></span>
          <span class="action-row-arrow">▸</span>
        </button>
        <button class="action-row-btn" id="btnPickChapterFile">
          <span class="action-row-left"><span>📂</span><span>从手机文件导入 (.json / .html)</span></span>
          <span class="action-row-arrow">▸</span>
        </button>
        <button class="action-row-btn" id="btnOpenAddQuestion">
          <span class="action-row-left"><span>✏️</span><span>手动添加一道新题</span></span>
          <span class="action-row-arrow">▸</span>
        </button>
      </div>
      <p class="helper-note">
        用法：先点“复制 AI 制题提示词”，把教材或试卷连同提示词发给任意 AI（豆包、DeepSeek、Kimi 等），再把 AI 回复的内容粘贴进来就能直接刷题，最后点上方“同步”备份。
      </p>
    </div>

    <!-- Card 3: Chapter List -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">已有章节 (${chapters.length})</h2>
      </div>
      <div>${chapterItemsHtml}</div>
    </div>

    <!-- Card 4: Local File Backup -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">手机本地备份</h2>
      </div>
      <div class="backup-row">
        <button class="btn btn-sm btn-flex" id="btnExportBackup">导出备份文件</button>
        <button class="btn btn-sm btn-flex" id="btnImportBackup">恢复备份</button>
      </div>
      <p class="helper-note">不联网时也可把所有章节和错题保存成一个文件存到手机「文件」App。</p>
    </div>
  `;

  // Bind Sync actions
  const syncBtn = container.querySelector('#btnSyncNow');
  if (syncBtn) syncBtn.onclick = handleSyncNow;

  const quickBindBtn = container.querySelector('#btnQuickBind');
  if (quickBindBtn) {
    quickBindBtn.onclick = async () => {
      const raw = container.querySelector('#quickBindInput').value;
      try {
        const parsed = decodeBindingCode(raw);
        app.meta.syncConfig = parsed;
        await saveMeta(app.meta);
        showToast('绑定成功，正在首次同步...');
        renderLibraryView();
        await handleSyncNow();
      } catch (err) {
        showToast(err.message || '口令无效');
      }
    };
  }

  container.querySelector('#btnOpenSyncConfig').onclick = openSyncConfigSheet;

  // Bind Import actions
  container.querySelector('#btnCopyPrompt').onclick = async () => {
    const ok = await copyText(AI_CHAPTER_PROMPT);
    showToast(ok ? '已复制提示词，发给 AI 即可' : '复制失败，请手动长按复制');
  };

  container.querySelector('#btnOpenPasteImport').onclick = openPasteImportSheet;
  container.querySelector('#btnPickChapterFile').onclick = () => document.getElementById('chapterFileInput').click();
  container.querySelector('#btnOpenAddQuestion').onclick = openAddQuestionSheet;

  // Bind Chapter export/delete
  container.querySelectorAll('[data-export-ch]').forEach((btn) => {
    btn.onclick = () => {
      const ch = app.chapters[btn.dataset.exportCh];
      if (!ch) return;
      downloadJson(ch, `${ch.title || ch.id}.json`);
    };
  });

  container.querySelectorAll('[data-del-ch]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.delCh;
      const ch = app.chapters[id];
      if (!ch || !confirm(`确定删除「${ch.title}」吗？`)) return;
      app.chapters[id] = { ...ch, deleted: true, updatedAt: Date.now() };
      await saveChapters(app.chapters);
      render();
      showToast('已删除章节');
    };
  });

  // Local backup
  container.querySelector('#btnExportBackup').onclick = () => {
    const payload = {
      exportedAt: Date.now(),
      chapters: app.chapters,
      progress: app.progress
    };
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadJson(payload, `刷题笔记备份_${dateStr}.json`);
    showToast('已导出备份文件');
  };

  container.querySelector('#btnImportBackup').onclick = () => document.getElementById('backupFileInput').click();
}

function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Cloud Sync Handler ----------
async function handleSyncNow() {
  if (app.syncing) return;
  if (!app.meta.syncConfig) {
    showToast('请先绑定同步口令');
    return;
  }
  app.syncing = true;
  renderLibraryView();
  try {
    const res = await syncWithGitHub(app.meta.syncConfig, app.chapters, app.progress);
    app.chapters = res.chapters;
    app.progress = res.progress;
    app.meta.lastSyncedAt = res.syncedAt;
    await Promise.all([
      saveChapters(app.chapters),
      saveProgress(app.progress),
      saveMeta(app.meta)
    ]);
    updateWrongBadge();
    const chCount = getVisibleChapters().length;
    const wCount = getWrongEntries().filter((e) => !e.rec.solved).length;
    showToast(`同步完成 · ${chCount} 个章节，${wCount} 道待攻克错题`);
  } catch (err) {
    showToast(err.message || '同步失败，请稍后重试');
  } finally {
    app.syncing = false;
    render();
  }
}

// ---------- Sheets: Chapter Picker, Paste Import, Add Question, Sync Config ----------
function openChapterPickerSheet() {
  const chapters = getVisibleChapters();
  const listHtml = chapters.map((ch) => {
    const active = ch.id === app.meta.activeChapterId;
    const qCnt = (ch.practice?.length || 0) + (ch.past?.length || 0);
    return `
      <button class="action-row-btn" style="margin-bottom:8px;${active ? 'border-color:var(--primary);background:var(--primary-soft);' : ''}" data-pick-ch="${escapeHtml(ch.id)}">
        <span class="action-row-left">
          <span>${active ? '✓' : '○'}</span>
          <span>${escapeHtml(ch.title)}</span>
        </span>
        <span class="action-row-arrow">${qCnt} 题</span>
      </button>
    `;
  }).join('');

  openSheet('切换章节', listHtml || '<p>暂无章节</p>', (body) => {
    body.querySelectorAll('[data-pick-ch]').forEach((btn) => {
      btn.onclick = async () => {
        app.meta.activeChapterId = btn.dataset.pickCh;
        app.quizIndex = 0;
        await saveMeta(app.meta);
        closeSheet();
        render();
      };
    });
  });
}

function openPasteImportSheet() {
  openSheet('粘贴导入新章节', `
    <div class="field">
      <textarea class="text-area" id="pasteImportArea" placeholder="把 AI 回复的整段内容直接粘贴到这里即可，不需要手动删前后文字..."></textarea>
    </div>
    <div id="importPreviewBox"></div>
    <div style="display:flex;gap:10px;">
      <button class="btn btn-flex" id="btnCheckPaste">识别内容</button>
      <button class="btn btn-primary btn-flex" id="btnConfirmImport" disabled>确认导入</button>
    </div>
    <p class="helper-note">导入后会自动保存在本地；如果已绑定同步，回到页面点一下“同步”即可备份到云端。</p>
  `, (body) => {
    let parsedChapter = null;
    const area = body.querySelector('#pasteImportArea');
    const preview = body.querySelector('#importPreviewBox');
    const confirmBtn = body.querySelector('#btnConfirmImport');

    const tryParse = () => {
      try {
        parsedChapter = parseChapterFromText(area.value);
        const pCnt = parsedChapter.practice.length;
        const rCnt = parsedChapter.past.length;
        const kCnt = parsedChapter.kaodian.length;
        const fCnt = parsedChapter.flashcards.length;
        preview.innerHTML = `<div class="import-preview">
          已识别：<strong>${escapeHtml(parsedChapter.title)}</strong><br/>
          练习 ${pCnt} 题 · 真题 ${rCnt} 题 · 考点 ${kCnt} 个 · 闪卡 ${fCnt} 张
        </div>`;
        confirmBtn.disabled = false;
      } catch (err) {
        parsedChapter = null;
        preview.innerHTML = `<div class="import-error">${escapeHtml(err.message)}</div>`;
        confirmBtn.disabled = true;
      }
    };

    body.querySelector('#btnCheckPaste').onclick = tryParse;
    area.onpaste = () => setTimeout(tryParse, 60);

    confirmBtn.onclick = async () => {
      if (!parsedChapter) return;
      app.chapters[parsedChapter.id] = parsedChapter;
      app.meta.activeChapterId = parsedChapter.id;
      app.quizIndex = 0;
      await Promise.all([saveChapters(app.chapters), saveMeta(app.meta)]);
      closeSheet();
      app.activeTab = 'quiz';
      render();
      showToast(`已导入「${parsedChapter.title}」`);
    };
  });
}

function openAddQuestionSheet() {
  const chapters = getVisibleChapters();
  const chOpts = chapters.map((c) =>
    `<option value="${escapeHtml(c.id)}" ${c.id === app.meta.activeChapterId ? 'selected' : ''}>${escapeHtml(c.title)}</option>`
  ).join('');

  openSheet('手动添加一道题', `
    <div class="field">
      <label class="field-label">放入章节</label>
      <select class="select-input" id="aqChapter">${chOpts}</select>
    </div>
    <div class="field" style="display:flex;gap:10px;">
      <div style="flex:1;">
        <label class="field-label">分类</label>
        <select class="select-input" id="aqKind">
          <option value="practice">巩固练习</option>
          <option value="past">历年真题</option>
        </select>
      </div>
      <div style="flex:1;">
        <label class="field-label">正确答案（如 C 或 ABE）</label>
        <input type="text" class="text-input" id="aqAnswer" placeholder="如 C 或 ABE" />
      </div>
    </div>
    <div class="field">
      <label class="field-label">题干</label>
      <textarea class="text-area" style="min-height:70px;" id="aqStem" placeholder="输入题目内容..."></textarea>
    </div>
    <div class="field">
      <label class="field-label">选项（每行一个选项）</label>
      <textarea class="text-area" style="min-height:95px;" id="aqOpts" placeholder="A. 选项一&#10;B. 选项二&#10;C. 选项三&#10;D. 选项四"></textarea>
    </div>
    <div class="field">
      <label class="field-label">答案解析（选填）</label>
      <textarea class="text-area" style="min-height:70px;" id="aqExplain" placeholder="写出解析或易错点..."></textarea>
    </div>
    <button class="btn btn-primary btn-block" id="btnSaveManualQ">保存这道题</button>
  `, (body) => {
    body.querySelector('#btnSaveManualQ').onclick = async () => {
      const cid = body.querySelector('#aqChapter').value;
      const kind = body.querySelector('#aqKind').value;
      const stem = body.querySelector('#aqStem').value.trim();
      const rawOpts = body.querySelector('#aqOpts').value.split('\n').map((s) => s.trim()).filter(Boolean);
      const ans = body.querySelector('#aqAnswer').value.toUpperCase().replace(/[^A-F]/g, '').split('').sort().join('');
      const explain = body.querySelector('#aqExplain').value.trim();

      if (!stem || rawOpts.length < 2 || !ans) {
        showToast('请填完整题干、至少2个选项和正确答案');
        return;
      }

      const ch = app.chapters[cid];
      if (!ch) return;
      const targetList = kind === 'past' ? (ch.past = ch.past || []) : (ch.practice = ch.practice || []);
      const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      const options = rawOpts.map((o, i) => (/^[A-F][.、．\s]/i.test(o) ? o : `${letters[i]}. ${o}`));
      targetList.push({
        id: 'm_' + Date.now().toString(36),
        label: `自录 ${targetList.length + 1}`,
        type: ans.length > 1 ? 'multi' : 'single',
        meta: '手动添加',
        stem,
        options,
        answer: ans,
        explain
      });
      ch.updatedAt = Date.now();
      await saveChapters(app.chapters);
      closeSheet();
      render();
      showToast('已添加到题库');
    };
  });
}

function openSyncConfigSheet() {
  const cfg = app.meta.syncConfig || { owner: 'Doria-7', repo: 'study-notes-data', branch: 'main', token: '' };
  openSheet('同步设置', `
    <div class="field">
      <label class="field-label">粘贴绑定口令（对方发给你的话直接贴这里）</label>
      <div class="bind-row" style="margin-top:0;">
        <input type="text" class="text-input" id="scBindCode" placeholder="STUDY1-..." />
        <button class="btn btn-sm btn-primary" id="scApplyBind">绑定</button>
      </div>
    </div>

    <div class="divider-line"></div>

    <div class="field">
      <label class="field-label">GitHub 用户名</label>
      <input type="text" class="text-input" id="scOwner" value="${escapeHtml(cfg.owner)}" placeholder="例如 yourname" />
    </div>
    <div class="field" style="display:flex;gap:10px;">
      <div style="flex:2;">
        <label class="field-label">数据仓库名（建议用私有仓库）</label>
        <input type="text" class="text-input" id="scRepo" value="${escapeHtml(cfg.repo)}" placeholder="例如 study-sync-data" />
      </div>
      <div style="flex:1;">
        <label class="field-label">分支</label>
        <input type="text" class="text-input" id="scBranch" value="${escapeHtml(cfg.branch || 'main')}" />
      </div>
    </div>
    <div class="field">
      <label class="field-label">细粒度令牌（仅勾选数据仓库读写）</label>
      <input type="password" class="text-input" id="scToken" value="${escapeHtml(cfg.token)}" placeholder="github_pat_..." />
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
      <button class="btn btn-primary btn-flex" id="scSaveBtn">保存并验证</button>
      <button class="btn btn-soft btn-flex" id="scGenCodeBtn">生成口令发给别人</button>
    </div>
    ${app.meta.syncConfig ? `
      <div style="margin-top:10px;">
        <button class="btn btn-sm btn-danger-soft btn-block" id="scUnbindBtn">解除当前绑定</button>
      </div>
    ` : ''}
    <p class="helper-note">
      令牌只保存在手机本地，不会上传到公开代码。点“生成口令发给别人”会把上面信息打包成一行口令，发到对方微信，对方粘贴一次即可使用同步。
    </p>
  `, (body) => {
    const readForm = () => ({
      owner: body.querySelector('#scOwner').value.trim(),
      repo: body.querySelector('#scRepo').value.trim(),
      branch: body.querySelector('#scBranch').value.trim() || 'main',
      token: body.querySelector('#scToken').value.trim()
    });

    body.querySelector('#scApplyBind').onclick = async () => {
      try {
        const parsed = decodeBindingCode(body.querySelector('#scBindCode').value);
        app.meta.syncConfig = parsed;
        await saveMeta(app.meta);
        closeSheet();
        renderLibraryView();
        showToast('绑定成功');
      } catch (err) {
        showToast(err.message);
      }
    };

    body.querySelector('#scSaveBtn').onclick = async () => {
      const form = readForm();
      if (!form.owner || !form.repo || !form.token) {
        showToast('请填完整用户名、仓库名和令牌');
        return;
      }
      try {
        await verifyGitHubConfig(form);
        app.meta.syncConfig = form;
        await saveMeta(app.meta);
        closeSheet();
        renderLibraryView();
        showToast('验证通过，已保存同步设置');
      } catch (err) {
        showToast(err.message || '验证失败');
      }
    };

    body.querySelector('#scGenCodeBtn').onclick = async () => {
      try {
        const code = encodeBindingCode(readForm());
        const ok = await copyText(code);
        showToast(ok ? '已复制绑定口令，直接发给她即可' : '生成成功，请手动复制');
        if (!ok) prompt('请复制以下绑定口令：', code);
      } catch (err) {
        showToast(err.message);
      }
    };

    const unbind = body.querySelector('#scUnbindBtn');
    if (unbind) {
      unbind.onclick = async () => {
        if (!confirm('确定解除同步绑定吗？（本地题库和错题不会删除）')) return;
        app.meta.syncConfig = null;
        await saveMeta(app.meta);
        closeSheet();
        renderLibraryView();
        showToast('已解除绑定');
      };
    }
  });
}

// ---------- File Inputs ----------
function setupFileInputs() {
  document.getElementById('chapterFileInput').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const ch = parseChapterFromText(text);
      app.chapters[ch.id] = ch;
      app.meta.activeChapterId = ch.id;
      app.quizIndex = 0;
      await Promise.all([saveChapters(app.chapters), saveMeta(app.meta)]);
      app.activeTab = 'quiz';
      render();
      showToast(`已导入「${ch.title}」`);
    } catch (err) {
      showToast(err.message || '文件解析失败');
    }
  };

  document.getElementById('backupFileInput').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.chapters) {
        for (const [id, ch] of Object.entries(data.chapters)) {
          app.chapters[id] = ch.deleted ? ch : normalizeChapterData(ch);
        }
        await saveChapters(app.chapters);
      }
      if (data.progress) {
        app.progress = {
          questions: { ...(app.progress.questions || {}), ...(data.progress.questions || {}) },
          mastered: { ...(app.progress.mastered || {}), ...(data.progress.mastered || {}) }
        };
        await saveProgress(app.progress);
      }
      render();
      showToast('备份已恢复');
    } catch {
      showToast('备份文件格式无效');
    }
  };
}

// ---------- Main Render ----------
function render() {
  document.querySelectorAll('.tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === app.activeTab);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === 'view-' + app.activeTab);
  });

  const bottomBar = document.getElementById('quizBottomBar');
  const pageContent = document.getElementById('pageContent');
  if (app.activeTab !== 'quiz') {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
  }

  renderTopbar();
  updateWrongBadge();

  if (app.activeTab === 'quiz') renderQuizView();
  else if (app.activeTab === 'study') renderStudyView();
  else if (app.activeTab === 'wrong') renderWrongView();
  else if (app.activeTab === 'library') renderLibraryView();
}

// ---------- Legacy Inline Mini-Quiz Support (for Chapter 1 Kaodian) ----------
window.selectMiniOpt = function (tqId, key, isMulti) {
  const box = document.getElementById(tqId);
  if (!box) return;
  const opts = box.querySelectorAll('.mini-opt');
  if (!isMulti) opts.forEach((o) => o.classList.toggle('selected', o.dataset.key === key));
  else opts.forEach((o) => { if (o.dataset.key === key) o.classList.toggle('selected'); });
};

window.checkMiniQ = function (tqId, ans) {
  const box = document.getElementById(tqId);
  if (!box) return;
  const chosen = Array.from(box.querySelectorAll('.mini-opt.selected')).map((o) => o.dataset.key).sort().join('');
  const statusEl = document.getElementById(tqId + '_status');
  if (!chosen) {
    if (statusEl) { statusEl.textContent = '请先选择选项'; statusEl.style.color = 'var(--amber)'; }
    return;
  }
  const ansSet = new Set(ans.split(''));
  box.querySelectorAll('.mini-opt').forEach((o) => {
    o.classList.remove('correct', 'wrong');
    if (ansSet.has(o.dataset.key)) o.classList.add('correct');
    else if (o.classList.contains('selected')) o.classList.add('wrong');
  });
  if (statusEl) {
    if (chosen === ans) {
      statusEl.textContent = '✓ 回答正确';
      statusEl.style.color = 'var(--green)';
    } else {
      statusEl.textContent = `✕ 你选了 ${chosen}，正确：${ans}`;
      statusEl.style.color = 'var(--red)';
    }
  }
  const det = document.getElementById(tqId + '_exp');
  if (det) det.open = true;
};

window.resetMiniQ = function (tqId) {
  const box = document.getElementById(tqId);
  if (!box) return;
  box.querySelectorAll('.mini-opt').forEach((o) => o.classList.remove('selected', 'correct', 'wrong'));
  const statusEl = document.getElementById(tqId + '_status');
  if (statusEl) statusEl.textContent = '';
  const det = document.getElementById(tqId + '_exp');
  if (det) det.open = false;
};

// ---------- Boot ----------
async function init() {
  await requestPersistentStorage();
  const local = await loadAllLocalState();
  app.chapters = local.chapters;
  app.progress = local.progress;
  app.meta = local.meta;

  applyTheme();
  await ensureBuiltInChapters();

  // Tab switching
  document.querySelectorAll('.tab-item').forEach((btn) => {
    btn.onclick = () => {
      app.activeTab = btn.dataset.tab;
      render();
      window.scrollTo({ top: 0 });
    };
  });

  // Sheet close
  document.getElementById('sheetCloseBtn').onclick = closeSheet;
  document.getElementById('sheetBackdrop').onclick = (e) => {
    if (e.target.id === 'sheetBackdrop') closeSheet();
  };

  // Cloze tap reveal
  document.addEventListener('click', (e) => {
    if (e.target.classList && e.target.classList.contains('cloze') && document.body.classList.contains('blur-mode')) {
      e.target.classList.toggle('revealed');
    }
  });

  setupFileInputs();
  render();

  // Register Service Worker for offline PWA
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
