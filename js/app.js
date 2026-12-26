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
  GEMINI_DAILY_PROMPT,
  SUBJECT_ORDER,
  normalizeSubject,
  getSubjectCodePrefix,
  parseChapterFromText,
  normalizeChapterData,
  resolveUniqueChapterId,
  mergeIntoExistingChapter
} from './importer.js';

// ---------- Global App State ----------
const app = {
  chapters: {},
  progress: { questions: {}, mastered: {} },
  meta: {
    activeChapterId: 'fg_ch1',
    theme: 'light',
    quizMode: 'single',
    wrongMode: 'list',
    studyFontSize: 'sm',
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
  wrongSubject: 'all',
  wrongChapter: 'all',
  wrongIndex: 0,
  wrongExpandAll: false,
  wrongNoteOpen: {},     // { [qKey]: true }
  wrongRedo: {},         // { [qKey]: { active: bool, chosen: [], graded: null } }
  librarySubject: 'all',
  pickerSubject: 'all',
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
  if (/<(strong|br|p|div|ul|li|span)\b/i.test(explain)) {
    return explain;
  }
  let html = renderClozeText(explain);
  // Highlight standard 3-section headers
  html = html.replace(/【(本题考查|逐项解析|关联拓展)】/g, '<span class="exp-sec-tag">【$1】</span>');
  // Highlight per-option verdicts (e.g., "• C 对：" / "• A/B 错（...）：")
  html = html.replace(
    /(^|<br\/>)(\s*[•·\-]?\s*)([A-F](?:[、/,，和与]?[A-F])*\s*对(?:（[^）]{0,24}）|\([^)]{0,24}\))?[：:])/g,
    '$1$2<strong class="exp-ok">$3</strong>'
  );
  html = html.replace(
    /(^|<br\/>)(\s*[•·\-]?\s*)([A-F](?:[、/,，和与]?[A-F])*\s*错(?:（[^）]{0,24}）|\([^)]{0,24}\))?[：:])/g,
    '$1$2<strong class="exp-bad">$3</strong>'
  );
  return html;
}

function getChapterSubject(ch) {
  if (!ch) return '法规';
  return normalizeSubject(ch.subject, `${ch.chapter || ''} ${ch.title || ''}`);
}

function getSubjectRank(subj) {
  const idx = SUBJECT_ORDER.indexOf(subj);
  return idx === -1 ? SUBJECT_ORDER.length : idx;
}

function getSubjectBadgeClass(subj) {
  if (subj === '法规') return 'subj-fg';
  if (subj === '合同') return 'subj-ht';
  if (subj === '目标控制') return 'subj-mb';
  if (subj === '案例') return 'subj-al';
  return 'subj-other';
}

function getDistinctSubjects(chapters) {
  const set = new Set();
  (chapters || []).forEach((ch) => set.add(getChapterSubject(ch)));
  return Array.from(set).sort((a, b) => {
    const ra = getSubjectRank(a);
    const rb = getSubjectRank(b);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b, 'zh-CN');
  });
}

function getCompareTables(ch) {
  if (!ch) return [];
  if (Array.isArray(ch.compareTables) && ch.compareTables.length) {
    return ch.compareTables.filter((t) => t && Array.isArray(t.rows) && t.rows.length);
  }
  if (ch.compareTable && Array.isArray(ch.compareTable.rows) && ch.compareTable.rows.length) {
    return [ch.compareTable];
  }
  return [];
}

function getKaodianTables(kd) {
  if (!kd) return [];
  const out = [];
  if (Array.isArray(kd.tables)) {
    kd.tables.forEach((t) => { if (t && Array.isArray(t.rows) && t.rows.length) out.push(t); });
  }
  if (!out.length && kd.table && Array.isArray(kd.table.rows) && kd.table.rows.length) {
    out.push(kd.table);
  }
  return out;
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

function getChapterDisplay(ch) {
  if (!ch) return { dayNum: null, dayBadge: '', subject: '法规', chapterName: '', displayTitle: '选择任务', fullLabel: '选择任务' };
  const dayNum = typeof ch.day === 'number' && ch.day > 0 ? ch.day : null;
  const dayBadge = ch.dayLabel || (dayNum ? `Day ${dayNum}` : '');
  const subject = getChapterSubject(ch);
  const displayTitle = ch.title || ch.chapter || '未命名';
  const chapterName = ch.chapter || displayTitle;
  const fullLabel = dayBadge ? `${dayBadge} · ${displayTitle}` : displayTitle;
  return { dayNum, dayBadge, subject, chapterName, displayTitle, fullLabel };
}

function getChapterStats(ch) {
  const pList = ch.practice || [];
  const rList = ch.past || [];
  const totalQ = pList.length + rList.length;
  let gradedQ = 0;
  let wrongQ = 0;
  const checkList = (kind, list) => {
    for (const q of list) {
      const rec = app.progress.questions[qKey(ch.id, kind, q.id)];
      if (rec) {
        if (rec.graded) gradedQ++;
        if (rec.wrong && !rec.solved) wrongQ++;
      }
    }
  };
  checkList('practice', pList);
  checkList('past', rList);

  const kds = ch.kaodian || [];
  let masteredKd = 0;
  for (const k of kds) {
    const m = app.progress.mastered[kdKey(ch.id, k.id)];
    if (m && m.value) masteredKd++;
  }
  return { totalQ, gradedQ, wrongQ, totalKd: kds.length, masteredKd };
}

function getVisibleChapters() {
  return Object.values(app.chapters)
    .filter((ch) => ch && !ch.deleted)
    .sort((a, b) => {
      const sa = getChapterSubject(a);
      const sb = getChapterSubject(b);
      const ra = getSubjectRank(sa);
      const rb = getSubjectRank(sb);
      if (ra !== rb) return ra - rb;
      if (sa !== sb) return sa.localeCompare(sb, 'zh-CN');
      const aHasDay = typeof a.day === 'number' && a.day > 0;
      const bHasDay = typeof b.day === 'number' && b.day > 0;
      if (aHasDay && bHasDay) {
        if (a.day !== b.day) return a.day - b.day;
        return (a.updatedAt || 0) - (b.updatedAt || 0);
      }
      if (aHasDay && !bHasDay) return -1;
      if (!aHasDay && bHasDay) return 1;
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
    const disp = getChapterDisplay(ch);
    entries.push({
      key,
      chapterId,
      chapterSubject: disp.subject,
      chapterDay: disp.dayNum,
      chapterDayBadge: disp.dayBadge,
      chapterTitle: disp.fullLabel,
      chapterShortTitle: disp.displayTitle,
      kind,
      q,
      rec
    });
  }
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
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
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
  const disp = getChapterDisplay(ch);
  const pickerInner = disp.dayBadge
    ? `<span class="day-badge" style="font-size:11px;padding:1px 6px;">${escapeHtml(disp.dayBadge)}</span><span class="ch-name">${escapeHtml(disp.displayTitle)}</span>`
    : `<span class="ch-name">${escapeHtml(disp.displayTitle)}</span>`;

  if (app.activeTab === 'quiz') {
    const isSingle = app.meta.quizMode !== 'list';
    bar.innerHTML = `
      <button class="chapter-picker-btn" id="btnPickChapter">
        ${pickerInner}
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
        ${pickerInner}
        <span class="ch-chevron">▾</span>
      </button>
      <div class="topbar-actions">
        <button class="icon-pill-btn ${app.blurMode ? 'active' : ''}" id="btnToggleBlur">
          ${app.blurMode ? '👁️ 遮罩开' : '🙈 遮罩'}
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
    const isSingle = app.meta.wrongMode === 'single';
    bar.innerHTML = `
      <h1 class="topbar-title">错题本 ${activeCount ? `(${activeCount})` : ''}</h1>
      <div class="topbar-actions">
        <button class="icon-pill-btn" id="btnToggleWrongMode">${isSingle ? '列表' : '逐题'}</button>
        <button class="icon-pill-btn ${app.wrongStatus === 'active' ? 'active' : ''}" id="btnWrongActive">待攻克</button>
        <button class="icon-pill-btn ${app.wrongStatus === 'solved' ? 'active' : ''}" id="btnWrongSolved">已攻克</button>
      </div>
    `;
    bar.querySelector('#btnToggleWrongMode').onclick = async () => {
      app.meta.wrongMode = isSingle ? 'list' : 'single';
      app.wrongIndex = 0;
      await saveMeta(app.meta);
      render();
    };
    bar.querySelector('#btnWrongActive').onclick = () => { app.wrongStatus = 'active'; app.wrongIndex = 0; render(); };
    bar.querySelector('#btnWrongSolved').onclick = () => { app.wrongStatus = 'solved'; app.wrongIndex = 0; render(); };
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
function buildDailyGoalHtml(ch) {
  if (!ch || !ch.dailyGoal) return '';
  const disp = getChapterDisplay(ch);
  const prefix = disp.dayBadge ? `${disp.dayBadge} 任务目标` : '学习目标';
  const chExtra = ch.chapter && ch.chapter !== ch.title ? ` · ${ch.chapter}` : '';
  return `<div class="daily-goal-card"><strong>${escapeHtml(prefix)}${escapeHtml(chExtra)}：</strong>${escapeHtml(ch.dailyGoal)}</div>`;
}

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
        ${q.meta ? `<span class="pill ${/待核/.test(q.meta) ? 'pill-verify' : 'pill-meta'}">${/待核/.test(q.meta) ? '⚠ ' : ''}${escapeHtml(q.meta)}</span>` : ''}
      </div>
      <div class="q-stem">${escapeHtml(q.stem)}</div>
      <div class="q-options">${optionsHtml}</div>
      ${listFooter}
      ${resultHtml}
      <details class="q-explain" ${graded ? 'open' : ''}>
        <summary>查看参考答案与解析</summary>
        <div class="q-explain-body">
          <strong>参考答案：${escapeHtml(q.answer || '待补充')}</strong><br/>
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
        <div class="empty-title">还没有学习任务</div>
        <p class="empty-sub">去右下角「题库」一键粘贴 Gemini 今日任务吧</p>
      </div>
    `;
    return;
  }

  const pList = ch.practice || [];
  const rList = ch.past || [];
  const list = getActiveQuizList(ch);

  if (app.quizIndex >= list.length) app.quizIndex = Math.max(0, list.length - 1);

  const goalHtml = buildDailyGoalHtml(ch);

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
    container.innerHTML = `${goalHtml}${segHtml}
      <div class="empty-state">
        <div class="empty-icon">✍️</div>
        <div class="empty-title">这一天暂无题目</div>
        <p class="empty-sub">去「考点」复习，或在「题库」导入/加题</p>
      </div>
    `;
    bindQuizEvents(container, ch, list);
    return;
  }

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
    container.innerHTML = goalHtml + segHtml + scoreStripHtml + progressHtml + buildQuestionCardHtml(ch, app.quizKind, q, app.quizIndex, list.length, true);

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
    container.innerHTML = goalHtml + segHtml + scoreStripHtml + cardsHtml + extraHtml;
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

// ---------- Study View (Restored Original Kaodian & Flashcards) ----------
function buildMiniQuizBoxHtml(tqId, mq) {
  const isMulti = mq.type === 'multi';
  const optsHtml = (mq.options || []).map((optStr, i) => {
    const { key } = parseOptionParts(optStr, i);
    return `<li class="mini-opt" data-key="${key}" onclick="selectMiniOpt('${tqId}', '${key}', ${isMulti})"><span>${escapeHtml(optStr)}</span></li>`;
  }).join('');
  return `
    <div class="box box-teach" id="${tqId}">
      <div class="box-title">💡 ${escapeHtml(mq.title || (isMulti ? '以题促学（多选）' : '以题促学（单选）'))}</div>
      <p style="font-weight:600;">${escapeHtml(mq.stem)}</p>
      <ul class="mini-opts">${optsHtml}</ul>
      <div class="mini-actions">
        <button class="btn btn-primary" onclick="checkMiniQ('${tqId}', '${escapeHtml(mq.answer)}')">核对答案</button>
        <button class="btn" onclick="resetMiniQ('${tqId}')">重选</button>
        <span class="mini-status" id="${tqId}_status" style="font-size:13px;font-weight:700;"></span>
      </div>
      <details class="ans-details" id="${tqId}_exp">
        <summary>查看参考答案与破题点拨</summary>
        <div class="ans-body"><strong>参考答案：${escapeHtml(mq.answer)}</strong><br/>${renderExplain(mq.explain)}</div>
      </details>
    </div>
  `;
}

function buildStructuredTableHtml(tbl, showInlineTitle = false) {
  if (!tbl || !Array.isArray(tbl.rows) || !tbl.rows.length) return '';
  const ths = (tbl.headers || []).map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const trs = tbl.rows
    .map((row) => `<tr>${row.map((cell) => `<td>${/<[a-z]/i.test(cell) ? cell : renderClozeText(cell)}</td>`).join('')}</tr>`)
    .join('');
  const titleHtml = showInlineTitle && tbl.title
    ? `<div class="kd-table-title">📊 ${escapeHtml(tbl.title)}</div>`
    : '';
  return `
    ${titleHtml}
    <div class="table-wrap">
      <table>${ths ? `<thead><tr>${ths}</tr></thead>` : ''}<tbody>${trs}</tbody></table>
    </div>
  `;
}

function buildKaodianBodyHtml(chId, kd) {
  if (kd.bodyHtml) return kd.bodyHtml;
  let html = '';
  if (kd.points && kd.points.length) {
    html += kd.points.map((pt) => `<p>• ${renderClozeText(pt)}</p>`).join('');
  }
  const kdTables = getKaodianTables(kd);
  if (kdTables.length) {
    html += kdTables.map((t) => buildStructuredTableHtml(t, true)).join('');
  }
  if (kd.quoteText) {
    html += `
      <div class="box box-quote">
        ${kd.quoteTitle ? `<div class="box-title">📜 ${escapeHtml(kd.quoteTitle)}</div>` : '<div class="box-title">📜 对应原文原话</div>'}
        <p>${renderClozeText(kd.quoteText)}</p>
      </div>
    `;
  }
  if (kd.miniQuizzes && kd.miniQuizzes.length) {
    kd.miniQuizzes.forEach((mq, idx) => {
      const safeId = `mq_${chId}_${kd.id}_${idx}`.replace(/[^a-zA-Z0-9_]/g, '_');
      html += buildMiniQuizBoxHtml(safeId, mq);
    });
  }
  if (kd.memoryTip) {
    html += `
      <div class="box box-memory">
        <div class="box-title">★ 记忆知识点：速记口诀</div>
        <p>${renderClozeText(kd.memoryTip)}</p>
      </div>
    `;
  }
  return html || '<p style="color:var(--muted);">暂无详细内容</p>';
}

function buildModuleBannerHtml(modText, modItems, explicitSub) {
  const parts = String(modText || '').split(/\s*[·•：:]\s*/);
  const tag = parts.length > 1 ? parts[0] : '';
  const title = parts.length > 1 ? parts.slice(1).join(' · ') : modText;
  let sub = explicitSub || '';
  if (!sub && modItems && modItems.length > 1) {
    sub = `${modItems[0].code}～${modItems[modItems.length - 1].code} · 共 ${modItems.length} 项`;
  }
  return `
    <div class="module-banner" data-mod-banner="${escapeHtml(modText)}">
      ${tag ? `<span class="m-tag">${escapeHtml(tag)}</span>` : ''}
      <span class="m-title">${escapeHtml(title)}</span>
      ${sub ? `<span class="m-sub">${escapeHtml(sub)}</span>` : ''}
    </div>
  `;
}

function renderStudyView() {
  const container = document.getElementById('view-study');
  const ch = getActiveChapter();
  if (!ch) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">📖</div><div class="empty-title">暂无学习内容</div></div>`;
    return;
  }

  const kds = ch.kaodian || [];
  const fcs = ch.flashcards || [];
  const cmpTables = getCompareTables(ch);
  const hasCardsOrTables = fcs.length > 0 || cmpTables.length > 0;
  const goalHtml = buildDailyGoalHtml(ch);

  const cardsCountBadge = fcs.length && cmpTables.length > 1
    ? `${fcs.length}卡·${cmpTables.length}表`
    : (fcs.length ? `${fcs.length}` : `${cmpTables.length}表`);

  const segHtml = (kds.length && hasCardsOrTables) ? `
    <div class="segmented">
      <button class="seg-btn ${app.studySubTab === 'kaodian' ? 'active' : ''}" data-study-tab="kaodian">
        📖 考点精讲 <span class="seg-count">${kds.length}</span>
      </button>
      <button class="seg-btn ${app.studySubTab === 'cards' ? 'active' : ''}" data-study-tab="cards">
        🃏 速记闪卡 & 对比 <span class="seg-count">${cardsCountBadge}</span>
      </button>
    </div>
  ` : '';

  if (app.studySubTab === 'cards' && !hasCardsOrTables && kds.length) {
    app.studySubTab = 'kaodian';
  }
  if (app.studySubTab === 'kaodian' && !kds.length && hasCardsOrTables) {
    app.studySubTab = 'cards';
  }

  if (!kds.length && !hasCardsOrTables) {
    container.innerHTML = `
      ${goalHtml}
      <div class="empty-state">
        <div class="empty-icon">📖</div>
        <div class="empty-title">这一天只有练习题</div>
        <p class="empty-sub">点击左下角「刷题」直接开始做题</p>
      </div>
    `;
    return;
  }

  if (app.studySubTab === 'kaodian') {
    const masteredCnt = kds.filter((k) => {
      const m = app.progress.mastered[kdKey(ch.id, k.id)];
      return m && m.value;
    }).length;

    // Group items by module for rich banner subtitles
    const modGroups = new Map();
    kds.forEach((k) => {
      if (k.module) {
        if (!modGroups.has(k.module)) modGroups.set(k.module, []);
        modGroups.get(k.module).push(k);
      }
    });

    let lastModule = null;
    const cardsHtml = kds.map((k) => {
      let modHtml = '';
      if (k.module && k.module !== lastModule) {
        lastModule = k.module;
        modHtml = buildModuleBannerHtml(k.module, modGroups.get(k.module), k.moduleSub);
      }
      const mKey = kdKey(ch.id, k.id);
      const isMastered = Boolean(app.progress.mastered[mKey] && app.progress.mastered[mKey].value);
      const isCollapsed = Boolean(app.collapsedKd[mKey]);
      const tableText = getKaodianTables(k)
        .map((t) => [t.title, ...(t.headers || []), ...(t.rows || []).flat()].join(' '))
        .join(' ');
      const searchHay = [k.code, k.title, k.module, ...(k.keywords || []), ...(k.points || []), tableText, k.quoteText || '', k.memoryTip || ''].join(' ').toLowerCase();
      return `
        ${modHtml}
        <article class="kd-card ${isCollapsed ? 'collapsed' : ''}" data-kd-card="${escapeHtml(mKey)}" data-kd-mod="${escapeHtml(k.module || '')}" data-search="${escapeHtml(searchHay)}">
          <div class="kd-head" data-toggle-kd="${escapeHtml(mKey)}">
            <span class="kd-code">${escapeHtml(k.code)}</span>
            <span class="kd-title">${escapeHtml(k.title)}</span>
            <div class="kd-head-right">
              <button class="kd-master-btn ${isMastered ? 'done' : ''}" data-master-kd="${escapeHtml(mKey)}">
                ${isMastered ? '✓ 已掌握' : '标记掌握'}
              </button>
              <span class="kd-chevron">▼</span>
            </div>
          </div>
          <div class="kd-body">${buildKaodianBodyHtml(ch.id, k)}</div>
        </article>
      `;
    }).join('');

    container.innerHTML = `
      ${goalHtml}
      ${segHtml}
      <input type="search" class="search-bar" id="studySearchInput" placeholder="筛选考点（如：3000万、董事会、58条）" value="${escapeHtml(app.studySearch)}" />
      <div class="view-toolbar">
        <span class="toolbar-stat" id="kdMasterStat">已掌握 ${masteredCnt} / ${kds.length}</span>
        <div class="toolbar-btns">
          <button class="btn btn-xs" id="btnExpandAllKd">全部展开</button>
          <button class="btn btn-xs" id="btnCollapseAllKd">全部折叠</button>
        </div>
      </div>
      <div id="kdListWrap">${cardsHtml}</div>
      <div class="empty-state" id="kdSearchEmpty" style="display:none;"><div class="empty-title">没有匹配的考点</div></div>
    `;

    // Non-destructive live search filter (prevents iOS Chinese IME focus jump)
    const applyKdFilter = () => {
      const kw = app.studySearch.trim().toLowerCase();
      let visibleCount = 0;
      const visibleMods = new Set();
      container.querySelectorAll('.kd-card').forEach((card) => {
        const match = !kw || (card.dataset.search || '').includes(kw) || card.innerText.toLowerCase().includes(kw);
        card.style.display = match ? '' : 'none';
        if (match) {
          visibleCount++;
          if (card.dataset.kdMod) visibleMods.add(card.dataset.kdMod);
        }
      });
      container.querySelectorAll('[data-mod-banner]').forEach((banner) => {
        banner.style.display = (!kw || visibleMods.has(banner.dataset.modBanner)) ? '' : 'none';
      });
      const emptyEl = container.querySelector('#kdSearchEmpty');
      if (emptyEl) emptyEl.style.display = visibleCount === 0 ? '' : 'none';
    };

    const searchInput = container.querySelector('#studySearchInput');
    searchInput.oninput = (e) => {
      app.studySearch = e.target.value;
      applyKdFilter();
    };
    if (app.studySearch) applyKdFilter();

    container.querySelector('#btnExpandAllKd').onclick = () => {
      kds.forEach((k) => { app.collapsedKd[kdKey(ch.id, k.id)] = false; });
      container.querySelectorAll('.kd-card').forEach((c) => c.classList.remove('collapsed'));
    };
    container.querySelector('#btnCollapseAllKd').onclick = () => {
      kds.forEach((k) => { app.collapsedKd[kdKey(ch.id, k.id)] = true; });
      container.querySelectorAll('.kd-card').forEach((c) => c.classList.add('collapsed'));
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
        const nowMastered = kds.filter((k) => {
          const m = app.progress.mastered[kdKey(ch.id, k.id)];
          return m && m.value;
        }).length;
        const statEl = container.querySelector('#kdMasterStat');
        if (statEl) statEl.textContent = `已掌握 ${nowMastered} / ${kds.length}`;
      };
    });
  } else {
    const fcToolbarHtml = fcs.length ? `
      <div class="view-toolbar">
        <span class="toolbar-stat">🃏 共 ${fcs.length} 张速记卡</span>
        <div class="toolbar-btns">
          <button class="btn btn-xs" id="btnExpandAllFc">全部展开答案</button>
          <button class="btn btn-xs" id="btnCollapseAllFc">全部收起背诵</button>
        </div>
      </div>
    ` : '';

    const fcHtml = fcs.map((fc) => `
      <div class="fc-card">
        <div class="fc-tag">${escapeHtml(fc.tag)}</div>
        <div class="fc-q">${escapeHtml(fc.q)}</div>
        <details class="fc-details">
          <summary>点击展开答案与口诀</summary>
          <div class="fc-a">${fc.aHtml ? fc.aHtml : renderClozeText(fc.a)}</div>
        </details>
      </div>
    `).join('');

    const cmpHtml = cmpTables.map((tbl, idx) => `
      <div class="module-banner" style="margin-top:14px;">
        <span class="m-tag">${cmpTables.length > 1 ? `对照总表 ${idx + 1}` : '横向对照'}</span>
        <span class="m-title">${escapeHtml(tbl.title || '高频易混考点一眼区分总表')}</span>
      </div>
      ${buildStructuredTableHtml(tbl, false)}
    `).join('');

    container.innerHTML = goalHtml + segHtml + fcToolbarHtml + fcHtml + cmpHtml;

    const expFc = container.querySelector('#btnExpandAllFc');
    const colFc = container.querySelector('#btnCollapseAllFc');
    if (expFc) expFc.onclick = () => container.querySelectorAll('details.fc-details').forEach((d) => { d.open = true; });
    if (colFc) colFc.onclick = () => container.querySelectorAll('details.fc-details').forEach((d) => { d.open = false; });
  }

  // Convert dense tables into zero-horizontal-scroll stacked cards on phone screens
  enhanceMobileTables(container);
  applyStudyFontSize();

  container.querySelectorAll('[data-study-tab]').forEach((btn) => {
    btn.onclick = () => {
      app.studySubTab = btn.dataset.studyTab;
      renderStudyView();
    };
  });
}

function enhanceMobileTables(root) {
  if (!root) return;
  root.querySelectorAll('.table-wrap').forEach((wrap) => {
    const table = wrap.querySelector('table');
    if (!table) return;
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    if (!headers.length || !rows.length) return;

    wrap.classList.add('stacked-cards');
    rows.forEach((tr) => {
      const cells = Array.from(tr.children).filter((el) => el.tagName === 'TD' || el.tagName === 'TH');
      cells.forEach((td, idx) => {
        const label = headers[idx] || '';
        if (label) td.setAttribute('data-label', label);
        if (idx === 0) {
          td.classList.add('td-row-head');
        } else {
          td.classList.add('td-field');
          if (/陷阱|易错|铁律|题眼|禁令|避坑|口诀|区分/.test(label)) {
            td.classList.add('td-accent-warn');
          } else if (/处罚|罚则|右侧|责任|时限|依据|法条/.test(label)) {
            td.classList.add('td-accent-teal');
          }
        }
      });
    });
  });
}

function applyStudyFontSize() {
  const size = ['sm', 'md', 'lg'].includes(app.meta.studyFontSize) ? app.meta.studyFontSize : 'sm';
  const studyEl = document.getElementById('view-study');
  if (studyEl) studyEl.setAttribute('data-study-font', size);
}

// ---------- Wrong Book View (Restored Original Styling + List/Single Redo Modes) ----------
function buildWrongCardHtml(entry, isSingleMode, showSubjectBadge = false) {
  const { key, chapterSubject, chapterTitle, kind, q, rec } = entry;
  const redo = app.wrongRedo[key] || { active: isSingleMode, chosen: [], graded: null };
  const ansSet = new Set((q.answer || '').split(''));
  const lastChosen = (rec.chosen || []).join('') || '未选';
  const isInteractive = isSingleMode || redo.active;

  const optsHtml = (q.options || []).map((optStr, i) => {
    const { key: oKey, text } = parseOptionParts(optStr, i);
    let cls = 'q-opt';
    if (isInteractive) {
      if (redo.graded) {
        if (ansSet.has(oKey)) cls += ' correct-ans';
        else if (redo.chosen.includes(oKey)) cls += ' wrong-ans';
      } else if (redo.chosen.includes(oKey)) {
        cls += ' selected';
      }
    }
    // Note: in static list view we keep options clean (no instant green spoiler), and tapping ANY option starts redo immediately!
    return `
      <div class="${cls}" data-redo-opt="${escapeHtml(key)}" data-okey="${oKey}">
        <span class="q-opt-key">${oKey}</span>
        <span class="q-opt-text">${escapeHtml(text)}</span>
      </div>
    `;
  }).join('');

  let redoResHtml = '';
  if (redo.graded) {
    const msg = redo.graded.status === 'ok'
      ? '✓ 重做全对！可以标记为「已攻克」'
      : redo.graded.status === 'part'
        ? `◐ 少选得分（+${redo.graded.score}/${redo.graded.max} 分，正确答案 ${q.answer}）`
        : `✕ 还是错了（正确答案 ${q.answer}）`;
    redoResHtml = `<div class="q-result-row ${redo.graded.status}"><span>${msg}</span></div>`;
  }

  const explainOpen = redo.graded ? true : (!isSingleMode && !redo.active && app.wrongExpandAll);
  const showNoteInput = Boolean((rec.note && rec.note.trim()) || app.wrongNoteOpen[key]);

  const noteSectionHtml = showNoteInput
    ? `<div class="note-box">
         <textarea class="note-input" rows="2" placeholder="写下错因或复盘要点（自动保存）..." data-note-key="${escapeHtml(key)}">${escapeHtml(rec.note || '')}</textarea>
       </div>`
    : `<div class="note-box">
         <button class="note-toggle-btn" data-open-note="${escapeHtml(key)}">+ 记复盘笔记</button>
       </div>`;

  const listActionsHtml = !isSingleMode ? `
    <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
      ${redo.active
        ? `<button class="btn btn-sm btn-primary" data-redo-check="${escapeHtml(key)}">核对重做</button>
           <button class="btn btn-sm" data-redo-cancel="${escapeHtml(key)}">重置</button>`
        : `<button class="btn btn-sm btn-soft" data-redo-start="${escapeHtml(key)}">再做一遍</button>`
      }
      ${app.wrongStatus === 'active'
        ? `<button class="btn btn-sm btn-green" data-mark-solved="${escapeHtml(key)}">✓ 已攻克</button>`
        : `<button class="btn btn-sm" data-mark-unsolved="${escapeHtml(key)}">移回待攻克</button>`
      }
    </div>
  ` : '';

  return `
    <article class="q-card ${kind === 'past' ? 'wrong-past' : 'wrong-practice'}">
      <div class="q-head">
        <span class="pill ${kind === 'past' ? 'pill-past-tag' : 'pill-practice-tag'}">${kind === 'past' ? '真题错题' : '练习错题'} · ${escapeHtml(q.label || '')}</span>
        <span class="pill ${q.type === 'multi' ? 'pill-multi' : 'pill-single'}">${q.type === 'multi' ? '多选' : '单选'}</span>
        <span class="pill pill-wrong">错 ${rec.wrongCount || 1} 次</span>
        ${q.meta && /待核/.test(q.meta) ? `<span class="pill pill-verify">⚠ ${escapeHtml(q.meta)}</span>` : ''}
        <span class="wrong-last-ans">上次选：${escapeHtml(lastChosen)}</span>
      </div>
      <div style="margin:-4px 0 10px;font-size:12.5px;color:var(--muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        ${showSubjectBadge && chapterSubject ? `<span class="subj-badge ${getSubjectBadgeClass(chapterSubject)}">${escapeHtml(chapterSubject)}</span>` : ''}
        <span>${escapeHtml(chapterTitle)}${q.meta && !/待核/.test(q.meta) ? ` · ${escapeHtml(q.meta)}` : ''}</span>
      </div>
      <div class="q-stem">${escapeHtml(q.stem)}</div>
      <div class="q-options">${optsHtml}</div>
      ${redoResHtml}
      <details class="q-explain" ${explainOpen ? 'open' : ''}>
        <summary>查看参考答案与解析</summary>
        <div class="q-explain-body">
          <strong>参考答案：${escapeHtml(q.answer || '待补充')}</strong><br/>
          ${renderExplain(q.explain)}
        </div>
      </details>
      ${noteSectionHtml}
      ${listActionsHtml}
    </article>
  `;
}

function renderWrongView() {
  const container = document.getElementById('view-wrong');
  const bottomBar = document.getElementById('quizBottomBar');
  const pageContent = document.getElementById('pageContent');
  const allWrong = getWrongEntries();
  const byStatus = allWrong.filter((e) => (app.wrongStatus === 'solved' ? e.rec.solved : !e.rec.solved));

  // Subject filter chips (shown only when >= 2 subjects have wrong questions)
  const wrongSubjects = Array.from(new Set(byStatus.map((e) => e.chapterSubject || '法规'))).sort((a, b) => {
    const ra = getSubjectRank(a);
    const rb = getSubjectRank(b);
    return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN');
  });
  if (app.wrongSubject !== 'all' && !wrongSubjects.includes(app.wrongSubject)) {
    app.wrongSubject = 'all';
  }
  const subjChipsHtml = wrongSubjects.length > 1 ? `
    <div class="chip-row" style="margin-bottom:8px;">
      <button class="chip ${app.wrongSubject === 'all' ? 'active' : ''}" data-wsubj="all">全部科目 (${byStatus.length})</button>
      ${wrongSubjects.map((s) => {
        const cnt = byStatus.filter((e) => (e.chapterSubject || '法规') === s).length;
        return `<button class="chip ${app.wrongSubject === s ? 'active' : ''}" data-wsubj="${escapeHtml(s)}">${escapeHtml(s)} (${cnt})</button>`;
      }).join('')}
    </div>
  ` : '';

  const bySubject = app.wrongSubject === 'all'
    ? byStatus
    : byStatus.filter((e) => (e.chapterSubject || '法规') === app.wrongSubject);

  // Chapter/Day filter chips sorted by subject + Day order
  const chapterMap = new Map();
  const visibleChapters = getVisibleChapters();
  visibleChapters.forEach((ch) => {
    if (bySubject.some((e) => e.chapterId === ch.id)) {
      chapterMap.set(ch.id, getChapterDisplay(ch).fullLabel);
    }
  });
  bySubject.forEach((e) => {
    if (!chapterMap.has(e.chapterId)) chapterMap.set(e.chapterId, e.chapterTitle);
  });

  if (app.wrongChapter !== 'all' && !chapterMap.has(app.wrongChapter)) {
    app.wrongChapter = 'all';
  }

  const chipsHtml = subjChipsHtml + (chapterMap.size > 1 ? `
    <div class="chip-row">
      <button class="chip ${app.wrongChapter === 'all' ? 'active' : ''}" data-wch="all">全部 (${bySubject.length})</button>
      ${Array.from(chapterMap.entries()).map(([cid, ctitle]) => {
        const cnt = bySubject.filter((e) => e.chapterId === cid).length;
        return `<button class="chip chip-ellipsis ${app.wrongChapter === cid ? 'active' : ''}" data-wch="${escapeHtml(cid)}">${escapeHtml(ctitle)} (${cnt})</button>`;
      }).join('')}
    </div>
  ` : '');

  const shown = app.wrongChapter === 'all' ? bySubject : bySubject.filter((e) => e.chapterId === app.wrongChapter);

  if (!shown.length) {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
    container.innerHTML = `
      ${chipsHtml}
      <div class="empty-state">
        <div class="empty-icon">${app.wrongStatus === 'solved' ? '🗂️' : '🎉'}</div>
        <div class="empty-title">${app.wrongStatus === 'solved' ? '还没有已攻克的错题' : '当前没有待攻克的错题'}</div>
        <p class="empty-sub">${app.wrongStatus === 'solved' ? '在错题本里复盘掌握后，点「已攻克」就会汇总到这里' : '每天刷题核对后，答错或漏选的题都会自动汇总到这里，永久保留'}</p>
      </div>
    `;
    container.querySelectorAll('[data-wsubj]').forEach((chip) => {
      chip.onclick = () => { app.wrongSubject = chip.dataset.wsubj; app.wrongChapter = 'all'; app.wrongIndex = 0; renderWrongView(); };
    });
    container.querySelectorAll('[data-wch]').forEach((chip) => {
      chip.onclick = () => { app.wrongChapter = chip.dataset.wch; app.wrongIndex = 0; renderWrongView(); };
    });
    return;
  }

  if (app.wrongIndex >= shown.length) app.wrongIndex = Math.max(0, shown.length - 1);
  const isSingleMode = app.meta.wrongMode === 'single';

  if (isSingleMode) {
    const entry = shown[app.wrongIndex];
    const redo = app.wrongRedo[entry.key] || { active: true, chosen: [], graded: null };
    const pct = Math.round(((app.wrongIndex + 1) / shown.length) * 100);
    const progressHtml = `
      <div class="quiz-progress-row">
        <span class="progress-text">${app.wrongIndex + 1} / ${shown.length}</span>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <button class="sheet-trigger-btn" id="btnWrongGrid">错题卡</button>
      </div>
    `;
    container.innerHTML = chipsHtml + progressHtml + buildWrongCardHtml(entry, true, wrongSubjects.length > 1);

    if (app.activeTab === 'wrong') {
      bottomBar.classList.remove('hidden');
      pageContent.classList.remove('no-quiz-bar');
      const middleBtnHtml = redo.graded && redo.graded.status === 'ok' && app.wrongStatus === 'active'
        ? `<button class="btn btn-green btn-flex" id="btnWrongBarSolve">✓ 标记已攻克</button>`
        : `<button class="btn btn-primary btn-flex" id="btnWrongBarCheck">核对重做</button>`;
      bottomBar.innerHTML = `
        <button class="btn" id="btnWrongPrev" ${app.wrongIndex === 0 ? 'disabled' : ''}>上一题</button>
        ${middleBtnHtml}
        <button class="btn" id="btnWrongNext" ${app.wrongIndex >= shown.length - 1 ? 'disabled' : ''}>下一题</button>
      `;
      bottomBar.querySelector('#btnWrongPrev').onclick = () => {
        if (app.wrongIndex > 0) { app.wrongIndex--; renderWrongView(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      };
      bottomBar.querySelector('#btnWrongNext').onclick = () => {
        if (app.wrongIndex < shown.length - 1) { app.wrongIndex++; renderWrongView(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      };
      const chkBtn = bottomBar.querySelector('#btnWrongBarCheck');
      if (chkBtn) chkBtn.onclick = () => checkWrongRedo(entry);
      const slvBtn = bottomBar.querySelector('#btnWrongBarSolve');
      if (slvBtn) slvBtn.onclick = () => setWrongSolved(entry.key, true);
    }

    const gridBtn = container.querySelector('#btnWrongGrid');
    if (gridBtn) gridBtn.onclick = () => openWrongGridSheet(shown);
  } else {
    bottomBar.classList.add('hidden');
    pageContent.classList.add('no-quiz-bar');
    const toolbarHtml = `
      <div class="view-toolbar">
        <span class="toolbar-stat">📌 共 ${shown.length} 题（点选项直接重做）</span>
        <div class="toolbar-btns">
          <button class="btn btn-xs" id="btnWrongExpAll">展开全部解析</button>
          <button class="btn btn-xs" id="btnWrongColAll">收起解析</button>
        </div>
      </div>
    `;
    const cardsHtml = shown.map((entry) => buildWrongCardHtml(entry, false, wrongSubjects.length > 1)).join('');
    container.innerHTML = chipsHtml + toolbarHtml + cardsHtml;

    container.querySelector('#btnWrongExpAll').onclick = () => {
      app.wrongExpandAll = true;
      container.querySelectorAll('details.q-explain').forEach((d) => { d.open = true; });
    };
    container.querySelector('#btnWrongColAll').onclick = () => {
      app.wrongExpandAll = false;
      container.querySelectorAll('details.q-explain').forEach((d) => { d.open = false; });
    };
  }

  bindWrongEvents(container, shown);
}

async function checkWrongRedo(entry) {
  const redo = app.wrongRedo[entry.key];
  if (!redo || !redo.chosen.length) {
    showToast('请先选择答案');
    return;
  }
  const res = scoreQuestion(entry.q, redo.chosen);
  redo.graded = res;
  if (res.status !== 'ok') {
    app.progress.questions[entry.key] = {
      ...entry.rec,
      wrongCount: (entry.rec.wrongCount || 1) + 1,
      updatedAt: Date.now()
    };
    await saveProgress(app.progress);
  }
  renderWrongView();
}

async function setWrongSolved(key, solved) {
  if (!app.progress.questions[key]) return;
  app.progress.questions[key] = { ...app.progress.questions[key], solved, updatedAt: Date.now() };
  delete app.wrongRedo[key];
  await saveProgress(app.progress);
  updateWrongBadge();
  renderTopbar();
  renderWrongView();
  showToast(solved ? '已移入“已攻克”' : '已移回待攻克');
}

function openWrongGridSheet(shown) {
  const buttons = shown.map((entry, i) => {
    const redo = app.wrongRedo[entry.key];
    let cls = 'grid-num';
    if (i === app.wrongIndex) cls += ' current';
    if (redo && redo.graded) cls += ' ' + redo.graded.status;
    else if (redo && redo.chosen && redo.chosen.length) cls += ' answered';
    return `<button class="${cls}" data-wjump="${i}">${i + 1}</button>`;
  }).join('');

  openSheet('错题卡', `<div class="answer-grid">${buttons}</div>`, (body) => {
    body.querySelectorAll('[data-wjump]').forEach((b) => {
      b.onclick = () => {
        app.wrongIndex = Number(b.dataset.wjump);
        closeSheet();
        renderWrongView();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
  });
}

function bindWrongEvents(container, shown) {
  container.querySelectorAll('[data-wsubj]').forEach((chip) => {
    chip.onclick = () => { app.wrongSubject = chip.dataset.wsubj; app.wrongChapter = 'all'; app.wrongIndex = 0; renderWrongView(); };
  });

  container.querySelectorAll('[data-wch]').forEach((chip) => {
    chip.onclick = () => { app.wrongChapter = chip.dataset.wch; app.wrongIndex = 0; renderWrongView(); };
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

  // Tapping any option directly activates redo selection on that wrong card
  container.querySelectorAll('[data-redo-opt]').forEach((el) => {
    el.onclick = () => {
      const key = el.dataset.redoOpt;
      const oKey = el.dataset.okey;
      const entry = shown.find((e) => e.key === key);
      if (!entry) return;
      const redo = app.wrongRedo[key] || { active: true, chosen: [], graded: null };
      redo.active = true;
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
    btn.onclick = () => {
      const entry = shown.find((e) => e.key === btn.dataset.redoCheck);
      if (entry) checkWrongRedo(entry);
    };
  });

  container.querySelectorAll('[data-mark-solved]').forEach((btn) => {
    btn.onclick = () => setWrongSolved(btn.dataset.markSolved, true);
  });

  container.querySelectorAll('[data-mark-unsolved]').forEach((btn) => {
    btn.onclick = () => setWrongSolved(btn.dataset.markUnsolved, false);
  });

  container.querySelectorAll('[data-open-note]').forEach((btn) => {
    btn.onclick = () => {
      app.wrongNoteOpen[btn.dataset.openNote] = true;
      renderWrongView();
    };
  });

  container.querySelectorAll('[data-note-key]').forEach((ta) => {
    ta.onchange = () => {
      saveQuestionNote(ta.dataset.noteKey, ta.value);
      showToast('复盘笔记已保存');
    };
  });
}

// ---------- Gemini Quick Clipboard Import ----------
function readClipboardWithTimeout(ms = 600) {
  if (!navigator.clipboard || !navigator.clipboard.readText) {
    return Promise.resolve('');
  }
  return Promise.race([
    navigator.clipboard.readText().catch(() => ''),
    new Promise((resolve) => setTimeout(() => resolve(''), ms))
  ]);
}

function handleQuickClipboardImport() {
  // Always open the sheet synchronously so it never blocks or hangs on iOS permission prompts
  const fillFromText = openPasteImportSheet('');
  readClipboardWithTimeout(600).then((clipText) => {
    if (clipText && clipText.trim().length > 12) {
      fillFromText(clipText);
    }
  });
}

function openGeminiPromptPreviewSheet() {
  openSheet('Gemini 定时任务追加指令', `
    <p class="helper-note" style="margin-top:0;margin-bottom:10px;">
      把下面这段话一次性粘贴到她 Gemini App 定时任务指令的<strong>最末尾</strong>即可。之后每天推送都会自动附带一段可一键复制的题库代码块。
    </p>
    <div class="prompt-preview-box">${escapeHtml(GEMINI_DAILY_PROMPT)}</div>
    <button class="btn btn-primary btn-block" id="btnCopyPromptFromSheet">📋 一键复制这段指令</button>
  `, (body) => {
    body.querySelector('#btnCopyPromptFromSheet').onclick = async () => {
      const ok = await copyText(GEMINI_DAILY_PROMPT);
      showToast(ok ? '已复制，贴到 Gemini 定时任务末尾即可' : '复制失败，请手动全选复制');
    };
  });
}

// ---------- Library & Sync View ----------
function buildLibraryChapterRowHtml(ch, showSubjectBadge = false) {
  const disp = getChapterDisplay(ch);
  const stats = getChapterStats(ch);
  const isCurrent = ch.id === app.meta.activeChapterId;
  const subParts = [`${stats.totalQ} 题`];
  if (stats.gradedQ > 0) subParts.push(`已做 ${stats.gradedQ}/${stats.totalQ}`);
  if (stats.wrongQ > 0) subParts.push(`待攻克错题 ${stats.wrongQ}`);
  if (stats.totalKd > 0) subParts.push(`${stats.totalKd} 考点`);
  const chExtra = ch.chapter && ch.chapter !== ch.title ? `${ch.chapter} · ` : '';

  return `
    <div class="chapter-item">
      <div class="chapter-item-info" data-jump-ch="${escapeHtml(ch.id)}" style="cursor:pointer;">
        <div class="chapter-title-row">
          ${showSubjectBadge ? `<span class="subj-badge ${getSubjectBadgeClass(disp.subject)}">${escapeHtml(disp.subject)}</span>` : ''}
          ${disp.dayBadge ? `<span class="day-badge">${escapeHtml(disp.dayBadge)}</span>` : ''}
          <div class="chapter-item-title">${isCurrent ? '● ' : ''}${escapeHtml(disp.displayTitle)}</div>
        </div>
        <div class="chapter-item-meta">${escapeHtml(chExtra)}${subParts.join(' · ')}</div>
      </div>
      <div class="chapter-item-actions">
        <button class="btn btn-sm" data-export-ch="${escapeHtml(ch.id)}">导出</button>
        ${!ch.builtIn ? `<button class="btn btn-sm btn-danger-soft" data-del-ch="${escapeHtml(ch.id)}">删除</button>` : ''}
      </div>
    </div>
  `;
}

function renderLibraryView() {
  const container = document.getElementById('view-library');
  const cfg = app.meta.syncConfig;
  const allChapters = getVisibleChapters();
  const subjects = getDistinctSubjects(allChapters);
  const multiSubject = subjects.length > 1;
  if (app.librarySubject !== 'all' && !subjects.includes(app.librarySubject)) {
    app.librarySubject = 'all';
  }
  const chapters = (multiSubject && app.librarySubject !== 'all')
    ? allChapters.filter((c) => getChapterSubject(c) === app.librarySubject)
    : allChapters;
  const dailyList = chapters.filter((c) => typeof c.day === 'number' && c.day > 0);
  const otherList = chapters.filter((c) => !(typeof c.day === 'number' && c.day > 0));

  const libSubjectChipsHtml = multiSubject ? `
    <div class="chip-row" style="margin-bottom:10px;">
      <button class="chip ${app.librarySubject === 'all' ? 'active' : ''}" data-lib-subj="all">全部 (${allChapters.length})</button>
      ${subjects.map((s) => {
        const cnt = allChapters.filter((c) => getChapterSubject(c) === s).length;
        return `<button class="chip ${app.librarySubject === s ? 'active' : ''}" data-lib-subj="${escapeHtml(s)}">${escapeHtml(s)} (${cnt})</button>`;
      }).join('')}
    </div>
  ` : '';

  let chapterListHtml = '';
  if (dailyList.length) {
    chapterListHtml += `<div class="picker-group-label">每日学习任务（按 Day 排序 · 历史记录永久保留）</div>`;
    chapterListHtml += dailyList.map((c) => buildLibraryChapterRowHtml(c, multiSubject)).join('');
  }
  if (otherList.length) {
    if (dailyList.length) chapterListHtml += `<div class="picker-group-label" style="margin-top:14px;">章节题库</div>`;
    chapterListHtml += otherList.map((c) => buildLibraryChapterRowHtml(c, multiSubject)).join('');
  }

  container.innerHTML = `
    <!-- Card 1: Gemini Daily Task Integration -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">Gemini 每日任务导入</h2>
      </div>
      <button class="btn btn-primary btn-block" id="btnQuickClipImport" style="margin-bottom:10px;">
        ⚡ 一键粘贴 Gemini 今日任务
      </button>
      <div class="action-list">
        <button class="action-row-btn" id="btnCopyPrompt">
          <span class="action-row-left"><span>📋</span><span>复制 Gemini 定时任务追加指令</span></span>
          <span class="action-row-arrow">复制</span>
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
        用法：把「追加指令」一次性贴到 Gemini 定时任务末尾，以后每天收到推送点复制，回来点上方「一键粘贴」即可按 Day 归档刷题；未加指令时直接复制普通试题文本也能自动识别。
      </p>
      <div style="margin-top:6px;">
        <button class="link-btn" id="btnPreviewPrompt">查看完整追加指令内容 ▸</button>
      </div>
    </div>

    <!-- Card 2: Cloud Sync -->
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
          上次同步：${escapeHtml(formatSyncTime(app.meta.lastSyncedAt))}。每天做过的题目、错题和笔记都会永久存在手机本地，点「同步」可双向备份到云端。
        </p>
      ` : `
        <div class="bind-row">
          <input type="text" class="text-input" id="quickBindInput" placeholder="粘贴绑定口令..." />
          <button class="btn btn-primary" id="btnQuickBind">绑定</button>
        </div>
        <p class="helper-note">
          粘贴一次绑定口令即可开启云端同步，之后点「同步」就能备份每天的题库、错题和复盘笔记。
        </p>
      `}

      <div style="margin-top:8px;">
        <button class="link-btn" id="btnOpenSyncConfig">
          ${cfg ? '管理同步配置 / 生成绑定口令 ▸' : '我是管理员，手动配置或生成口令 ▸'}
        </button>
      </div>
    </div>

    <!-- Card 3: Saved Daily Tasks & Chapters -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">已保存任务与章节 (${allChapters.length})</h2>
      </div>
      ${libSubjectChipsHtml}
      <div>${chapterListHtml || '<p class="helper-note">暂无章节</p>'}</div>
    </div>

    <!-- Card 4: Study Page Font Size -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">考点页面字号</h2>
        <span class="status-badge">${app.meta.studyFontSize === 'lg' ? '大' : (app.meta.studyFontSize === 'md' ? '中' : '小（当前标准）')}</span>
      </div>
      <div class="segmented" style="margin-bottom:0;">
        <button class="seg-btn ${(app.meta.studyFontSize || 'sm') === 'sm' ? 'active' : ''}" data-study-font-pick="sm">小（标准）</button>
        <button class="seg-btn ${app.meta.studyFontSize === 'md' ? 'active' : ''}" data-study-font-pick="md">中</button>
        <button class="seg-btn ${app.meta.studyFontSize === 'lg' ? 'active' : ''}" data-study-font-pick="lg">大</button>
      </div>
      <div class="font-preview-box" data-study-font="${escapeHtml(app.meta.studyFontSize || 'sm')}">
        <div class="font-preview-head">
          <span class="kd-code">考点 1</span>
          <span class="font-preview-title">建设工程监理的涵义与性质</span>
        </div>
        <p class="font-preview-text">严格意义上的建设工程监理仅针对<span class="cloze">施工阶段</span>，标题、正文、重点与表格字号会同步等比放大。</p>
      </div>
    </div>

    <!-- Card 5: Local File Backup -->
    <div class="lib-card">
      <div class="lib-card-head">
        <h2 class="lib-card-title">手机本地备份</h2>
      </div>
      <div class="backup-row">
        <button class="btn btn-sm btn-flex" id="btnExportBackup">导出备份文件</button>
        <button class="btn btn-sm btn-flex" id="btnImportBackup">恢复备份</button>
      </div>
      <p class="helper-note">不联网时也可把所有天数题库和错题保存成一个文件存到手机「文件」App。</p>
    </div>
  `;

  // Bind Library subject filter chips
  container.querySelectorAll('[data-lib-subj]').forEach((chip) => {
    chip.onclick = () => {
      app.librarySubject = chip.dataset.libSubj;
      renderLibraryView();
    };
  });

  // Bind Study Font Size selector
  container.querySelectorAll('[data-study-font-pick]').forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.studyFontPick;
      app.meta.studyFontSize = next;
      applyStudyFontSize();
      await saveMeta(app.meta);
      renderLibraryView();
      const label = next === 'lg' ? '大' : (next === 'md' ? '中' : '小');
      showToast(`考点页面字号已切换为「${label}」`);
    };
  });

  // Bind Import actions
  container.querySelector('#btnQuickClipImport').onclick = handleQuickClipboardImport;
  container.querySelector('#btnCopyPrompt').onclick = async () => {
    const ok = await copyText(GEMINI_DAILY_PROMPT);
    showToast(ok ? '已复制指令，贴到 Gemini 定时任务末尾即可' : '复制失败，请点下方查看手动复制');
  };
  container.querySelector('#btnPreviewPrompt').onclick = openGeminiPromptPreviewSheet;
  container.querySelector('#btnPickChapterFile').onclick = () => document.getElementById('chapterFileInput').click();
  container.querySelector('#btnOpenAddQuestion').onclick = openAddQuestionSheet;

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

  // Jump to chapter on tap
  container.querySelectorAll('[data-jump-ch]').forEach((el) => {
    el.onclick = async () => {
      app.meta.activeChapterId = el.dataset.jumpCh;
      app.quizIndex = 0;
      await saveMeta(app.meta);
      app.activeTab = 'quiz';
      render();
    };
  });

  // Bind Chapter export/delete
  container.querySelectorAll('[data-export-ch]').forEach((btn) => {
    btn.onclick = () => {
      const ch = app.chapters[btn.dataset.exportCh];
      if (!ch) return;
      const disp = getChapterDisplay(ch);
      downloadJson(ch, `${disp.fullLabel || ch.id}.json`);
    };
  });

  container.querySelectorAll('[data-del-ch]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.delCh;
      const ch = app.chapters[id];
      if (!ch || !confirm(`确定删除「${getChapterDisplay(ch).fullLabel}」吗？`)) return;
      app.chapters[id] = { ...ch, deleted: true, updatedAt: Date.now() };
      await saveChapters(app.chapters);
      render();
      showToast('已删除');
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
    showToast(`同步完成 · ${chCount} 个任务/章节，${wCount} 道待攻克错题`);
  } catch (err) {
    showToast(err.message || '同步失败，请稍后重试');
  } finally {
    app.syncing = false;
    render();
  }
}

// ---------- Sheets: Day/Chapter Picker, Paste Import, Add Question, Sync Config ----------
function buildPickerItemHtml(ch, showSubjectBadge = false) {
  const disp = getChapterDisplay(ch);
  const stats = getChapterStats(ch);
  const active = ch.id === app.meta.activeChapterId;
  const doneAll = stats.totalQ > 0 && stats.gradedQ >= stats.totalQ;
  const chSub = ch.chapter && ch.chapter !== ch.title ? ch.chapter : (ch.date || '');
  const progressText = stats.totalQ > 0
    ? (doneAll ? `✓ 已刷 ${stats.gradedQ}/${stats.totalQ}` : (stats.gradedQ > 0 ? `已做 ${stats.gradedQ}/${stats.totalQ}` : `${stats.totalQ} 题`))
    : `${stats.totalKd} 考点`;

  return `
    <button class="picker-item ${active ? 'active' : ''}" data-pick-ch="${escapeHtml(ch.id)}">
      <div class="picker-item-left">
        <div class="picker-item-top">
          ${showSubjectBadge ? `<span class="subj-badge ${getSubjectBadgeClass(disp.subject)}">${escapeHtml(disp.subject)}</span>` : ''}
          ${disp.dayBadge ? `<span class="day-badge">${escapeHtml(disp.dayBadge)}</span>` : ''}
          <span class="picker-item-title">${escapeHtml(disp.displayTitle)}</span>
        </div>
        <div class="picker-item-sub">
          ${chSub ? `${escapeHtml(chSub)} · ` : ''}${stats.totalKd ? `${stats.totalKd} 考点` : ''}${stats.totalKd && stats.wrongQ ? ' · ' : ''}${stats.wrongQ ? `待攻克错题 ${stats.wrongQ}` : (!stats.totalKd ? '点击切换查看' : '')}
        </div>
      </div>
      <div class="picker-item-right">
        <span class="${doneAll ? 'done-tag' : ''}">${progressText}</span>
      </div>
    </button>
  `;
}

function openChapterPickerSheet() {
  const allChapters = getVisibleChapters();
  const subjects = getDistinctSubjects(allChapters);
  const multiSubject = subjects.length > 1;
  if (app.pickerSubject !== 'all' && !subjects.includes(app.pickerSubject)) {
    app.pickerSubject = 'all';
  }
  const chapters = (multiSubject && app.pickerSubject !== 'all')
    ? allChapters.filter((c) => getChapterSubject(c) === app.pickerSubject)
    : allChapters;
  const dailyList = chapters.filter((c) => typeof c.day === 'number' && c.day > 0);
  const otherList = chapters.filter((c) => !(typeof c.day === 'number' && c.day > 0));

  let bodyHtml = `
    <button class="btn btn-soft btn-sm btn-block" id="sheetQuickImportBtn" style="margin-bottom:12px;">
      ⚡ 一键粘贴导入 Gemini 今日任务
    </button>
  `;

  if (multiSubject) {
    bodyHtml += `
      <div class="chip-row" style="margin-bottom:10px;">
        <button class="chip ${app.pickerSubject === 'all' ? 'active' : ''}" data-pick-subj="all">全部 (${allChapters.length})</button>
        ${subjects.map((s) => {
          const cnt = allChapters.filter((c) => getChapterSubject(c) === s).length;
          return `<button class="chip ${app.pickerSubject === s ? 'active' : ''}" data-pick-subj="${escapeHtml(s)}">${escapeHtml(s)} (${cnt})</button>`;
        }).join('')}
      </div>
    `;
  }

  if (dailyList.length) {
    bodyHtml += `<div class="picker-group-label">每日任务（按 Day 排布）</div>`;
    bodyHtml += dailyList.map((c) => buildPickerItemHtml(c, multiSubject)).join('');
  }
  if (otherList.length) {
    bodyHtml += `<div class="picker-group-label">${dailyList.length ? '章节题库' : '已有章节'}</div>`;
    bodyHtml += otherList.map((c) => buildPickerItemHtml(c, multiSubject)).join('');
  }

  openSheet('切换每日任务 / 章节', bodyHtml, (body) => {
    body.querySelector('#sheetQuickImportBtn').onclick = () => {
      closeSheet();
      handleQuickClipboardImport();
    };
    body.querySelectorAll('[data-pick-subj]').forEach((chip) => {
      chip.onclick = () => {
        app.pickerSubject = chip.dataset.pickSubj;
        openChapterPickerSheet();
      };
    });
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

function openPasteImportSheet(initialText = '') {
  const existingChapters = getVisibleChapters();
  const nextSuggestedDay = existingChapters.reduce((max, c) => (typeof c.day === 'number' && c.day > max ? c.day : max), 0) + 1;
  const mergeOpts = existingChapters.map((c) => {
    const d = getChapterDisplay(c);
    return `<option value="${escapeHtml(c.id)}">[${escapeHtml(d.subject)}] ${escapeHtml(d.fullLabel)}</option>`;
  }).join('');

  let fillFromText = () => {};

  openSheet('导入 Gemini 今日任务', `
    <div class="field">
      <textarea class="text-area" id="pasteImportArea" placeholder="把 Gemini 推送的整段回复（JSON 或普通试题文本都可以）直接粘贴到这里...">${escapeHtml(initialText)}</textarea>
    </div>
    <div id="importPreviewBox"></div>
    <div id="importMetaEditor" style="display:none;">
      <div class="import-meta-grid">
        <div style="width:104px;">
          <label class="field-label">科目</label>
          <select class="select-input" id="impSubject">
            <option value="法规">法规</option>
            <option value="合同">合同</option>
            <option value="目标控制">目标控制</option>
            <option value="案例">案例</option>
          </select>
        </div>
        <div style="width:84px;">
          <label class="field-label">Day 天数</label>
          <input type="number" min="1" class="text-input" id="impDayNum" placeholder="${nextSuggestedDay}" />
        </div>
        <div style="flex:1;min-width:0;">
          <label class="field-label">章节 / 今日标题</label>
          <input type="text" class="text-input" id="impChapterTitle" placeholder="例如：第二章 招标投标法" />
        </div>
      </div>
      ${existingChapters.length ? `
        <div class="import-mode-row">
          <label><input type="radio" name="impMode" value="new" checked /> 作为独立每日任务保存（保留历史每天记录）</label>
          <label><input type="radio" name="impMode" value="merge" /> 追加合并到已有任务/章节</label>
          <select class="select-input" id="impMergeTarget" style="margin-top:6px;display:none;">${mergeOpts}</select>
        </div>
      ` : ''}
    </div>
    <div style="display:flex;gap:10px;margin-top:12px;">
      <button class="btn btn-flex" id="btnCheckPaste">识别内容</button>
      <button class="btn btn-primary btn-flex" id="btnConfirmImport" disabled>确认导入</button>
    </div>
    <p class="helper-note">每次导入的每日任务都会独立保存在本地，之前每一天做的题目、错题和笔记都不会丢失。</p>
  `, (body) => {
    let parsedChapter = null;
    const area = body.querySelector('#pasteImportArea');
    const preview = body.querySelector('#importPreviewBox');
    const metaEditor = body.querySelector('#importMetaEditor');
    const subjectSelect = body.querySelector('#impSubject');
    const dayInput = body.querySelector('#impDayNum');
    const titleInput = body.querySelector('#impChapterTitle');
    const mergeSelect = body.querySelector('#impMergeTarget');
    const confirmBtn = body.querySelector('#btnConfirmImport');

    body.querySelectorAll('input[name="impMode"]').forEach((r) => {
      r.onchange = () => {
        if (mergeSelect) mergeSelect.style.display = r.value === 'merge' && r.checked ? '' : 'none';
      };
    });

    const tryParse = () => {
      try {
        parsedChapter = parseChapterFromText(area.value);
        const pCnt = parsedChapter.practice.length;
        const rCnt = parsedChapter.past.length;
        const kCnt = parsedChapter.kaodian.length;
        const fCnt = parsedChapter.flashcards.length;
        const tCnt = getCompareTables(parsedChapter).length +
          parsedChapter.kaodian.reduce((sum, k) => sum + getKaodianTables(k).length, 0);
        const srcBadge = parsedChapter.importSource === 'text'
          ? '（已自动兼容识别纯文本试题）'
          : '（标准 JSON 完整解析）';
        const disp = getChapterDisplay(parsedChapter);
        preview.innerHTML = `<div class="import-preview">
          已识别：[${escapeHtml(disp.subject)}] <strong>${escapeHtml(disp.fullLabel)}</strong> ${srcBadge}<br/>
          练习 ${pCnt} 题 · 真题 ${rCnt} 题 · 考点 ${kCnt} 个 · 闪卡 ${fCnt} 张${tCnt ? ` · 表格 ${tCnt} 张` : ''}
        </div>`;
        metaEditor.style.display = '';
        if (subjectSelect) {
          const normSubj = disp.subject;
          if (!Array.from(subjectSelect.options).some((o) => o.value === normSubj)) {
            const opt = document.createElement('option');
            opt.value = normSubj;
            opt.textContent = normSubj;
            subjectSelect.appendChild(opt);
          }
          subjectSelect.value = normSubj;
        }
        dayInput.value = parsedChapter.day || nextSuggestedDay;
        titleInput.value = parsedChapter.title || parsedChapter.chapter || '';
        confirmBtn.disabled = false;
      } catch (err) {
        parsedChapter = null;
        preview.innerHTML = `<div class="import-error">${escapeHtml(err.message)}</div>`;
        metaEditor.style.display = 'none';
        confirmBtn.disabled = true;
      }
    };

    fillFromText = (txt) => {
      if (!area || !document.body.contains(area) || area.value.trim()) return;
      area.value = txt;
      tryParse();
    };

    body.querySelector('#btnCheckPaste').onclick = tryParse;
    area.onpaste = () => setTimeout(tryParse, 60);
    if (initialText && initialText.trim()) tryParse();

    confirmBtn.onclick = async () => {
      if (!parsedChapter) return;
      const modeRadio = body.querySelector('input[name="impMode"]:checked');
      const mode = modeRadio ? modeRadio.value : 'new';

      const customSubject = subjectSelect ? subjectSelect.value : parsedChapter.subject;
      const customDay = parseInt(dayInput.value, 10);
      const customTitle = titleInput.value.trim() || parsedChapter.title;
      const finalDay = Number.isFinite(customDay) && customDay > 0 ? customDay : parsedChapter.day;
      const dayOrSubjChanged = finalDay !== parsedChapter.day || customSubject !== parsedChapter.subject;
      let nextId = parsedChapter.id;
      if (finalDay && (dayOrSubjChanged || /^task_/.test(nextId))) {
        const prefix = getSubjectCodePrefix(customSubject);
        nextId = `${prefix}_day${String(finalDay).padStart(2, '0')}_${Date.now().toString(36).slice(-4)}`;
      }
      const prepared = {
        ...parsedChapter,
        id: nextId,
        subject: customSubject,
        day: finalDay,
        dayLabel: finalDay ? `Day ${finalDay}` : parsedChapter.dayLabel,
        title: customTitle,
        chapter: parsedChapter.chapter || customTitle
      };

      let targetId;
      if (mode === 'merge' && mergeSelect && app.chapters[mergeSelect.value]) {
        const existing = app.chapters[mergeSelect.value];
        const merged = mergeIntoExistingChapter(existing, prepared);
        app.chapters[existing.id] = merged;
        targetId = existing.id;
        showToast(`已追加合并到「${getChapterDisplay(merged).fullLabel}」`);
      } else {
        const safeCh = resolveUniqueChapterId(app.chapters, prepared);
        app.chapters[safeCh.id] = safeCh;
        targetId = safeCh.id;
        showToast(`已导入「${getChapterDisplay(safeCh).fullLabel}」`);
      }

      app.meta.activeChapterId = targetId;
      app.quizIndex = 0;
      await Promise.all([saveChapters(app.chapters), saveMeta(app.meta)]);
      closeSheet();
      app.activeTab = (app.chapters[targetId].practice?.length || app.chapters[targetId].past?.length) ? 'quiz' : 'study';
      render();
    };
  });

  return fillFromText;
}

function openAddQuestionSheet() {
  const chapters = getVisibleChapters();
  const chOpts = chapters.map((c) =>
    `<option value="${escapeHtml(c.id)}" ${c.id === app.meta.activeChapterId ? 'selected' : ''}>${escapeHtml(getChapterDisplay(c).fullLabel)}</option>`
  ).join('');

  openSheet('手动添加一道题', `
    <div class="field">
      <label class="field-label">放入任务 / 章节</label>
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
      const ch = resolveUniqueChapterId(app.chapters, parseChapterFromText(text));
      app.chapters[ch.id] = ch;
      app.meta.activeChapterId = ch.id;
      app.quizIndex = 0;
      await Promise.all([saveChapters(app.chapters), saveMeta(app.meta)]);
      app.activeTab = 'quiz';
      render();
      showToast(`已导入「${getChapterDisplay(ch).fullLabel}」`);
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
  if (app.activeTab !== 'quiz' && app.activeTab !== 'wrong') {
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

// ---------- Inline Mini-Quiz Support (Chapter 1 HTML + JSON miniQuiz) ----------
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
  const chosenArr = Array.from(box.querySelectorAll('.mini-opt.selected')).map((o) => o.dataset.key).sort();
  const chosen = chosenArr.join('');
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
      statusEl.textContent = '✅ 回答正确！';
      statusEl.style.color = 'var(--green)';
    } else if (ans.length > 1 && chosenArr.every((k) => ansSet.has(k))) {
      statusEl.textContent = `◐ 少选得分（+${chosenArr.length * 0.5}/2分，正确答案：${ans}）`;
      statusEl.style.color = 'var(--amber)';
    } else {
      statusEl.textContent = `❌ 你选了 ${chosen}，正确答案：${ans}`;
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
  applyStudyFontSize();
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
