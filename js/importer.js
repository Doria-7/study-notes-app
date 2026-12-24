/**
 * AI Prompt template, forgiving JSON extractor/normalizer,
 * and legacy Chapter HTML importer.
 */

export const AI_CHAPTER_PROMPT = `你是一位专业的职业资格考试教研与命题专家。请根据我上传的资料（教材、讲义、笔记或试卷），整理并生成一份可直接导入我刷题 App 的标准 JSON 章节包。

【输出要求】
1. 只输出一个完整的 \`\`\`json ... \`\`\` 代码块，不要在代码块外写多余解释。
2. 保证是合法 JSON：正文中如需引号请使用中文引号“”或「」，不要出现未转义的英文双引号。
3. 考点里的核心关键词、易考数字用双花括号包裹，例如 {{3000万元以上}}，App 会自动变成「背诵遮罩」。
4. 每道题的解析请写清楚【本题考查】、【逐项解析】（说明正确项为何对、每个错项错在哪）和【关联拓展/口诀】。
5. 多选题答案按字母升序排列且不加空格（如 "ABE"）。
6. 如果我上传的是「完整讲义」，请完整生成 kaodian、flashcards、compareTable、practice、past；如果我上传的只是「纯题目/试卷」，可以把 kaodian、flashcards 留空数组 []、compareTable 设为 null，重点整理所有题目和逐项解析。

【JSON 模板】
{
  "id": "唯一英文ID，如 fg_ch2",
  "subject": "科目名，如 法规",
  "title": "章节标题，如 第二章 工程建设程序",
  "subtitle": "简短副标题",
  "kaodian": [
    {
      "id": "k1",
      "module": "模块一 · 模块标题",
      "code": "考点 1",
      "title": "考点标题",
      "keywords": ["关键词1", "关键词2"],
      "points": [
        "要点 1：重点词用 {{背诵遮罩}} 标出",
        "要点 2：..."
      ],
      "quoteTitle": "对应法条/规范原文（没有可留空）",
      "quoteText": "原文内容",
      "memoryTip": "速记口诀或避坑提醒（没有可留空）"
    }
  ],
  "flashcards": [
    {
      "tag": "速记卡 1 · 考点 1",
      "q": "提问内容",
      "a": "背面答案与口诀"
    }
  ],
  "compareTable": {
    "title": "易混考点对比表",
    "headers": ["对比项", "左侧概念", "右侧概念", "区分铁律"],
    "rows": [
      ["对比点1", "说明A", "说明B", "秒分口诀"]
    ]
  },
  "practice": [
    {
      "id": "p1",
      "label": "练 1",
      "type": "single",
      "meta": "考点 1",
      "stem": "题干内容（　　）。",
      "options": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
      "answer": "C",
      "explain": "【本题考查】...\\n【逐项解析】\\n• C 对：...\\n• A 错：...\\n【关联拓展】..."
    },
    {
      "id": "p2",
      "label": "练 2",
      "type": "multi",
      "meta": "考点 2 · 多选",
      "stem": "多选题干（　　）。",
      "options": ["A. ...", "B. ...", "C. ...", "D. ...", "E. ..."],
      "answer": "ABE",
      "explain": "【本题考查】...\\n【逐项解析】..."
    }
  ],
  "past": [
    {
      "id": "r2025_1",
      "label": "2025 真题 1",
      "type": "single",
      "meta": "2025年真题 · 考点 1",
      "stem": "真题题干（　　）。",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "answer": "B",
      "explain": "【本题考查】...\\n【逐项解析】..."
    }
  ]
}

请根据我发给你的文件生成这份章节 JSON。`;

function slugifyId(title) {
  const hash = Array.from(title || 'chapter').reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 7);
  return 'ch_' + hash.toString(36) + '_' + Date.now().toString(36).slice(-4);
}

function normalizeQuestion(q, idx, prefix) {
  const answer = String(q.answer || '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .split('')
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort()
    .join('');

  let options = Array.isArray(q.options) ? q.options.map((o) => String(o).trim()).filter(Boolean) : [];
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  options = options.map((opt, i) => {
    if (/^[A-F][.、．\s]/i.test(opt)) return opt;
    return `${letters[i] || String.fromCharCode(65 + i)}. ${opt}`;
  });

  const type = q.type === 'multi' || answer.length > 1 ? 'multi' : 'single';

  return {
    id: String(q.id || `${prefix}${idx + 1}`).trim(),
    label: String(q.label || `${prefix === 'r' ? '真题' : '练'} ${idx + 1}`).trim(),
    type,
    meta: String(q.meta || '').trim(),
    stem: String(q.stem || '').trim(),
    options,
    answer,
    explain: String(q.explain || '').trim()
  };
}

export function normalizeChapterData(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('章节数据格式无效');
  }
  const title = String(raw.title || '未命名章节').trim();
  const id = String(raw.id || slugifyId(title))
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');

  const practice = Array.isArray(raw.practice)
    ? raw.practice.map((q, i) => normalizeQuestion(q, i, 'p')).filter((q) => q.stem && q.options.length >= 2)
    : [];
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
          q: String(fc.q || '').trim(),
          a: fc.a ? String(fc.a).trim() : '',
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

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(text);

  let lastErr = null;
  for (const cand of candidates) {
    try {
      const cleaned = cand
        .replace(/,\s*([}\]])/g, '$1') // strip trailing commas
        .replace(/^\uFEFF/, '');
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
