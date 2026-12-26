// claude-hud 출력 아래에 cache hit 비율 한 줄을 덧붙이는 statusline 래퍼
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const stdin = fs.readFileSync(0, 'utf8');
const stateDir = path.join(os.tmpdir(), 'claude-statusline');
const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

function findHud() {
  const cache = path.join(claudeDir, 'plugins', 'cache');
  const found = [];
  for (const market of fs.readdirSync(cache)) {
    const dir = path.join(cache, market, 'claude-hud');
    if (!fs.existsSync(dir)) continue;
    for (const v of fs.readdirSync(dir)) {
      if (/^\d+(\.\d+)+$/.test(v)) found.push({ v, dir: path.join(dir, v) });
    }
  }
  found.sort((a, b) => b.v.localeCompare(a.v, undefined, { numeric: true }));
  return found[0] && path.join(found[0].dir, 'dist', 'index.js');
}

// transcript 를 매번 처음부터 읽으면 긴 세션에서 느려진다. 읽은 위치와 누적값을 저장해 두고 새 줄만 읽는다.
function cacheLine() {
  const tpath = JSON.parse(stdin).transcript_path;
  if (!tpath || !fs.existsSync(tpath)) return '';
  const stateFile = path.join(stateDir, path.basename(tpath, '.jsonl') + '.node.json');

  let s = null;
  try { s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  const len = fs.statSync(tpath).size;
  if (!s || s.offset > len) s = { offset: 0, total: [0, 0, 0], last: [0, 0, 0] };

  if (len > s.offset) {
    const buf = Buffer.alloc(len - s.offset);
    const fd = fs.openSync(tpath, 'r');
    let n = 0;
    try { n = fs.readSync(fd, buf, 0, buf.length, s.offset); } finally { fs.closeSync(fd); }
    // 쓰는 중인 마지막 줄은 다음 새로고침에 읽는다
    const end = buf.subarray(0, n).lastIndexOf(10);
    if (end >= 0) {
      for (const line of buf.toString('utf8', 0, end + 1).split('\n')) {
        if (!line.includes('"type":"assistant"')) continue;
        try {
          const u = JSON.parse(line).message?.usage;
          if (!u) continue;
          s.last = [u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0, u.input_tokens || 0];
          s.total = s.total.map((t, i) => t + s.last[i]);
        } catch {}
      }
      s.offset += end + 1;
      fs.writeFileSync(stateFile, JSON.stringify(s));
    }
  }

  const rate = ([read, create, input]) => {
    const sum = read + create + input;
    return sum ? Math.round((read / sum) * 1000) / 10 : 0;
  };
  return s.last.some(Boolean) ? `cache hit: ${rate(s.last)}% (avg ${rate(s.total)}%)` : '';
}

// claude-plan-upgrade 스킬이 이 파일에서 사용률과 재설정 시각을 읽는다
function saveRateLimits() {
  const { rate_limits } = JSON.parse(stdin);
  if (!rate_limits) return;
  fs.writeFileSync(path.join(stateDir, 'rate-limits.json'), JSON.stringify({ savedAt: new Date().toISOString(), rate_limits }));
}

const hud = findHud();
if (hud) {
  const cols = Number(process.env.COLUMNS) || 120;
  const r = spawnSync(process.execPath, [hud], {
    input: stdin,
    env: { ...process.env, COLUMNS: String(Math.max(1, cols - 4)) },
    encoding: 'utf8',
    windowsHide: true,
  });
  process.stdout.write(r.stdout || '');
}
try {
  fs.mkdirSync(stateDir, { recursive: true });
  saveRateLimits();
} catch {}
try {
  const line = cacheLine();
  if (line) process.stdout.write('\n' + line);
} catch {}
