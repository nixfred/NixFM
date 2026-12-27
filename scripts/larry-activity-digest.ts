#!/usr/bin/env bun
// Builds a strictly allowlisted, scrubbed 12-hour metadata digest of what Larry worked on
// and pushes it atomically to VM 130 (/var/lib/nixfm/larry-activity.json).
// Sources (METADATA ONLY — never reads prompt/reply text, shell history, env, or secrets):
//   1. git commit subjects & repo names under ~/nas/Projects (allowlisted repos only)
//   2. LGMS decision, learning & session TITLES for host='larry' (read-only /v1/sql)
//   3. herdr workspace labels + agent_status (done/idle)
//   4. larry-live updates.jsonl project + timestamp ONLY

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  buildScrubbedDigest,
  isAllowlistedProject,
  parseAllowlistText,
  type RawActivityItem,
} from '../src/larry-activity.ts';

const ROOT_DIR = join(import.meta.dir, '..');
const ALLOWLIST_PATH = process.env.LARRY_ACTIVITY_ALLOWLIST || join(ROOT_DIR, 'deploy', 'config', 'larry-activity-allowlist.txt');
const PROJECTS_DIR = process.env.LARRY_PROJECTS_DIR || join(homedir(), 'nas', 'Projects');
const UPDATES_JSONL = process.env.LARRY_LIVE_UPDATES || join(homedir(), '.local', 'state', 'larry', 'live', 'updates.jsonl');
const VM_HOST = process.env.VM_HOST || 'pi@10.0.0.46';
const REMOTE_PATH = process.env.REMOTE_ACTIVITY_PATH || '/var/lib/nixfm/larry-activity.json';
const WINDOW_HOURS = 12;
const station = process.env.NIXFM_LOCAL_STATE === '1';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1]! : '/tmp/larry-activity.json';

function runSync(cmd: string[]): { ok: boolean; stdout: string } {
  try {
    const p = Bun.spawnSync(cmd, { stdout: 'pipe', stderr: 'ignore' });
    return { ok: p.exitCode === 0, stdout: new TextDecoder().decode(p.stdout) };
  } catch {
    return { ok: false, stdout: '' };
  }
}

async function collectGitCommits(allowlist: Set<string>): Promise<RawActivityItem[]> {
  const items: RawActivityItem[] = [];
  if (station) {
    // The NAS chooses the repositories. No shell, file access or repo arguments.
    const titles = runSync(['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ConnectTimeout=6', 'nixfm-nas', 'nixfm-titles']);
    if (!titles.ok) throw new Error('NAS metadata unavailable, keeping previous digest');
    for (const line of titles.stdout.split('\n')) {
      const [name, sha, at, ...words] = line.split('\t');
      const repo = name?.toLowerCase();
      const subject = words.join(' ').trim();
      if (!repo || !allowlist.has(repo) || !sha || !/^[a-f0-9]{7,64}$/.test(sha)
        || !at || !Number.isFinite(Date.parse(at)) || !subject) continue;
      items.push({ id: `git-${repo}-${sha}`, source: 'git', project: repo,
        summary: `Committed to ${repo}: ${subject}`, at });
    }
    return items;
  }
  for (const repo of allowlist) {
    // Try exact name in PROJECTS_DIR (case-sensitive match + capitalized fallback)
    let repoDir = join(PROJECTS_DIR, repo);
    const probe = runSync(['git', '-C', repoDir, 'rev-parse', '--is-inside-work-tree']);
    if (!probe.ok) continue;

    const log = runSync([
      'git', '-C', repoDir, 'log',
      `--since=${WINDOW_HOURS} hours ago`,
      '--no-merges',
      '--format=%h\t%aI\t%s',
      '-n', '12',
    ]);
    if (!log.ok || !log.stdout.trim()) continue;
    for (const line of log.stdout.trim().split('\n')) {
      const [sha, at, ...subjParts] = line.split('\t');
      const subj = subjParts.join(' ').trim();
      if (!sha || !at || !subj) continue;
      items.push({
        id: `git-${repo}-${sha}`,
        source: 'git',
        project: repo,
        summary: `Committed to ${repo}: ${subj}`,
        at,
      });
    }
  }
  return items;
}

async function collectLgmsTitles(allowlist: Set<string>, sinceIso: string): Promise<RawActivityItem[]> {
  const items: RawActivityItem[] = [];
  try {
    let base = 'http://whi.tail0940f.ts.net:8791';
    try {
      const cfg = JSON.parse(await readFile(process.env.LGMS_CONFIG || join(homedir(), '.config', 'larry', 'lgms.json'), 'utf8'));
      if (cfg?.url) base = String(cfg.url).replace(/\/$/, '');
    } catch {}

    const queries = [
      {
        sql: "SELECT id, created_at, project, substr(decision, 1, 120) AS title FROM decisions WHERE host = 'larry' AND created_at >= ? AND retracted_at IS NULL AND COALESCE(category, '') <> 'broadcast' ORDER BY id DESC LIMIT 20",
        params: [sinceIso],
      },
      {
        sql: "SELECT id, created_at, project, substr(problem, 1, 120) AS title FROM learnings WHERE host = 'larry' AND created_at >= ? AND retracted_at IS NULL ORDER BY id DESC LIMIT 20",
        params: [sinceIso],
      },
      {
        sql: "SELECT id, created_at, project, substr(title, 1, 120) AS title FROM loa_entries WHERE host = 'larry' AND created_at >= ? ORDER BY id DESC LIMIT 20",
        params: [sinceIso],
      },
    ];

    const res = await fetch(`${base}/v1/sql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-larry-host': station ? 'nixfm' : 'larry', 'x-larry-client': 'nixfm-activity-digest' },
      body: JSON.stringify({ queries }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return items;
    const data = (await res.json()) as { results?: Array<{ ok?: boolean; rows?: Array<Record<string, unknown>> }> };
    const sources: Array<'lgms-decision' | 'lgms-learning' | 'lgms-session'> = [
      'lgms-decision',
      'lgms-learning',
      'lgms-session',
    ];
    for (let idx = 0; idx < 3; idx++) {
      const rows = data?.results?.[idx]?.ok ? data.results[idx]!.rows || [] : [];
      for (const r of rows) {
        const project = String(r.project || '').trim();
        const title = String(r.title || '').trim();
        const at = String(r.created_at || '').trim();
        if (!project || !title || !isAllowlistedProject(project, allowlist)) continue;
        items.push({
          id: `${sources[idx]}-${r.id}`,
          source: sources[idx]!,
          project,
          summary: title,
          at,
        });
      }
    }
  } catch {}
  return items;
}

async function collectHerdrWorkspaces(allowlist: Set<string>, nowIso: string): Promise<RawActivityItem[]> {
  const items: RawActivityItem[] = [];
  const res = runSync(['env', 'HERDR_ENV=1', 'herdr', 'workspace', 'list']);
  if (!res.ok || !res.stdout.trim()) return items;
  try {
    const parsed = JSON.parse(res.stdout) as any;
    const list = Array.isArray(parsed?.workspaces)
      ? parsed.workspaces
      : Array.isArray(parsed?.result?.workspaces)
        ? parsed.result.workspaces
        : Array.isArray(parsed)
          ? parsed
          : [];
    for (const ws of list) {
      const label = String(ws?.label || ws?.name || '').trim();
      const status = String(ws?.agent_status || ws?.status || '').trim().toLowerCase();
      if (!label || (status !== 'done' && status !== 'idle')) continue;
      if (!isAllowlistedProject(label, allowlist)) continue;
      items.push({
        id: `herdr-${label}-${status}`,
        source: 'herdr',
        project: label,
        summary: `Workspace ${label} agent status is ${status}`,
        at: nowIso,
      });
    }
  } catch {}
  return items;
}

async function collectLarryLiveMetadata(allowlist: Set<string>, cutoffMs: number): Promise<RawActivityItem[]> {
  const items: RawActivityItem[] = [];
  try {
    const raw = await readFile(UPDATES_JSONL, 'utf8');
    // METADATA ONLY: read ONLY `project` and `ts` — NEVER touch prompt, reply, spoken, or cwd!
    const latestByProject = new Map<string, { ts: string; count: number }>();
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as { project?: unknown; ts?: unknown };
        const project = String(rec?.project || '').trim();
        const ts = String(rec?.ts || '').trim();
        const ms = Date.parse(ts);
        if (!project || !Number.isFinite(ms) || ms < cutoffMs) continue;
        if (!isAllowlistedProject(project, allowlist)) continue;
        const prev = latestByProject.get(project);
        if (!prev || ms > Date.parse(prev.ts)) {
          latestByProject.set(project, { ts, count: (prev?.count || 0) + 1 });
        } else {
          prev.count += 1;
        }
      } catch {}
    }
    for (const [project, info] of latestByProject.entries()) {
      items.push({
        id: `live-${project}-${info.ts.slice(0, 13)}`,
        source: 'larry-live',
        project,
        summary: `Worked actively on ${project} (${info.count} session updates)`,
        at: info.ts,
      });
    }
  } catch {}
  return items;
}

async function main() {
  const now = new Date();
  const cutoffMs = now.getTime() - WINDOW_HOURS * 3600_000;
  const sinceIso = new Date(cutoffMs).toISOString();

  const allowlistRaw = await readFile(ALLOWLIST_PATH, 'utf8');
  const allowlist = parseAllowlistText(allowlistRaw);

  const [gitItems, lgmsItems, herdrItems, liveItems] = await Promise.all([
    collectGitCommits(allowlist),
    collectLgmsTitles(allowlist, sinceIso),
    station ? [] : collectHerdrWorkspaces(allowlist, now.toISOString()),
    station ? [] : collectLarryLiveMetadata(allowlist, cutoffMs),
  ]);

  const digest = buildScrubbedDigest([...gitItems, ...lgmsItems, ...herdrItems, ...liveItems], allowlist, {
    now,
    windowHours: WINDOW_HOURS,
  });

  const payload = JSON.stringify(digest, null, 2) + '\n';
  if (station && !dryRun) {
    const temp = `${REMOTE_PATH}.${process.pid}.tmp`;
    await writeFile(temp, payload, { flag: 'wx', mode: 0o644 });
    await rename(temp, REMOTE_PATH);
    console.log(`[larry-activity] wrote ${digest.items.length} scrubbed items locally`);
    return;
  }
  await writeFile(outPath, payload, 'utf8');

  if (dryRun) {
    console.log(payload);
    return;
  }

  // Push atomically to VM 130 via scp -> rename (zero new open ports, same SSH channel as deploy.sh)
  const remoteTmp = `${REMOTE_PATH}.tmp`;
  const sshOpts = ['-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR'];
  const cp = Bun.spawnSync(['scp', ...sshOpts, outPath, `${VM_HOST}:${remoteTmp}`], { stdout: 'pipe', stderr: 'pipe' });
  if (cp.exitCode !== 0) {
    throw new Error(`scp failed: ${new TextDecoder().decode(cp.stderr).trim()}`);
  }
  const mv = Bun.spawnSync(['ssh', ...sshOpts, VM_HOST, `mv ${remoteTmp} ${REMOTE_PATH}`], { stdout: 'pipe', stderr: 'pipe' });
  if (mv.exitCode !== 0) {
    throw new Error(`remote mv failed: ${new TextDecoder().decode(mv.stderr).trim()}`);
  }
  await rm(outPath, { force: true }).catch(() => {});
  console.log(`[larry-activity] pushed ${digest.items.length} scrubbed items (12h window) -> ${VM_HOST}:${REMOTE_PATH}`);
}

main().catch((err) => {
  console.error('[larry-activity] failed:', (err as Error).message);
  process.exit(1);
});
