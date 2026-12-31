#!/usr/bin/env bun
/**
 * NIX/FM Quarterly Colab Whisper Audio Audit Runner
 *
 * Designed strictly for quarterly deep audio pronunciation audits (NOT daily runs).
 * Runs faster-whisper large-v3 on an ephemeral Google Colab GPU via nnm's single Colab
 * OAuth CLI (so OAuth stays in one place), audits recent aired MP3s + PocketTTS WAVs
 * staged from VM 130, measures load/transcribe timings, and tears down the Colab VM
 * immediately in a `finally` block (0.00 CU/hr).
 *
 * Usage:
 *   bun run scripts/quarterly-colab-whisper.ts --dry-run
 *   bun run scripts/quarterly-colab-whisper.ts --limit 12 --gpus G4,H100,A100,L4
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkMaintColabStatus, getMaintColabUsage } from '../src/maint-llm.ts';

interface WhisperOpts {
  nnmHost: string;
  vmHost: string;
  limit: number;
  gpus: string[];
  dryRun: boolean;
  outJson: string;
}

function parseArgs(argv: string[]): WhisperOpts {
  const stamp = new Date().toISOString().slice(0, 10);
  const repoRoot = join(import.meta.dir, '..');
  const opts: WhisperOpts = {
    nnmHost: process.env.NNM_SSH_HOST || 'pi@10.0.0.87',
    vmHost: process.env.NIXFM_SSH_HOST || 'pi@10.0.0.46',
    limit: 12,
    gpus: ['G4', 'H100', 'A100', 'L4'],
    dryRun: false,
    outJson: join(repoRoot, 'tmp', 'maint-dossiers', `quarterly-whisper-${stamp}.json`),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Math.min(40, Number(argv[++i]) || 12));
    else if (a === '--gpus' && argv[i + 1]) opts.gpus = argv[++i]!.split(',').map((g) => g.trim()).filter(Boolean);
    else if (a === '--out' && argv[i + 1]) opts.outJson = argv[++i]!;
  }
  return opts;
}

async function runCmd(cmd: string[], stdinText?: string, timeoutMs = 60_000) {
  const proc = Bun.spawn(cmd, {
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: stdinText !== undefined ? new Blob([stdinText]) : 'ignore',
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {}
  }, timeoutMs);
  try {
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { ok: code === 0, code, out: out.trim(), err: err.trim() };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, code: -1, out: '', err: String(err) };
  }
}

function buildRemoteColabPython(): string {
  return `
import glob, json, os, subprocess, sys, time

t0 = time.time()
subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "faster-whisper"])
t_pip = time.time()

from faster_whisper import WhisperModel
model = WhisperModel("large-v3", device="cuda", compute_type="float16")
t_load = time.time()

files = sorted(glob.glob("/content/nixfm_audit/*.mp3") + glob.glob("/content/nixfm_audit/*.wav"))
results = []
for fp in files:
    segments, info = model.transcribe(fp, beam_size=5, vad_filter=True)
    text = " ".join(s.text.strip() for s in segments).strip()
    results.append({
        "file": os.path.basename(fp),
        "durationSec": round(float(getattr(info, "duration", 0.0)), 2),
        "text": text,
    })
t_done = time.time()

report = {
    "timingsSec": {
        "pipInstall": round(t_pip - t0, 2),
        "modelLoad": round(t_load - t_pip, 2),
        "transcribe": round(t_done - t_load, 2),
        "total": round(t_done - t0, 2),
    },
    "fileCount": len(results),
    "results": results,
}
with open("/content/nixfm_whisper_report.json", "w") as f:
    json.dump(report, f, indent=2)
print("QUARTERLY_WHISPER_OK", json.dumps(report["timingsSec"]))
`.trimStart();
}

async function main() {
  const argv = process.argv.slice(2);
  const allowColab = argv.includes('--allow-colab') || process.env.NIXFM_ALLOW_COLAB === '1';
  if (!allowColab) {
    throw new Error(
      'DEPRECATED/OPT-IN: Google Colab is reserved for Colab Factory. Use local GPU Whisper (scripts/pronunciation-audit.ts --all) instead, or pass --allow-colab / NIXFM_ALLOW_COLAB=1 explicitly.',
    );
  }
  const opts = parseArgs(argv.filter((a) => a !== '--allow-colab'));
  const colabEnv = { ...process.env, NIXFM_MAINT_BACKEND: 'colab' };
  const [status, usage] = await Promise.all([
    checkMaintColabStatus({ env: colabEnv }),
    getMaintColabUsage({ refresh: true, env: colabEnv }),
  ]);

  if (status.state !== 'cold' || status.inFlight > 0 || status.coreLeaseActive) {
    throw new Error(
      `Refusing quarterly Colab Whisper run while shared proxy is busy/warm (state=${status.state}, inFlight=${status.inFlight}, coreLease=${status.coreLeaseActive})`,
    );
  }

  console.log(`[quarterly-whisper] Colab cold & idle (CU=${usage.balanceCu ?? '?'}). Staging up to ${opts.limit} aired MP3s from ${opts.vmHost}...`);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, status, usage, gpus: opts.gpus, limit: opts.limit }, null, 2));
    return;
  }

  const stageDir = await mkdtemp(join(tmpdir(), 'nixfm-quarterly-whisper-'));
  const remoteStage = `/tmp/nixfm-quarterly-whisper-${Date.now()}`;
  const session = 'nixfm-whisper';
  let chosenGpu = '';
  let sessionStarted = false;
  const tStart = Date.now();
  try {
    const listRes = await runCmd([
      'ssh', '-o', 'BatchMode=yes', opts.vmHost,
      `ls -t /var/lib/nixfm/airing/*.mp3 /var/lib/nixfm/clips/*.mp3 2>/dev/null | head -n ${opts.limit}`,
    ]);
    if (!listRes.ok) throw new Error(`Failed listing audio on ${opts.vmHost}: ${listRes.err}`);
    const files = listRes.out.split('\n').filter(Boolean);
    if (files.length === 0) throw new Error('No aired MP3 files found on nixfm (VM 130) to audit');
    for (const remotePath of files) {
      const dl = await runCmd(['scp', '-q', `${opts.vmHost}:${remotePath}`, `${stageDir}/`]);
      if (!dl.ok) throw new Error(`Failed scp ${remotePath}: ${dl.err}`);
    }

    const workerPy = join(stageDir, 'run_whisper.py');
    await writeFile(workerPy, buildRemoteColabPython(), 'utf8');

    // Copy staged dir to nnm and run ephemeral Colab session under strict try/finally stop
    const mkNnm = await runCmd(['ssh', '-o', 'BatchMode=yes', opts.nnmHost, `mkdir -p ${remoteStage}`]);
    if (!mkNnm.ok) throw new Error(`Failed mkdir on ${opts.nnmHost}: ${mkNnm.err}`);
    const upNnm = await runCmd(['scp', '-qr', `${stageDir}/.`, `${opts.nnmHost}:${remoteStage}/`], undefined, 120_000);
    if (!upNnm.ok) throw new Error(`Failed staging files to ${opts.nnmHost}: ${upNnm.err}`);

    for (const gpu of opts.gpus) {
      const alloc = await runCmd([
        'ssh', '-o', 'BatchMode=yes', opts.nnmHost,
        `COLAB_CLI_ASSIGN_RETRIES=0 ~/.local/bin/colab new -s ${session} --gpu ${gpu}`,
      ], undefined, 70_000);
      if (alloc.ok) {
        chosenGpu = gpu;
        sessionStarted = true;
        break;
      }
      console.warn(`[quarterly-whisper] ${gpu} unavailable; trying next tier...`);
    }
    if (!chosenGpu) throw new Error(`All Colab GPU tiers failed allocation: ${opts.gpus.join(',')}`);

    const uploadCmd = [
      `bash -lc 'set -euo pipefail; shopt -s nullglob;`,
      `echo "import os; os.makedirs(\"/content/nixfm_audit\", exist_ok=True)" | ~/.local/bin/colab exec -s ${session};`,
      `for f in ${remoteStage}/*.mp3 ${remoteStage}/*.wav; do`,
      `  ~/.local/bin/colab upload -s ${session} "$f" "/content/nixfm_audit/$(basename "$f")";`,
      `done'`,
    ].join(' ');
    const upColab = await runCmd(['ssh', '-o', 'BatchMode=yes', opts.nnmHost, uploadCmd], undefined, 180_000);
    if (!upColab.ok) throw new Error(`Colab upload failed: ${upColab.err || upColab.out}`);

    const execRes = await runCmd([
      'ssh', '-o', 'BatchMode=yes', opts.nnmHost,
      `~/.local/bin/colab exec -s ${session} -f ${remoteStage}/run_whisper.py`,
    ], undefined, 900_000);
    if (!execRes.ok) throw new Error(`Colab Whisper exec failed: ${execRes.err || execRes.out}`);

    const dlColab = await runCmd([
      'ssh', '-o', 'BatchMode=yes', opts.nnmHost,
      `~/.local/bin/colab download -s ${session} /content/nixfm_whisper_report.json ${remoteStage}/report.json`,
    ], undefined, 60_000);
    if (!dlColab.ok) throw new Error(`Colab download failed: ${dlColab.err || dlColab.out}`);

    await mkdir(dirname(opts.outJson), { recursive: true });
    const dlLocal = await runCmd(['scp', '-q', `${opts.nnmHost}:${remoteStage}/report.json`, opts.outJson]);
    if (!dlLocal.ok) throw new Error(`Failed copying report from ${opts.nnmHost}: ${dlLocal.err}`);
  } finally {
    if (sessionStarted) {
      await runCmd([
        'ssh', '-o', 'BatchMode=yes', opts.nnmHost,
        `~/.local/bin/colab stop -s ${session} 2>/dev/null || true`,
      ], undefined, 45_000);
    }
    await runCmd(['ssh', '-o', 'BatchMode=yes', opts.nnmHost, `rm -rf ${remoteStage}`], undefined, 30_000);
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }

  const usageAfter = await getMaintColabUsage({ refresh: true });
  const cuBurned =
    usage.balanceCu !== null && usageAfter.balanceCu !== null
      ? Number(Math.max(0, usage.balanceCu - usageAfter.balanceCu).toFixed(4))
      : null;
  try {
    const parsed = JSON.parse(await readFile(opts.outJson, 'utf8')) as Record<string, unknown>;
    parsed.gpuTier = chosenGpu;
    parsed.wallSec = Number(((Date.now() - tStart) / 1000).toFixed(1));
    parsed.cuBefore = usage.balanceCu;
    parsed.cuAfter = usageAfter.balanceCu;
    parsed.cuBurned = cuBurned;
    await writeFile(opts.outJson, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  } catch {}

  console.log(
    `[quarterly-whisper] Completed on ${chosenGpu} in ${((Date.now() - tStart) / 1000).toFixed(1)}s (CU burned=${cuBurned ?? '?'}) -> ${opts.outJson}`,
  );
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[quarterly-whisper] fatal:', err);
    process.exit(1);
  });
}
