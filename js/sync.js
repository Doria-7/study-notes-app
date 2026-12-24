/**
 * GitHub REST API two-way smart sync & one-line binding code codec.
 * Syncs two files in the configured GitHub repository (recommended: a dedicated Private repo):
 *  - sync/chapters.json
 *  - sync/progress.json
 */

const BIND_PREFIX = 'STUDY1:';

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

export function encodeBindingCode(config) {
  const payload = {
    o: (config.owner || '').trim(),
    r: (config.repo || '').trim(),
    b: (config.branch || 'main').trim() || 'main',
    t: (config.token || '').trim()
  };
  if (!payload.o || !payload.r || !payload.t) {
    throw new Error('请填完整用户名、数据仓库名和令牌');
  }
  return BIND_PREFIX + utf8ToBase64(JSON.stringify(payload));
}

export function decodeBindingCode(raw) {
  const trimmed = (raw || '').trim();
  const idx = trimmed.indexOf(BIND_PREFIX);
  if (idx === -1) {
    throw new Error('口令格式不对，请确认完整复制了 STUDY1: 开头的口令');
  }
  const tokenStr = trimmed.slice(idx + BIND_PREFIX.length).split(/\s+/)[0];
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
    owner: String(obj.o).trim(),
    repo: String(obj.r).trim(),
    branch: String(obj.b || 'main').trim(),
    token: String(obj.t).trim()
  };
}

async function githubFetch(config, path, options = {}) {
  const url = `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {})
    }
  });
  return res;
}

async function readRemoteJson(config, path) {
  const queryPath = `${path}?ref=${encodeURIComponent(config.branch || 'main')}&_t=${Date.now()}`;
  const res = await githubFetch(config, queryPath, { method: 'GET' });
  if (res.status === 404) {
    return { exists: false, sha: null, data: null };
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('令牌无效或没有写入该仓库的权限');
  }
  if (!res.ok) {
    throw new Error(`连接 GitHub 失败 (${res.status})`);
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
    branch: config.branch || 'main'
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
  if (res.status === 401 || res.status === 403) {
    throw new Error('令牌权限不足，请检查仓库 Contents 读写权限');
  }
  if (res.status === 404) {
    throw new Error('找不到目标仓库或分支，请检查仓库名和分支名');
  }
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j.message ? `: ${j.message}` : '';
    } catch {}
    throw new Error(`同步上传失败 (${res.status})${detail}`);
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
  const url = `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (res.status === 401) throw new Error('令牌无效或已过期');
  if (res.status === 404) throw new Error('找不到仓库，请检查用户名、仓库名或令牌权限');
  if (!res.ok) throw new Error(`验证失败 (${res.status})`);
  return await res.json();
}
