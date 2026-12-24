/**
 * AI Prompt template, forgiving JSON extractor/normalizer,
 * and legacy Chapter HTML importer.
 */

export const AI_CHAPTER_PROMPT = `你是一位专业的职业资格考试教研与命题专家。请根据我发给你的资料（教材、讲义、笔记、图片或试卷），整理并生成一份可直接导入我刷题 App 的【标准 JSON】章节数据包（不要生成 HTML 网页）。

【严格输出要求】
1. 格式只用 JSON：请只输出一个完整的 \`\`\`json ... \`\`\` 代码块，不要在代码块外写多余解释（如果你支持生成可下载文件，也可以同时提供一个 .json 文件）。
2. 保证 100% 合法 JSON：正文中如需引号，请一律使用中文引号“”或「」，严禁在文字里直接出现未转义的英文双引号 "，也不要写注释或多余逗号。
3. 背诵遮罩语法：考点中的关键词、数字、时间、金额请用双花括号包裹，例如 {{3000万元以上}}，导入后 App 会自动变成可点击揭晓的「背诵遮罩」。
4. 全选项精析：每道题的 explain 必须写清楚【本题考查】、【逐项解析】（说明正确项为何对、每个错误项错在哪）以及【关联拓展/口诀】，换行请用 \\n。
5. 答案格式：单选题填单个大写字母（如 "C"），多选题按字母升序连续填写、不加空格（如 "ABE"）。
6. 按资料类型自动适配：
   - 如果我发的是【完整章节讲义/教材】：请完整生成 kaodian、flashcards、compareTable、practice、past 五个板块；
   - 如果我发的是【纯题目/试卷/错题截图】：把 kaodian、flashcards 留空数组 []，compareTable 设为 null，重点把所有题目按单选/多选整理到 practice（或真题放到 past）并配齐逐项解析。
7. id 必须用唯一英文或拼音（如 "fg_ch2"、"gl_ch1"），不要和已有章节重复。

【标准 JSON 模板（字段名不可更改）】
{
  "id": "fg_ch2",
  "subject": "法规",
  "title": "第二章 工程建设程序及组织实施模式",
  "subtitle": "核心考点精讲 · 巩固练习 · 历年真题",
  "kaodian": [
    {
      "id": "k1",
      "module": "模块一 · 工程建设程序",
      "code": "考点 1",
      "title": "考点标题",
      "keywords": ["关键词1", "关键词2"],
      "points": [
        "要点 1：重点数字或关键词用 {{背诵遮罩}} 标出",
        "要点 2：..."
      ],
      "quoteTitle": "对应法条或规范原文（没有就留空字符串）",
      "quoteText": "原文内容，重点也可用 {{遮罩}}",
      "memoryTip": "速记口诀或避坑提醒（没有就留空字符串）"
    }
  ],
  "flashcards": [
    {
      "tag": "速记卡 1 · 考点 1",
      "q": "正面提问",
      "a": "背面答案与口诀"
    }
  ],
  "compareTable": {
    "title": "易混考点对比表",
    "headers": ["对比项", "概念A", "概念B", "秒分铁律"],
    "rows": [
      ["对比点1", "说明A", "说明B", "区分口诀"]
    ]
  },
  "practice": [
    {
      "id": "p1",
      "label": "练 1",
      "type": "single",
      "meta": "考点 1",
      "stem": "单选题题干（　　）。",
      "options": ["A. 选项内容1", "B. 选项内容2", "C. 选项内容3", "D. 选项内容4"],
      "answer": "C",
      "explain": "【本题考查】...\\n【逐项解析】\\n• C 对：...\\n• A 错：...\\n• B 错：...\\n• D 错：...\\n【关联拓展】..."
    },
    {
      "id": "p2",
      "label": "练 2",
      "type": "multi",
      "meta": "考点 2 · 多选",
      "stem": "多选题题干（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4", "E. 选项5"],
      "answer": "ABE",
      "explain": "【本题考查】...\\n【逐项解析】\\n• A、B、E 对：...\\n• C、D 错：...\\n【关联拓展】..."
    }
  ],
  "past": [
    {
      "id": "r2025_1",
      "label": "2025 真题 1",
      "type": "single",
      "meta": "2025年真题 · 考点 1",
      "stem": "真题题干（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
      "answer": "B",
      "explain": "【本题考查】...\\n【逐项解析】..."
    }
  ]
}

请现在根据我发给你的资料，严格按上面的 JSON 模板输出完整章节包。`;

function slugifyId(title) {
  const hash = Array.from(title || 'chapter').reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 7);
  return 'ch_' + hash.toString(36) + '_' + Date.now().toString(36).slice(-4);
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

  const type = q.type === 'multi' || answer.length > 1 ? 'multi' : 'single';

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

export function normalizeChapterData(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('章节数据格式无效');
  }
  const title = String(raw.title || '未命名章节').trim();
  const rawId = String(raw.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const id = /[a-zA-Z0-9]{2,}/.test(rawId) ? rawId : slugifyId(title);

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
        code: String(k.code || `考点 ${i + 1}`).trim(),
        title: String(k.title || `考点 ${i + 1}`).trim(),
        keywords: Array.isArray(k.keywords) ? k.keywords.map(String) : [],
        points: Array.isArray(k.points) ? k.points.map(String) : [],
        quoteTitle: String(k.quoteTitle || '').trim(),
        quoteText: String(k.quoteText || '').trim(),
        memoryTip: String(k.memoryTip || '').trim(),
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

  let compareTable = null;
  if (raw.compareTable && Array.isArray(raw.compareTable.rows) && raw.compareTable.rows.length) {
    compareTable = {
      title: String(raw.compareTable.title || '易混考点对比').trim(),
      headers: Array.isArray(raw.compareTable.headers) ? raw.compareTable.headers.map(String) : [],
      rows: raw.compareTable.rows.map((r) => (Array.isArray(r) ? r.map(String) : []))
    };
  }

  if (!practice.length && !past.length && !kaodian.length && !flashcards.length) {
    throw new Error('没有识别到任何题目或考点，请检查导入内容');
  }

  return {
    id,
    subject: String(raw.subject || '题库').trim(),
    title,
    subtitle: String(raw.subtitle || '').trim(),
    builtIn: Boolean(raw.builtIn),
    deleted: false,
    updatedAt: Date.now(),
    kaodian,
    flashcards,
    compareTable,
    practice,
    past,
    pastExtraHtml: raw.pastExtraHtml ? String(raw.pastExtraHtml) : ''
  };
}

/**
 * Forgivingly extract JSON from raw AI reply text (handles markdown code fences, prose around JSON, trailing commas).
 */
export function parseChapterFromText(input) {
  const text = (input || '').trim();
  if (!text) throw new Error('请先粘贴 AI 生成的内容');

  // If user pasted an entire legacy HTML file
  if (text.startsWith('<!DOCTYPE html') || text.includes('const QUIZ_META =')) {
    return parseLegacyChapterHtml(text);
  }

  const candidates = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRegex.exec(text)) !== null) {
    candidates.push(m[1].trim());
  }

  const jsonStartMatch = text.match(/\{\s*"/);
  const lastBrace = text.lastIndexOf('}');
  if (jsonStartMatch && lastBrace > jsonStartMatch.index) {
    candidates.push(text.slice(jsonStartMatch.index, lastBrace + 1));
  }
  const firstBrace = text.indexOf('{');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(text);

  let lastErr = null;
  for (const cand of candidates) {
    try {
      const cleaned = cand
        .replace(/^\uFEFF/, '')
        .replace(/,\s*([}\]])/g, '$1'); // strip trailing commas
      const parsed = JSON.parse(cleaned);
      return normalizeChapterData(parsed);
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error('没有解析出合法的 JSON，请确认完整复制了 AI 的回复（' + (lastErr ? lastErr.message : '格式有误') + '）');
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

  // Extract QUIZ_META
  let practice = [];
  let past = [];
  const qmMatch = htmlText.match(/const\s+QUIZ_META\s*=\s*(\{[\s\S]*?\});\s*\n/);
  if (qmMatch) {
    const qm = JSON.parse(qmMatch[1]);
    practice = qm.practice || [];
    past = qm.past || [];
  }

  // Extract kaodian
  const kaodian = [];
  const studyContainer = doc.querySelector('#studyContainer');
  if (studyContainer) {
    let curMod = '';
    for (const child of Array.from(studyContainer.children)) {
      if (child.classList.contains('module-banner')) {
        const tag = child.querySelector('.m-tag')?.textContent?.trim() || '';
        const mt = child.querySelector('.m-title')?.textContent?.trim() || '';
        curMod = [tag, mt].filter(Boolean).join(' · ');
      } else if (child.classList.contains('kd-card')) {
        const kdId = (child.id || '').replace(/^kd-/, '') || `k${kaodian.length + 1}`;
        const code = child.querySelector('.kd-code')?.textContent?.trim() || `考点 ${kaodian.length + 1}`;
        const kdTitle = child.querySelector('.kd-title')?.textContent?.trim() || '';
        const bodyHtml = child.querySelector('.kd-body')?.innerHTML?.trim() || '';
        const keywords = (child.getAttribute('data-search') || '').split(/\s+/).filter(Boolean);
        kaodian.push({ id: kdId, module: curMod, code, title: kdTitle, keywords, bodyHtml });
      }
    }
  }

  // Extract flashcards
  const flashcards = [];
  doc.querySelectorAll('.fc-static-card').forEach((card, i) => {
    const tag = card.querySelector('.fc-tag')?.textContent?.trim() || `速记卡 ${i + 1}`;
    const q = card.querySelector('.fc-q')?.textContent?.trim() || '';
    const aHtml = card.querySelector('.fc-a')?.innerHTML?.trim() || '';
    if (q && aHtml) flashcards.push({ tag, q, aHtml });
  });

  // Extract compareTable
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
    title,
    subtitle,
    kaodian,
    flashcards,
    compareTable,
    practice,
    past,
    pastExtraHtml
  });
}
