#!/usr/bin/env node

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const https = require('https');

const HOME           = os.homedir();
const CACHE_FILE     = path.join(HOME, '.claude', '.statusline-cache');
const META_FILE      = path.join(HOME, '.claude', '.statusline-meta');
const USAGE_FILE     = path.join(HOME, '.claude', '.statusline-usage');
const CREDS_FILE     = path.join(HOME, '.claude', '.credentials.json');
const DEBOUNCE_MS    = 2000;
const USAGE_MAX_AGE  = 3 * 60 * 1000; // refresh API data every 3 min

// --- Debounce: serve cached render if called too soon ---
const now    = Date.now();
const lastMs = (() => { try { return parseInt(fs.readFileSync(META_FILE, 'utf8')) || 0; } catch { return 0; } })();

if (now - lastMs < DEBOUNCE_MS) {
  try { process.stdout.write(fs.readFileSync(CACHE_FILE, 'utf8')); } catch {}
  process.exit(0);
}
try { fs.writeFileSync(META_FILE, String(now)); } catch {}

// --- OAuth usage cache ---
function readUsageCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    if (now - raw.ts < USAGE_MAX_AGE) return raw.data;
  } catch {}
  return null;
}

function getToken() {
  try {
    const creds = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    return creds.claudeAiOauth?.accessToken ?? null;
  } catch { return null; }
}

function spawnUsageRefresh() {
  const script = `
    const https=require('https'),fs=require('fs'),os=require('os'),path=require('path');
    const CREDS=path.join(os.homedir(),'.claude','.credentials.json');
    const OUT=path.join(os.homedir(),'.claude','.statusline-usage');
    try{
      const token=JSON.parse(fs.readFileSync(CREDS,'utf8')).claudeAiOauth?.accessToken;
      if(!token)process.exit(0);
      const req=https.request({hostname:'api.anthropic.com',path:'/api/oauth/usage',method:'GET',
        headers:{Authorization:'Bearer '+token,'anthropic-beta':'oauth-2025-04-20'},timeout:6000},res=>{
        let d='';res.on('data',c=>d+=c);res.on('end',()=>{
          try{fs.writeFileSync(OUT,JSON.stringify({ts:Date.now(),data:JSON.parse(d)}));}catch{}process.exit(0);
        });
      });
      req.on('error',()=>process.exit(0));req.on('timeout',()=>{req.destroy();process.exit(0);});req.end();
    }catch{process.exit(0);}
  `;
  try {
    const child = require('child_process').spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {}
}

// --- ANSI helpers ---
const R     = '\x1b[0m';
const DIM   = '\x1b[2m';
const BOLD  = '\x1b[1m';
const GREEN = '\x1b[32m';
const YEL   = '\x1b[33m';
const RED   = '\x1b[31m';
const CYAN  = '\x1b[36m';

const BAR_W       = 12;
const MIN_ELAPSED = 600;

function clr(pct) {
  if (pct >= 100) return RED;
  if (pct >= 80)  return YEL;
  return GREEN;
}

function fmtTime(secs) {
  if (secs <= 0) return 'now';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return h > 0 ? `${h}h${m}m` : `${m}m`;
}

function fmtReset(resetsAt, showDay) {
  if (!resetsAt) return '';
  const d = new Date(typeof resetsAt === 'string' ? resetsAt : resetsAt * 1000);
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'pm' : 'am', h12 = h % 12 || 12;
  if (showDay) {
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    return `${days[d.getDay()]} ${h12}:${m}${ampm}`;
  }
  return `${h12}:${m}${ampm}`;
}

function project(usedPct, resetsAt) {
  const resetMs   = typeof resetsAt === 'string' ? new Date(resetsAt).getTime() : resetsAt * 1000;
  const remaining = (resetMs - now) / 1000;
  // derive window length from reset time (snap to nearest known window)
  const windowSecs = remaining < 6 * 3600 ? 5 * 3600 : 7 * 24 * 3600;
  const elapsed    = windowSecs - remaining;

  if (elapsed < MIN_ELAPSED || elapsed <= 0) return null;

  const burnPerSec = usedPct / elapsed;
  const projected  = usedPct + burnPerSec * remaining;
  const snapped    = Math.round(projected / 5) * 5;

  let capIn = null;
  if (burnPerSec > 0) {
    const secsToFull = (100 - usedPct) / burnPerSec;
    if (secsToFull > 0 && secsToFull < remaining) capIn = secsToFull;
  }
  return { projected: snapped, capIn };
}

function bar(usedPct, proj) {
  const usedBlocks  = Math.min(BAR_W, Math.round((usedPct / 100) * BAR_W));
  const emptyBlocks = BAR_W - usedBlocks;
  const barColor    = proj ? clr(proj.projected) : GREEN;
  return barColor + '▓'.repeat(usedBlocks) + R + DIM + '▓'.repeat(emptyBlocks) + R;
}

function segment(label, usedPct, resetsAt, showDay) {
  const proj   = resetsAt ? project(usedPct, resetsAt) : null;
  const meter  = bar(usedPct, proj);
  const pColor = proj ? clr(proj.projected) : GREEN;
  const reset  = fmtReset(resetsAt, showDay);

  let text = `${DIM}${label}${R} ${meter} ${BOLD}${usedPct}%${R}`;
  if (proj !== null) {
    text += ` ${DIM}→${R} ${pColor}${BOLD}${proj.projected}%${R}`;
    if (proj.capIn !== null) text += ` ${RED}${BOLD}⚠ ~${fmtTime(proj.capIn)}${R}`;
  }
  if (reset) text += ` ${DIM}r:${R}${reset}`;
  return text;
}

// --- Main render ---
const chunks = [];
process.stdin.on('data', d => chunks.push(d));
process.stdin.on('end', () => {
  let stdinData;
  try { stdinData = JSON.parse(Buffer.concat(chunks).toString()); } catch { stdinData = {}; }

  const usageCache = readUsageCache();
  if (!usageCache) spawnUsageRefresh();

  const ctx  = stdinData.context_window;
  const cost = stdinData.cost;
  const parts = [];

  if (usageCache) {
    const fhPct     = Math.round(usageCache.five_hour?.utilization ?? 0);
    const sdPct     = Math.round(usageCache.seven_day?.utilization ?? 0);
    const fhResetAt = usageCache.five_hour?.resets_at ?? null;
    const sdResetAt = usageCache.seven_day?.resets_at ?? null;
    parts.push(segment('5h', fhPct, fhResetAt, false));
    parts.push(segment('7d', sdPct, sdResetAt, true));
  } else {
    // fall back to stdin rate_limits while cache warms
    const rl = stdinData.rate_limits;
    if (rl) {
      parts.push(segment('5h', Math.round(rl.five_hour?.used_percentage ?? 0), rl.five_hour?.resets_at, false));
      parts.push(segment('7d', Math.round(rl.seven_day?.used_percentage ?? 0), rl.seven_day?.resets_at, true));
    } else {
      parts.push(`${DIM}usage loading...${R}`);
    }
  }

  if (ctx) {
    const pct         = Math.round(ctx.used_percentage ?? 0);
    const usedBlocks  = Math.min(6, Math.round((pct / 100) * 6));
    const emptyBlocks = 6 - usedBlocks;
    const ctxBar      = clr(pct) + '▓'.repeat(usedBlocks) + R + DIM + '▓'.repeat(emptyBlocks) + R;
    parts.push(`${DIM}ctx${R} ${ctxBar} ${pct}%`);
  }

  if (cost?.total_cost_usd != null) {
    const c    = cost.total_cost_usd;
    const cClr = c > 1.0 ? RED : c > 0.5 ? YEL : CYAN;
    parts.push(`${cClr}$${c.toFixed(3)}${R}`);
  }

  const SEP    = `  ${DIM}│${R}  `;
  const output = parts.join(SEP) + '\n';

  try { fs.writeFileSync(CACHE_FILE, output); } catch {}
  process.stdout.write(output);
});
