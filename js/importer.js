/**
 * Gemini Scheduled Action prompt template, Day+Chapter normalizer,
 * forgiving JSON extractor, plain-text/Markdown quiz fallback parser,
 * chapter merge/dedupe helpers, and legacy Chapter HTML importer.
 */

export const SUBJECT_ORDER = ['法规', '合同', '目标控制', '案例'];

export const SUBJECT_PREFIX_MAP = {
  法规: 'fg',
  合同: 'ht',
  目标控制: 'mb',
  案例: 'al'
};

export function normalizeSubject(rawSubject, hintText = '') {
  const s = String(rawSubject || '').trim();
  const combined = `${s} ${hintText || ''}`;
  if (/合同/.test(s)) return '合同';
  if (/目标|进度|投资|质量控制|三控/.test(s)) return '目标控制';
  if (/案例/.test(s)) return '案例';
  if (/法规|概论|监理制度/.test(s)) return '法规';
  if (s && s !== '备考' && s !== '每日任务') return s;
  if (/合同管理|标准.*招标文件|施工合同|设计合同|材料设备采购/.test(combined)) return '合同';
  if (/目标控制|投资控制|进度控制|网络计划|双代号|时标网络|工程量清单|赢得值|流水施工/.test(combined)) return '目标控制';
  if (/案例分析/.test(combined)) return '案例';
  if (/法规|监理|建筑法|条例|50319|86号令|公司法|全过程工程咨询/.test(combined)) return '法规';
  return s || '法规';
}

export function getSubjectCodePrefix(subject) {
  const norm = normalizeSubject(subject);
  return SUBJECT_PREFIX_MAP[norm] || 'task';
}

export const GEMINI_DAILY_PROMPT = `【刷题 App 同步格式指令（请固定追加在每天推送的最末尾）】
请按今日学习进度推送简明导读，并在回复的【最末尾】附带一个完整合法的 \`\`\`json ... \`\`\` 代码块，供我一键复制导入手机刷题 App：

1. 唯一 ID 与多科目规范：subject 固定填 "法规" / "合同" / "目标控制" / "案例" 之一；id 必须带科目前缀与天数（如 "fg_day06_ch2_2"、"ht_day01_ch1"、"mb_day01_jd1"），严禁与历史重复。
2. 日期与标题：day 填第几天整数，dayLabel 填 "Day X"，date 填 YYYY-MM-DD，chapter 填 2027 官方教材对应章节名（如 "法规 · 第一章 工程监理及相关制度"），title 填今日主题，dailyGoal 用一句话写今日目标。
3. 100% 合法 JSON 且严禁省略：
   - 正文引号一律用中文“”或「」，严禁出现未转义英文双引号 "，不要写注释或尾逗号；
   - 计算公式与符号一律用 Unicode（× ÷ ² ³ ≤ ≥ →），严禁出现 LaTeX 反斜杠命令（如 \\times、\\frac）；
   - 严禁使用 "..."、"同上"、"详见正文" 省略任何题目、考点或解析，当日全部练习与真题必须全量输出。
4. 背诵遮罩与表格：考点中的数字、时限、金额、关键词用 {{遮罩内容}} 包裹；若某考点含对照表，可写入该考点的 tables 数组；若当日有多张易混对比/复盘总表，统一写入 compareTables 数组（手机端自动转为无横滑卡片）。
5. 题目与三段式全选项精析：
   - 单选题 type 填 "single"（4 选项 A~D，answer 填单个大写字母如 "C"）；多选题 type 填 "multi"（必须给足 5 选项 A~E，answer 按升序连写如 "ABE"）；
   - 真题放入 past 数组，meta 标注年份或 "真题母题·待核"（严禁编造真题年份与原卷题号）；
   - 每题（含以题促学 miniQuizzes）的 explain 必须写齐【本题考查】、【逐项解析】（逐一点明每个对/错选项原因）与【关联拓展】，换行用 \\n。

JSON 字段模板（字段名不可更改，无某项时留空数组 []）：
\`\`\`json
{
  "id": "fg_day06_ch2_2",
  "day": 6,
  "dayLabel": "Day 6",
  "date": "2026-12-28",
  "subject": "法规",
  "chapter": "第二章 工程监理相关法律法规及标准",
  "title": "第二章（2/4）招标投标法及实施条例 + 民法典合同编",
  "dailyGoal": "掌握招投标时限与禁止行为、民法典合同订立与违约责任，完成闭卷练习。",
  "kaodian": [
    {
      "id": "k1",
      "module": "模块一 · 招标投标法核心时限",
      "code": "考点 1",
      "title": "考点标题",
      "keywords": ["关键词1", "关键词2"],
      "points": ["要点 1：核心数字用 {{背诵遮罩}} 标出"],
      "tables": [
        {
          "title": "考点内对照表标题（无表则留空数组 []）",
          "headers": ["对比项", "法定要求", "常考陷阱"],
          "rows": [["发售招标文件", "不少于 {{5日}}", "误改为 5 个工作日"]]
        }
      ],
      "quoteTitle": "对应法条或规范原文（无则留空）",
      "quoteText": "原文内容，重点可用 {{遮罩}}",
      "memoryTip": "速记口诀或避坑提醒（无则留空）",
      "miniQuizzes": [
        {
          "title": "以题促学（单选）",
          "type": "single",
          "stem": "题干（　　）。",
          "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
          "answer": "C",
          "explain": "【本题考查】...\\n【逐项解析】\\n• C 对：...\\n• A 错：...\\n• B 错：...\\n• D 错：...\\n【关联拓展】..."
        }
      ]
    }
  ],
  "flashcards": [
    {
      "tag": "速记卡 1 · 考点 1",
      "q": "正面提问",
      "a": "背面答案与口诀（重点可用 {{遮罩}}）"
    }
  ],
  "compareTables": [
    {
      "title": "易混考点对比总表",
      "headers": ["对比项", "概念A", "概念B", "秒分铁律"],
      "rows": [["对比点1", "说明A", "说明B", "区分口诀"]]
    }
  ],
  "practice": [
    {
      "id": "p1",
      "label": "练 1",
      "type": "single",
      "meta": "考点 1",
      "stem": "单选题题干（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
      "answer": "C",
      "explain": "【本题考查】...\\n【逐项解析】\\n• C 对：...\\n• A 错：...\\n• B 错：...\\n• D 错：...\\n【关联拓展】..."
    },
    {
      "id": "p2",
      "label": "练 2",
      "type": "multi",
      "meta": "考点 1",
      "stem": "多选题题干（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4", "E. 选项5"],
      "answer": "ABE",
      "explain": "【本题考查】...\\n【逐项解析】\\n• A/B/E 对：...\\n• C 错：...\\n• D 错：...\\n【关联拓展】..."
    }
  ],
  "past": [
    {
      "id": "r1",
      "label": "真题 1",
      "type": "single",
      "meta": "真题母题·待核",
      "stem": "真题题干（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
      "answer": "B",
      "explain": "【本题考查】...\\n【逐项解析】\\n• B 对：...\\n• A 错：...\\n• C 错：...\\n• D 错：...\\n【关联拓展】..."
    }
  ]
}
\`\`\``;

// Backward-compatible export alias
export const AI_CHAPTER_PROMPT = GEMINI_DAILY_PROMPT;

function slugifyId(text) {
  const hash = Array.from(text || 'task').reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 7);
  return 'task_' + hash.toString(36) + '_' + Date.now().toString(36).slice(-4);
}

function parseDayNumber(raw) {
  if (typeof raw?.day === 'number' && Number.isFinite(raw.day) && raw.day > 0) {
    return Math.floor(raw.day);
  }
  const sources = [raw?.day, raw?.dayLabel, raw?.title, raw?.id].filter(Boolean).map(String);
  for (const s of sources) {
    let m = s.match(/day\s*[-_#]?\s*0*(\d+)/i);
    if (m) return parseInt(m[1], 10);
    m = s.match(/第\s*0*(\d+)\s*天/);
    if (m) return parseInt(m[1], 10);
    if (/^\d{1,3}$/.test(s.trim())) return parseInt(s.trim(), 10);
  }
  return null;
}

function stripLeadingDayPrefix(str) {
  return String(str || '')
    .replace(/^\s*(?:Day\s*0*\d+|第\s*0*\d+\s*天)\s*[·•:\-—：|\s]+/i, '')
    .trim();
}

function normalizeTableObject(t, defaultTitle = '') {
  if (!t || typeof t !== 'object') return null;
  const rows = Array.isArray(t.rows)
    ? t.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [])).filter((r) => r.length > 0)
    : [];
  if (!rows.length) return null;
  const headers = Array.isArray(t.headers) ? t.headers.map((h) => String(h ?? '').trim()) : [];
  return {
    title: String(t.title || defaultTitle).trim(),
    headers,
    rows
  };
}

function normalizeTableList(singleOrArr, extraArr, defaultTitle = '') {
  const list = [];
  const seen = new Set();
  const pushOne = (item) => {
    const norm = normalizeTableObject(item, defaultTitle);
    if (!norm) return;
    const key = `${norm.title}|${norm.headers.join(',')}|${norm.rows.length}|${(norm.rows[0] || []).join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(norm);
  };
  if (Array.isArray(extraArr)) extraArr.forEach(pushOne);
  else if (extraArr && typeof extraArr === 'object') pushOne(extraArr);
  if (Array.isArray(singleOrArr)) singleOrArr.forEach(pushOne);
  else if (singleOrArr && typeof singleOrArr === 'object') pushOne(singleOrArr);
  return list;
}

function normalizeQuestion(q, idx, prefix) {
  const rawAns = Array.isArray(q.answer) ? q.answer.join('') : String(q.answer || '');
  const answer = rawAns
    .toUpperCase()
    .replace(/[^A-F]/g, '')
    .split('')
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort()
    .join('');

  let options = [];
  if (Array.isArray(q.options)) {
    options = q.options.map((o) => String(o).trim()).filter(Boolean);
  } else if (q.options && typeof q.options === 'object') {
    options = Object.entries(q.options)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k.toUpperCase()}. ${String(v).trim()}`);
  }
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  options = options.map((opt, i) => {
    if (/^[A-F][.、．:\s]/i.test(opt)) return opt;
    return `${letters[i] || String.fromCharCode(65 + i)}. ${opt}`;
  });

  const type = q.type === 'multi' || answer.length > 1 || options.length >= 5 ? (q.type === 'single' && answer.length <= 1 ? 'single' : (q.type === 'multi' || answer.length > 1 ? 'multi' : 'single')) : 'single';

  return {
    id: String(q.id || `${prefix}${idx + 1}`).trim(),
    label: String(q.label || `${prefix === 'r' ? '真题' : '练'} ${idx + 1}`).trim(),
    type,
    meta: String(q.meta || '').trim(),
    stem: String(q.stem || q.question || '').trim(),
    options,
    answer,
    explain: String(q.explain || q.explanation || q.analysis || '').trim()
  };
}

function normalizeMiniQuizzes(rawMini) {
  if (!rawMini) return [];
  const arr = Array.isArray(rawMini) ? rawMini : [rawMini];
  return arr
    .map((mq, idx) => {
      const nq = normalizeQuestion(mq, idx, 'mq');
      if (!nq.stem || nq.options.length < 2) return null;
      return {
        ...nq,
        title: String(mq.title || (nq.type === 'multi' ? '以题促学（多选）' : '以题促学（单选）')).trim()
      };
    })
    .filter(Boolean);
}

export function normalizeChapterData(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('章节数据格式无效');
  }

  const day = parseDayNumber(raw);
  const dayLabel = day ? `Day ${day}` : String(raw.dayLabel || '').trim();
  const rawTitle = String(raw.title || raw.chapter || '未命名任务').trim();
  const cleanTitle = day ? (stripLeadingDayPrefix(rawTitle) || rawTitle) : rawTitle;
  const rawChapter = String(raw.chapter || '').trim();
  const chapter = rawChapter ? (day ? (stripLeadingDayPrefix(rawChapter) || rawChapter) : rawChapter) : cleanTitle;
  const subject = normalizeSubject(raw.subject, `${chapter} ${cleanTitle} ${raw.dailyGoal || ''}`);
  const subjPrefix = getSubjectCodePrefix(subject);

  const rawId = String(raw.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const id = /[a-zA-Z0-9]{2,}/.test(rawId)
    ? rawId
    : (day ? `${subjPrefix}_day${String(day).padStart(2, '0')}_${slugifyId(cleanTitle).slice(-6)}` : slugifyId(cleanTitle));

  const practiceSrc = Array.isArray(raw.practice)
    ? raw.practice
    : (Array.isArray(raw.questions) ? raw.questions : []);
  const practice = practiceSrc
    .map((q, i) => normalizeQuestion(q, i, 'p'))
    .filter((q) => q.stem && q.options.length >= 2);
  const past = Array.isArray(raw.past)
    ? raw.past.map((q, i) => normalizeQuestion(q, i, 'r')).filter((q) => q.stem && q.options.length >= 2)
    : [];

  const kaodian = Array.isArray(raw.kaodian)
    ? raw.kaodian.map((k, i) => ({
        id: String(k.id || `k${i + 1}`).trim(),
        module: String(k.module || '').trim(),
        moduleSub: String(k.moduleSub || '').trim(),
        code: String(k.code || `考点 ${i + 1}`).trim(),
        title: String(k.title || `考点 ${i + 1}`).trim(),
        keywords: Array.isArray(k.keywords) ? k.keywords.map(String) : [],
        points: Array.isArray(k.points) ? k.points.map(String) : [],
        tables: normalizeTableList(k.table, k.tables),
        quoteTitle: String(k.quoteTitle || '').trim(),
        quoteText: String(k.quoteText || '').trim(),
        memoryTip: String(k.memoryTip || '').trim(),
        miniQuizzes: normalizeMiniQuizzes(k.miniQuizzes || k.miniQuiz),
        bodyHtml: k.bodyHtml ? String(k.bodyHtml) : ''
      }))
    : [];

  const flashcards = Array.isArray(raw.flashcards)
    ? raw.flashcards
        .map((fc, i) => ({
          tag: String(fc.tag || `速记卡 ${i + 1}`).trim(),
          q: String(fc.q || fc.question || '').trim(),
          a: fc.a ? String(fc.a).trim() : (fc.answer ? String(fc.answer).trim() : ''),
          aHtml: fc.aHtml ? String(fc.aHtml) : ''
        }))
        .filter((fc) => fc.q && (fc.a || fc.aHtml))
    : [];

  const compareTables = normalizeTableList(raw.compareTable, raw.compareTables, '易混考点对比总表');
  const compareTable = compareTables.length ? compareTables[0] : null;

  if (!practice.length && !past.length && !kaodian.length && !flashcards.length && !compareTables.length) {
    throw new Error('没有识别到任何题目、考点或表格，请检查导入内容');
  }

  return {
    id,
    day: day || null,
    dayLabel: dayLabel || '',
    date: String(raw.date || '').trim(),
    subject,
    chapter,
    title: cleanTitle,
    dailyGoal: String(raw.dailyGoal || raw.summary || '').trim(),
    subtitle: String(raw.subtitle || '').trim(),
    builtIn: Boolean(raw.builtIn),
    deleted: false,
    importSource: raw.importSource || 'json',
    updatedAt: Date.now(),
    kaodian,
    flashcards,
    compareTable,
    compareTables,
    practice,
    past,
    pastExtraHtml: raw.pastExtraHtml ? String(raw.pastExtraHtml) : ''
  };
}

/**
 * Prevent accidental overwrite when importing a new Day whose id collides with an existing entry.
 */
export function resolveUniqueChapterId(existingMap, chapter) {
  if (!existingMap || !existingMap[chapter.id] || existingMap[chapter.id].deleted) {
    return chapter;
  }
  const subjPrefix = getSubjectCodePrefix(chapter.subject);
  const base = chapter.day ? `${subjPrefix}_day${String(chapter.day).padStart(2, '0')}` : chapter.id;
  let suffix = 2;
  let nextId = `${base}_${Date.now().toString(36).slice(-4)}`;
  while (existingMap[nextId] && !existingMap[nextId].deleted) {
    nextId = `${base}_${suffix++}`;
  }
  return { ...chapter, id: nextId };
}

/**
 * Append/merge incoming task content into an existing chapter/day with smart deduplication.
 */
export function mergeIntoExistingChapter(existing, incoming) {
  const dedupeQuestions = (baseArr, addArr, prefix) => {
    const out = (baseArr || []).slice();
    const seenStems = new Set(out.map((q) => q.stem.replace(/\s+/g, '')));
    const seenIds = new Set(out.map((q) => q.id));
    for (const q of addArr || []) {
      const normStem = (q.stem || '').replace(/\s+/g, '');
      if (!normStem || seenStems.has(normStem)) continue;
      let qid = q.id;
      if (seenIds.has(qid)) qid = `${prefix}_${Date.now().toString(36).slice(-3)}_${out.length + 1}`;
      seenIds.add(qid);
      seenStems.add(normStem);
      out.push({ ...q, id: qid });
    }
    return out;
  };

  const mergedKaodian = (existing.kaodian || []).slice();
  const seenKdTitles = new Set(mergedKaodian.map((k) => (k.title || '').trim()));
  for (const k of incoming.kaodian || []) {
    if (!seenKdTitles.has((k.title || '').trim())) {
      seenKdTitles.add((k.title || '').trim());
      mergedKaodian.push({
        ...k,
        id: mergedKaodian.some((x) => x.id === k.id) ? `k_${mergedKaodian.length + 1}_${Date.now().toString(36).slice(-2)}` : k.id
      });
    }
  }

  const mergedFlashcards = (existing.flashcards || []).slice();
  const seenFcQ = new Set(mergedFlashcards.map((f) => (f.q || '').trim()));
  for (const fc of incoming.flashcards || []) {
    if (!seenFcQ.has((fc.q || '').trim())) {
      seenFcQ.add((fc.q || '').trim());
      mergedFlashcards.push(fc);
    }
  }

  const baseTables = normalizeTableList(existing.compareTable, existing.compareTables);
  const addTables = normalizeTableList(incoming.compareTable, incoming.compareTables);
  const mergedCompareTables = baseTables.slice();
  const seenTableKeys = new Set(baseTables.map((t) => `${t.title}|${(t.headers || []).join(',')}|${t.rows.length}`));
  for (const t of addTables) {
    const key = `${t.title}|${(t.headers || []).join(',')}|${t.rows.length}`;
    if (!seenTableKeys.has(key)) {
      seenTableKeys.add(key);
      mergedCompareTables.push(t);
    }
  }

  return {
    ...existing,
    kaodian: mergedKaodian,
    flashcards: mergedFlashcards,
    compareTables: mergedCompareTables,
    compareTable: mergedCompareTables[0] || null,
    practice: dedupeQuestions(existing.practice, incoming.practice, 'p'),
    past: dedupeQuestions(existing.past, incoming.past, 'r'),
    dailyGoal: existing.dailyGoal || incoming.dailyGoal || '',
    updatedAt: Date.now()
  };
}

/**
 * Fallback parser for plain-text / Markdown Gemini daily pushes (no JSON required).
 * Handles inline answers/explanations AND bottom-grouped answer keys.
 */
export function parsePlainTextDailyTask(rawInput) {
  const cleanText = String(rawInput || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();

  const lines = cleanText.split('\n');

  // 1. Detect Day & Chapter title from top lines
  let day = null;
  let chapterTitle = '';
  let dailyGoal = '';
  for (const rawLine of lines.slice(0, 15)) {
    const line = rawLine.replace(/^[#>*\s]+/, '').replace(/\*\*/g, '').trim();
    if (!line) continue;
    if (!day) {
      const dm = line.match(/(?:Day\s*0*(\d+)|第\s*0*(\d+)\s*天)/i);
      if (dm) day = parseInt(dm[1] || dm[2], 10);
    }
    if (!chapterTitle && /第[一二三四五六七八九十百\d]+章/.test(line)) {
      chapterTitle = stripLeadingDayPrefix(line).replace(/^【[^】]+】\s*/, '').slice(0, 48);
    }
    if (!dailyGoal && /^(?:今日目标|学习目标|今日任务|学习计划)[：:]/.test(line)) {
      dailyGoal = line.replace(/^(?:今日目标|学习目标|今日任务|学习计划)[：:]\s*/, '').trim();
    }
  }
  if (!chapterTitle) {
    const firstHeading = lines
      .map((l) => l.replace(/^[#>*\s]+/, '').replace(/\*\*/g, '').trim())
      .find((l) => l.length >= 4 && l.length <= 60 && !/^(\d+[.、）)]|A[.、])/.test(l));
    chapterTitle = stripLeadingDayPrefix(firstHeading || 'Gemini 今日练习').slice(0, 48);
  }

  // 2. Check for a bottom answer-key section
  let quizSection = cleanText;
  let answerKeySection = '';
  const ansHeaderMatch = cleanText.match(/\n(?:#{1,4}\s*|\*{0,2}|【)?(?:(?:参考|标准)?答案(?:与解析|及解析|汇总|详解)?)(?:】|\*{0,2})?[：:\s]*\n([\s\S]+)$/);
  if (ansHeaderMatch && ansHeaderMatch.index > 60) {
    // Only split if the text BEFORE ansHeaderMatch already contains multiple options (A. / B.)
    const beforePart = cleanText.slice(0, ansHeaderMatch.index);
    if ((beforePart.match(/(?:^|\n)\s*[A-D][.、．:：)）]/gm) || []).length >= 2) {
      quizSection = beforePart;
      answerKeySection = ansHeaderMatch[1];
    }
  }

  // 3. Parse questions from quizSection
  const qLines = quizSection.split('\n');
  const questions = [];
  const introBulletPoints = [];
  let curQ = null;
  let inExplain = false;
  let currentKind = 'practice';

  const flushQ = () => {
    if (!curQ) return;
    curQ.stem = curQ.stem.trim();
    curQ.explain = curQ.explain.trim();
    if (curQ.stem && curQ.options.length >= 2) {
      questions.push(curQ);
    }
    curQ = null;
    inExplain = false;
  };

  const splitInlineOptions = (str) => {
    // Handle single line containing multiple options like "A. xxx  B. yyy  C. zzz"
    const parts = str.split(/(?=(?:^|\s{2,}|\t)[A-F][.、．:：)）]\s*)/);
    return parts.map((p) => p.trim()).filter((p) => /^[A-F][.、．:：)）]\s*\S/.test(p));
  };

  for (const rawLine of qLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const plain = trimmed.replace(/\*\*/g, '').replace(/^#+\s*/, '').trim();

    if (/历年真题|真题演练|真题实战/.test(plain) && plain.length < 24) {
      currentKind = 'past';
      continue;
    }
    if (/巩固练习|随堂练习|今日练习|习题集|选择题/.test(plain) && plain.length < 24) {
      currentKind = 'practice';
      continue;
    }

    // Question start: e.g. "1. 题干", "1、题干", "第1题 题干", "【单选】1. 题干", "（1）题干"
    const qStart = plain.match(/^(?:(?:【[^】]{1,10}】|\[[^\]]{1,10}\])\s*)?(?:第\s*)?(\d{1,3})\s*(?:题\s*)?[.、．)）:：\s]\s*(.+)$/);
    const isLikelyQuestionStart = qStart && !/^[A-F][.、．)）:：]/.test(plain) && (
      curQ === null ||
      curQ.options.length >= 2 ||
      /（\s*）|\(\s*\)|下列|根据|关于|属于|说法|的是|的有/.test(qStart[2])
    );

    if (isLikelyQuestionStart && (!inExplain || curQ?.options.length >= 2)) {
      // Avoid mis-parsing numbered points inside an explanation unless it really looks like next question
      const nextNum = parseInt(qStart[1], 10);
      const prevNum = curQ ? curQ._num : 0;
      const sequential = !curQ || nextNum === prevNum + 1 || (curQ.options.length >= 2 && nextNum >= 1);
      if (sequential) {
        flushQ();
        const isMultiHint = /多选|多项|的有[（(]|下列.*有[（(]/.test(plain);
        curQ = {
          _num: nextNum,
          _kind: currentKind,
          id: `t${nextNum}`,
          label: `${currentKind === 'past' ? '真题' : '练'} ${nextNum}`,
          type: isMultiHint ? 'multi' : 'single',
          meta: day ? `Day ${day}` : 'Gemini 推送',
          stem: qStart[2].replace(/^(?:（|\()?(?:单选题|多选题|单选|多选)(?:）|\))?[：:\s]*/, '').trim(),
          options: [],
          answer: '',
          explain: ''
        };
        continue;
      }
    }

    if (!curQ) {
      // Collect pre-question bullet points as brief study notes
      if (/^[-•·*]\s+\S/.test(trimmed) && plain.length >= 6) {
        introBulletPoints.push(plain.replace(/^[-•·*]\s+/, ''));
      }
      continue;
    }

    // Inline answer line
    const ansMatch = plain.match(/^(?:【?(?:参考)?(?:正确)?答案】?)\s*[：:]\s*([A-F,\s、和与]+)(.*)$/i);
    if (ansMatch) {
      curQ.answer = ansMatch[1].toUpperCase().replace(/[^A-F]/g, '').split('').sort().join('');
      if (curQ.answer.length > 1) curQ.type = 'multi';
      const rest = (ansMatch[2] || '').replace(/^[；;，,\s]*(?:【?(?:答案)?解析】?[：:]?\s*)?/, '').trim();
      if (rest) {
        curQ.explain += (curQ.explain ? '\n' : '') + rest;
        inExplain = true;
      }
      continue;
    }

    // Inline explanation start
    const expMatch = plain.match(/^(?:【?(?:答案|逐项|题目)?解析】?|【本题考查】|破题点拨|考点解析)\s*[：:]?\s*(.*)$/);
    if (expMatch) {
      inExplain = true;
      if (expMatch[1]) {
        curQ.explain += (curQ.explain ? '\n' : '') + expMatch[1];
      }
      continue;
    }

    // Option line(s)
    if (!inExplain && /^[A-F][.、．:：)）]\s*\S/i.test(plain)) {
      const splitOpts = splitInlineOptions(plain);
      if (splitOpts.length > 1) {
        splitOpts.forEach((o) => curQ.options.push(o.replace(/^([A-F])[.、．:：)）]\s*/i, (_, k) => `${k.toUpperCase()}. `)));
      } else {
        curQ.options.push(plain.replace(/^([A-F])[.、．:：)）]\s*/i, (_, k) => `${k.toUpperCase()}. `));
      }
      continue;
    }

    // Continuation line
    if (inExplain) {
      curQ.explain += (curQ.explain ? '\n' : '') + plain;
    } else if (curQ.options.length > 0) {
      curQ.options[curQ.options.length - 1] += ' ' + plain;
    } else {
      curQ.stem += ' ' + plain;
    }
  }
  flushQ();

  // 4. Match bottom answer key section back to questions
  if (answerKeySection && questions.length) {
    const keyLines = answerKeySection.split('\n');
    let curAnsNum = null;
    const ansMap = new Map();
    for (const rawLine of keyLines) {
      const plain = rawLine.replace(/\*\*/g, '').trim();
      if (!plain) continue;
      const m = plain.match(/^(?:第\s*)?(\d{1,3})\s*(?:题)?[.、．)）:：\s]+(?:(?:参考|正确)?答案[：:]?\s*)?([A-F]{1,6})(?:(?:\s+|[（(【：:，,。.\-—]\s*)([\s\S]*))?$/i);
      if (m) {
        curAnsNum = parseInt(m[1], 10);
        const ans = m[2].toUpperCase().replace(/[^A-F]/g, '').split('').sort().join('');
        const exp = (m[3] || '').replace(/^[）)】\s]+/, '').replace(/^(?:【?(?:答案)?解析】?[：:]\s*)/, '').trim();
        ansMap.set(curAnsNum, { answer: ans, explain: exp });
      } else if (curAnsNum !== null && ansMap.has(curAnsNum)) {
        const prev = ansMap.get(curAnsNum);
        prev.explain = (prev.explain ? prev.explain + '\n' : '') + plain.replace(/^(?:【?解析】?[：:]\s*)/, '');
      }
    }
    questions.forEach((q, idx) => {
      const matched = ansMap.get(q._num) || ansMap.get(idx + 1);
      if (matched) {
        if (!q.answer && matched.answer) {
          q.answer = matched.answer;
          if (q.answer.length > 1) q.type = 'multi';
        }
        if (!q.explain && matched.explain) {
          q.explain = matched.explain;
        }
      }
    });
  }

  const practice = questions.filter((q) => q._kind !== 'past');
  const past = questions.filter((q) => q._kind === 'past');
  const kaodian = introBulletPoints.length >= 2
    ? [{
        id: 'k1',
        module: day ? `Day ${day} · 今日核心要点` : '今日核心要点',
        code: '要点汇总',
        title: chapterTitle,
        keywords: [],
        points: introBulletPoints.slice(0, 20),
        quoteTitle: '',
        quoteText: '',
        memoryTip: ''
      }]
    : [];

  if (!practice.length && !past.length) {
    throw new Error('未识别到标准 JSON 或选择题文本（请确保包含题干与 A/B/C/D 选项，或在 Gemini 定时任务末尾加上格式指令）');
  }

  return normalizeChapterData({
    day,
    dayLabel: day ? `Day ${day}` : '',
    subject: normalizeSubject('', `${chapterTitle} ${dailyGoal} ${cleanText.slice(0, 600)}`),
    chapter: chapterTitle,
    title: chapterTitle,
    dailyGoal,
    kaodian,
    flashcards: [],
    compareTable: null,
    practice,
    past,
    importSource: 'text'
  });
}

const LATEX_INLINE_REPLACERS = [
  ['times', '×'],
  ['div', '÷'],
  ['leq', '≤'],
  ['geq', '≥'],
  ['approx', '≈'],
  ['rightarrow', '→'],
  ['cdot', '·'],
  ['pm', '±'],
  ['neq', '≠']
];

/**
 * String-aware forgiving JSON sanitizer:
 * - Escapes bare newlines/tabs inside JSON strings
 * - Replaces accidental LaTeX math escapes (\times, \div, etc.) with Unicode
 * - Escapes invalid backslash sequences inside strings so JSON.parse won't crash
 * - Strips JS comments and trailing commas outside strings
 */
export function sanitizeJsonCandidate(raw) {
  const src = String(raw || '').replace(/^\uFEFF/, '').replace(/[\u200B-\u200D]/g, '');
  let out = '';
  let inString = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (inString) {
      if (ch === '"') {
        inString = false;
        out += ch;
        i++;
        continue;
      }
      if (ch === '\r') {
        if (src[i + 1] === '\n') i++;
        out += '\\n';
        i++;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        i++;
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        i++;
        continue;
      }
      if (ch === '\\') {
        const next = src[i + 1];
        if (next === undefined) {
          out += '\\\\';
          i++;
          continue;
        }
        // Check accidental LaTeX math symbols like \times, \div, \leq
        let matchedLatex = false;
        for (const [cmd, sym] of LATEX_INLINE_REPLACERS) {
          if (src.startsWith(cmd, i + 1)) {
            const after = src[i + 1 + cmd.length];
            if (!after || !/[a-zA-Z]/.test(after)) {
              out += sym;
              i += 1 + cmd.length;
              matchedLatex = true;
              break;
            }
          }
        }
        if (matchedLatex) continue;

        // Protect \frac, \text, \beta, \begin, \end from turning into \f / \t / \b control chars
        const latexCtrl = src.slice(i + 1).match(/^(frac|text|beta|boxed|begin|end)(?![a-zA-Z])/);
        if (latexCtrl) {
          out += '\\\\' + latexCtrl[1];
          i += 1 + latexCtrl[1].length;
          continue;
        }

        if ('"\\/bfnrt'.includes(next)) {
          out += '\\' + next;
          i += 2;
          continue;
        }
        if (next === 'u' && /^[0-9a-fA-F]{4}/.test(src.slice(i + 2, i + 6))) {
          out += src.slice(i, i + 6);
          i += 6;
          continue;
        }
        // Invalid escape sequence -> escape the backslash itself
        out += '\\\\' + next;
        i += 2;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        out += ' ';
        i++;
        continue;
      }
      out += ch;
      i++;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        i++;
        continue;
      }
      // Strip // line comments outside strings
      if (ch === '/' && src[i + 1] === '/') {
        i += 2;
        while (i < src.length && src[i] !== '\n') i++;
        continue;
      }
      // Strip /* block comments */ outside strings
      if (ch === '/' && src[i + 1] === '*') {
        i += 2;
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function isLikelyTruncatedJson(text) {
  const s = String(text || '');
  const hasOpenFence = /```json\s*\{[\s\S]+$/i.test(s) && !/```json\s*\{[\s\S]+```/i.test(s);
  if (hasOpenFence) return true;
  const startIdx = s.search(/\{\s*"(?:id|day|dayLabel|title|chapter|subject|kaodian|practice|questions)"/);
  if (startIdx === -1) return false;
  const slice = s.slice(startIdx);
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
    }
  }
  return inStr || depth > 0;
}

/**
 * Dual-channel parser:
 * 1) Legacy standalone HTML
 * 2) Standard JSON (inside code fences or mixed with prose, with forgiving sanitizer)
 * 3) Plain-text / Markdown Gemini daily push fallback
 */
export function parseChapterFromText(input) {
  const text = (input || '').trim();
  if (!text) throw new Error('请先粘贴 Gemini 推送的内容');

  // Channel 0: Legacy standalone HTML file
  if (text.startsWith('<!DOCTYPE html') || text.includes('const QUIZ_META =')) {
    return parseLegacyChapterHtml(text);
  }

  // Channel 1: Extract JSON code blocks or object from reply
  const candidates = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRegex.exec(text)) !== null) {
    candidates.push(m[1].trim());
  }

  // Prefer the LAST valid JSON object (since Gemini writes study plan prose first and JSON at the end!)
  const jsonStarts = [];
  const startRegex = /\{\s*"(?:id|day|dayLabel|title|chapter|subject|kaodian|practice|questions)"/g;
  while ((m = startRegex.exec(text)) !== null) {
    jsonStarts.push(m.index);
  }
  const lastBrace = text.lastIndexOf('}');
  for (let i = jsonStarts.length - 1; i >= 0; i--) {
    if (lastBrace > jsonStarts[i]) {
      candidates.push(text.slice(jsonStarts[i], lastBrace + 1));
    }
  }
  const firstBrace = text.indexOf('{');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(text);

  let jsonErr = null;
  for (const cand of candidates) {
    if (!cand || cand[0] !== '{') continue;
    const attempts = [
      sanitizeJsonCandidate(cand),
      cand.replace(/^\uFEFF/, '')
    ];
    for (const attempt of attempts) {
      try {
        const parsed = JSON.parse(attempt);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return normalizeChapterData({ ...parsed, importSource: 'json' });
        }
      } catch (e) {
        jsonErr = e;
      }
    }
  }

  // Channel 2: Plain-text / Markdown fallback parser
  try {
    return parsePlainTextDailyTask(text);
  } catch (textErr) {
    if (isLikelyTruncatedJson(text)) {
      throw new Error('检测到文末 JSON 代码块不完整（可能因 Gemini 单次回复过长被截断）。请让 Gemini 单独重新输出本天的完整 JSON 代码块后再粘贴。');
    }
    const looksLikeBrokenJson = /```json|"(?:practice|kaodian|questions)"\s*:/.test(text);
    if (looksLikeBrokenJson && jsonErr) {
      throw new Error('检测到 JSON 但格式有语法错误（可能混入了未转义英文双引号或缺少括号）：' + jsonErr.message);
    }
    throw textErr;
  }
}

/**
 * Parse legacy standalone chapter HTML (same structure as the user's Chapter 1 HTML).
 */
export function parseLegacyChapterHtml(htmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText, 'text/html');

  const h1 = doc.querySelector('.topbar h1, h1');
  const title = h1 ? h1.textContent.replace(/·\s*交互式.*$/, '').trim() : '导入的章节';
  const subtitleEl = doc.querySelector('.subtitle');
  const subtitle = subtitleEl ? subtitleEl.textContent.trim() : '';

  let practice = [];
  let past = [];
  const qmMatch = htmlText.match(/const\s+QUIZ_META\s*=\s*(\{[\s\S]*?\});\s*\n/);
  if (qmMatch) {
    const qm = JSON.parse(qmMatch[1]);
    practice = qm.practice || [];
    past = qm.past || [];
  }

  const kaodian = [];
  const studyContainer = doc.querySelector('#studyContainer');
  if (studyContainer) {
    let curMod = '';
    let curModSub = '';
    for (const child of Array.from(studyContainer.children)) {
      if (child.classList.contains('module-banner')) {
        const tag = child.querySelector('.m-tag')?.textContent?.trim() || '';
        const mt = child.querySelector('.m-title')?.textContent?.trim() || '';
        curModSub = child.querySelector('.m-sub')?.textContent?.trim() || '';
        curMod = [tag, mt].filter(Boolean).join(' · ');
      } else if (child.classList.contains('kd-card')) {
        const kdId = (child.id || '').replace(/^kd-/, '') || `k${kaodian.length + 1}`;
        const code = child.querySelector('.kd-code')?.textContent?.trim() || `考点 ${kaodian.length + 1}`;
        const kdTitle = child.querySelector('.kd-title')?.textContent?.trim() || '';
        const bodyHtml = child.querySelector('.kd-body')?.innerHTML?.trim() || '';
        const keywords = (child.getAttribute('data-search') || '').split(/\s+/).filter(Boolean);
        kaodian.push({ id: kdId, module: curMod, moduleSub: curModSub, code, title: kdTitle, keywords, bodyHtml });
      }
    }
  }

  const flashcards = [];
  doc.querySelectorAll('.fc-static-card').forEach((card, i) => {
    const tag = card.querySelector('.fc-tag')?.textContent?.trim() || `速记卡 ${i + 1}`;
    const q = card.querySelector('.fc-q')?.textContent?.trim() || '';
    const aHtml = card.querySelector('.fc-a')?.innerHTML?.trim() || '';
    if (q && aHtml) flashcards.push({ tag, q, aHtml });
  });

  let compareTable = null;
  const cmp = doc.querySelector('#compareContainer');
  if (cmp) {
    const ctitle = cmp.querySelector('.m-title')?.textContent?.trim() || '易混考点对比';
    const headers = Array.from(cmp.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    const rows = Array.from(cmp.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.innerHTML.trim())
    );
    if (rows.length) compareTable = { title: ctitle, headers, rows };
  }

  const pastExtraHtml = doc.querySelector('#pastExtraContainer')?.innerHTML?.trim() || '';

  return normalizeChapterData({
    id: slugifyId(title),
    subject: '法规',
    chapter: title,
    title,
    subtitle,
    kaodian,
    flashcards,
    compareTable,
    practice,
    past,
    pastExtraHtml,
    importSource: 'html'
  });
}
