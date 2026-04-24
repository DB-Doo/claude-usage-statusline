# claude-usage-statusline

A persistent usage meter for [Claude Code CLI](https://claude.ai/code) that sits at the bottom of your terminal — always visible, always live.

![statusline preview](preview.png)

Shows:
- **5h** — current session usage + projected endpoint at current burn rate
- **7d** — weekly usage + projected endpoint
- **ctx** — context window fill for this conversation
- **$X.XXX** — session cost (proxy for session weight; irrelevant on Max)

Color coding: green → yellow → red as pace or usage climbs. Warns with `⚠ ~1h20m` if you're on pace to hit a cap before the window resets.

Data source: pulls directly from `api.anthropic.com/api/oauth/usage` — the same endpoint the Claude desktop app uses — so numbers match across surfaces (web + CLI combined).

---

## Requirements

- [Claude Code CLI](https://claude.ai/code) installed and authenticated
- Node.js 18+

---

## Setup

**1. Clone the repo**

```bash
git clone https://github.com/danbrandt/claude-usage-statusline.git
cd claude-usage-statusline
```

**2. Add the statusLine config to `~/.claude/settings.json`**

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /path/to/claude-usage-statusline/statusline.js"
  }
}
```

Replace `/path/to/` with wherever you cloned the repo. On Windows use forward slashes:

```json
"command": "node C:/Users/yourname/projects/claude-usage-statusline/statusline.js"
```

**3. Start a new Claude Code session**

The bar appears at the bottom immediately. Usage data from the real API populates within a few seconds of your first prompt (it fetches in the background and caches for 3 minutes).

---

## How it works

On each prompt Claude Code pipes a JSON blob to the script via stdin. The script:

1. **Debounces** rapid calls (during streaming) by caching the last rendered frame — no flicker
2. **Reads** `~/.claude/.credentials.json` for your OAuth token
3. **Calls** `api.anthropic.com/api/oauth/usage` in a detached background process (no latency to your prompt)
4. **Caches** the API response for 3 minutes, then refreshes silently
5. **Projects** your end-of-window usage based on burn rate since window start (skips projection for the first 10 minutes of a window when the rate is too noisy)
6. **Falls back** to the rate_limits data from stdin if the API cache is cold

---

## Projection math

```
burn_rate   = used_pct / elapsed_since_window_start
projected   = used_pct + burn_rate × remaining
cap_in      = (100 - used_pct) / burn_rate  (only shown if < remaining)
```

Projection snaps to nearest 5% to avoid micro-flicker from floating point drift.

---

## Caveats

- The OAuth token in `~/.claude/.credentials.json` can expire. If numbers stop updating, re-authenticate with `claude` and restart.
- Projection assumes uniform burn rate — it over-projects if you had a heavy morning and are slowing down, under-projects if you're ramping up.
- The `$X.XXX` cost is pay-per-use equivalent, not actual charge. On Max subscription it's a usage-weight proxy only.
