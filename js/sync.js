/**
 * GitHub REST API two-way smart sync & one-line binding code codec.
 * Syncs two files in the configured GitHub repository (recommended: a dedicated Private repo):
 *  - sync/chapters.json
 *  - sync/progress.json
 */

const BIND_PREFIX = 'STUDY1-';

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function cleanAscii(str) {
  return String(str || '').replace(/[^\x21-\x7E]/g, '').trim();
}

export function encodeBindingCode(config) {
  const payload = {
    o: cleanAscii(config.owner),
    r: cleanAscii(config.repo),
    b: cleanAscii(config.branch) || 'main',
    t: cleanAscii(config.token)
  };
  if (!payload.o || !payload.r || !payload.t) {
    throw new Error('请填完整用户名、数据仓库名和令牌');
  }
  return BIND_PREFIX + utf8ToBase64(JSON.stringify(payload));
}

export function decodeBindingCode(raw) {
  const trimmed = String(raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const match = trimmed.match(/study1\s*[-:：]\s*([A-Za-z0-9+/=_-]+)/i);
  if (!match) {
    throw new Error('口令格式不对，请确认完整复制了绑定口令');
  }
  const tokenStr = match[1];
  let obj;
  try {
    obj = JSON.parse(base64ToUtf8(tokenStr));
  } catch {
    throw new Error('口令解析失败，请检查是否复制完整');
  }
  if (!obj.o || !obj.r || !obj.t) {
    throw new Error('口令缺少必要信息');
  }
  return {
    owner: cleanAscii(obj.o),
    repo: cleanAscii(obj.r),
    branch: cleanAscii(obj.b) || 'main',
    token: cleanAscii(obj.t)
  };
}

async function parseErrorDetail(res) {
  try {
    const j = await res.json();
    if (j && j.message) return j.message;
  } catch {}
  return '';
}

async function githubFetch(config, path, options = {}) {
  const owner = cleanAscii(config.owner);
  const repo = cleanAscii(config.repo);
  const token = cleanAscii(config.token);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;
  const res = await fetch(url, {
    cache: 'no-store',
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {})
    }
  });
  return res;
}

async function readRemoteJson(config, path) {
  const branch = cleanAscii(config.branch) || 'main';
  const queryPath = `${path}?ref=${encodeURIComponent(branch)}`;
  const res = await githubFetch(config, queryPath, { method: 'GET' });
  if (res.status === 404) {
    return { exists: false, sha: null, data: null };
  }
  if (res.status === 401) {
    const detail = await parseErrorDetail(res);
    throw new Error(`令牌无效(401)${detail ? '：' + detail : ''}，请重新绑定最新令牌`);
  }
  if (res.status === 403) {
    const detail = await parseErrorDetail(res);
    throw new Error(`无权访问(403)${detail ? '：' + detail : ''}`);
  }
  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new Error(`读取失败(${res.status})${detail ? '：' + detail : ''}`);
  }
  const meta = await res.json();
  if (!meta.content) {
    return { exists: true, sha: meta.sha, data: null };
  }
  const decoded = base64ToUtf8(meta.content);
  return {
    exists: true,
    sha: meta.sha,
    data: JSON.parse(decoded)
  };
}

async function writeRemoteJson(config, path, data, sha, message) {
  const body = {
    message,
    content: utf8ToBase64(JSON.stringify(data, null, 2)),
    branch: cleanAscii(config.branch) || 'main'
  };
  if (sha) body.sha = sha;
  const res = await githubFetch(config, path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (res.status === 409) {
    const err = new Error('CONFLICT');
    err.code = 409;
    throw err;
  }
  if (res.status === 401) {
    const detail = await parseErrorDetail(res);
    throw new Error(`令牌无效(401)${detail ? '：' + detail : ''}`);
  }
  if (res.status === 403) {
    const detail = await parseErrorDetail(res);
    throw new Error(`写入被拒(403)${detail ? '：' + detail : ''}`);
  }
  if (res.status === 404) {
    const detail = await parseErrorDetail(res);
    throw new Error(`找不到仓库或分支(404)${detail ? '：' + detail : ''}`);
  }
  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new Error(`同步上传失败(${res.status})${detail ? '：' + detail : ''}`);
  }
  return await res.json();
}

export function mergeChapters(localMap, remoteMap) {
  const merged = { ...(localMap || {}) };
  for (const [id, remoteCh] of Object.entries(remoteMap || {})) {
    const localCh = merged[id];
    if (!localCh) {
      merged[id] = remoteCh;
    } else {
      const localTs = localCh.updatedAt || 0;
      const remoteTs = remoteCh.updatedAt || 0;
      if (remoteTs > localTs) {
        merged[id] = remoteCh;
      }
    }
  }
  return merged;
}

export function mergeProgress(localProg, remoteProg) {
  const lq = (localProg && localProg.questions) || {};
  const rq = (remoteProg && remoteProg.questions) || {};
  const mergedQ = { ...lq };

  for (const [key, rItem] of Object.entries(rq)) {
    const lItem = mergedQ[key];
    if (!lItem) {
      mergedQ[key] = rItem;
    } else {
      const lTs = lItem.updatedAt || 0;
      const rTs = rItem.updatedAt || 0;
      const newer = rTs > lTs ? rItem : lItem;
      const older = rTs > lTs ? lItem : rItem;
      mergedQ[key] = {
        ...newer,
        wrongCount: Math.max(lItem.wrongCount || 0, rItem.wrongCount || 0),
        note: (newer.note && newer.note.trim()) ? newer.note : (older.note || '')
      };
    }
  }

  const lm = (localProg && localProg.mastered) || {};
  const rm = (remoteProg && remoteProg.mastered) || {};
  const mergedM = { ...lm };
  for (const [key, rVal] of Object.entries(rm)) {
    const lVal = mergedM[key];
    if (!lVal || (rVal.updatedAt || 0) > (lVal.updatedAt || 0)) {
      mergedM[key] = rVal;
    }
  }

  return { questions: mergedQ, mastered: mergedM };
}

export async function syncWithGitHub(config, localChapters, localProgress) {
  if (!config || !config.owner || !config.repo || !config.token) {
    throw new Error('还没有绑定同步口令');
  }

  const doAttempt = async () => {
    const [remoteChRes, remoteProgRes] = await Promise.all([
      readRemoteJson(config, 'sync/chapters.json'),
      readRemoteJson(config, 'sync/progress.json')
    ]);

    const mergedChapters = mergeChapters(localChapters, remoteChRes.data || {});
    const mergedProgress = mergeProgress(localProgress, remoteProgRes.data || {});

    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    await writeRemoteJson(
      config,
      'sync/chapters.json',
      mergedChapters,
      remoteChRes.sha,
      `sync chapters (${stamp})`
    );
    await writeRemoteJson(
      config,
      'sync/progress.json',
      mergedProgress,
      remoteProgRes.sha,
      `sync progress (${stamp})`
    );

    return {
      chapters: mergedChapters,
      progress: mergedProgress,
      syncedAt: Date.now()
    };
  };

  try {
    return await doAttempt();
  } catch (err) {
    if (err && err.code === 409) {
      return await doAttempt();
    }
    throw err;
  }
}

export async function verifyGitHubConfig(config) {
  const owner = cleanAscii(config.owner);
  const repo = cleanAscii(config.repo);
  const token = cleanAscii(config.token);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const res = await fetch(url, {
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (res.status === 401) throw new Error('令牌无效或已过期 (401)');
  if (res.status === 403) {
    const d = await parseErrorDetail(res);
    throw new Error(`权限不足 (403)${d ? '：' + d : ''}`);
  }
  if (res.status === 404) throw new Error('找不到仓库，请检查用户名、仓库名或令牌是否勾选了该仓库 (404)');
  if (!res.ok) throw new Error(`验证失败 (${res.status})`);
  return await res.json();
}
