import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

/**
 * Integration path A (spec 4.2): Forge's own `sim` command, wrapped as a subprocess.
 *
 * Kept as an independent cross-check of the bridge's structured simulations. Known semantics of
 * the upstream command, verified against Forge 2.0.16:
 *  - all games run inside one Match, so from game 2 on the previous loser chooses to play first
 *    (and the AI always chooses to play);
 *  - a game exceeding the clock is printed as a draw ("Stopping slow match as draw");
 *  - output is human-oriented text, so parsing is best-effort.
 * Prefer EngineClient.runSimulation for experiments.
 */

export interface CliGameResult {
  gameNumber: number;
  durationMs: number;
  /** Forge's player label, e.g. "Ai(1)-Blue Tempo"; null on a draw. */
  winner: string | null;
  draw: boolean;
  /** Seat (0/1) parsed from the "Ai(n)-" prefix, when present. */
  winnerSeat: number | null;
  lastTurn: number | null;
  /** True when the clock expired; Forge prints these as draws. */
  timedOut: boolean;
}

export interface CliSimSummary {
  header: string | null;
  games: CliGameResult[];
  exceptions: number;
}

const RESULT_WIN = /^Game Result: Game (\d+) ended in (\d+) ms\. (.+) has won!\s*$/;
const RESULT_DRAW = /^Game Result: Game (\d+) ended in a Draw! Took (\d+) ms\.\s*$/;
const TURN = /^Game Outcome: Turn (\d+)\s*$/;

/** Incremental parser for `forge sim ... -q` output. */
export class ForgeCliOutputParser {
  readonly games: CliGameResult[] = [];
  header: string | null = null;
  exceptions = 0;
  private pendingTurn: number | null = null;
  private pendingTimeout = false;

  /** Feeds one line; returns a result when the line completes a game. */
  push(line: string): CliGameResult | null {
    const t = line.trimEnd();
    if (/ vs .* - .* of /.test(t) && t.startsWith('Ai(')) {
      this.header = t;
      return null;
    }
    if (t.startsWith('Stopping slow match as draw')) {
      this.pendingTimeout = true;
      return null;
    }
    if (/Exception|^\s+at [\w.$]+\(/.test(t) && !t.startsWith('Game ')) {
      if (/Exception/.test(t)) this.exceptions++;
      return null;
    }
    const turn = TURN.exec(t);
    if (turn?.[1]) {
      this.pendingTurn = Number(turn[1]);
      return null;
    }
    let result: CliGameResult | null = null;
    const win = RESULT_WIN.exec(t);
    if (win?.[1] && win[2] && win[3]) {
      const seat = /^Ai\((\d+)\)-/.exec(win[3]);
      result = {
        gameNumber: Number(win[1]),
        durationMs: Number(win[2]),
        winner: win[3],
        draw: false,
        winnerSeat: seat?.[1] ? Number(seat[1]) - 1 : null,
        lastTurn: this.pendingTurn,
        timedOut: false,
      };
    }
    const draw = RESULT_DRAW.exec(t);
    if (draw?.[1] && draw[2]) {
      result = {
        gameNumber: Number(draw[1]),
        durationMs: Number(draw[2]),
        winner: null,
        draw: true,
        winnerSeat: null,
        lastTurn: this.pendingTurn,
        timedOut: this.pendingTimeout,
      };
    }
    if (result) {
      this.games.push(result);
      this.pendingTurn = null;
      this.pendingTimeout = false;
    }
    return result;
  }

  summary(): CliSimSummary {
    return { header: this.header, games: [...this.games], exceptions: this.exceptions };
  }
}

export function parseForgeSimOutput(text: string): CliSimSummary {
  const p = new ForgeCliOutputParser();
  for (const line of text.split(/\r?\n/)) p.push(line);
  return p.summary();
}

export interface ForgeCliSimOptions {
  javaPath?: string;
  /** forge-gui-desktop jar-with-dependencies. */
  forgeDesktopJar: string;
  /** Forge asset directory (contains res/); used as the working directory. */
  forgeAssetsDir: string;
  forgeHome: string;
  decks: [{ fileName: string; dck: string }, { fileName: string; dck: string }];
  games: number;
  seed?: number;
  clockSeconds?: number;
  heapMb?: number;
  onGame?: (r: CliGameResult) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

/** Runs `forge sim` once and resolves with the parsed results. */
export function runForgeCliSimulation(opts: ForgeCliSimOptions): Promise<CliSimSummary & { exitCode: number | null; cancelled: boolean }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'manalab-decks-'));
  for (const d of opts.decks) {
    if (!/^[\w.-]+\.dck$/.test(d.fileName)) {
      throw new Error(`unsafe deck file name: ${d.fileName}`);
    }
    writeFileSync(path.join(dir, d.fileName), d.dck, 'utf8');
  }
  const args = [
    `-Xmx${opts.heapMb ?? 2048}m`,
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    `-Duser.home=${opts.forgeHome}`,
    '-jar',
    opts.forgeDesktopJar,
    'sim',
    '-D',
    dir,
    '-d',
    opts.decks[0].fileName,
    opts.decks[1].fileName,
    '-n',
    String(opts.games),
    '-q',
  ];
  if (opts.seed !== undefined) args.push('-s', String(opts.seed));
  if (opts.clockSeconds !== undefined) args.push('-c', String(opts.clockSeconds));

  const child = spawn(opts.javaPath ?? 'java', args, {
    cwd: opts.forgeAssetsDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // Forge's desktop entry point initializes Sentry crash reporting with a hard-coded DSN.
    // Mana Lab is local-first, so point it at a black hole.
    env: { ...process.env, SENTRY_DSN: 'http://disabled@127.0.0.1:9/0' },
  });
  const parser = new ForgeCliOutputParser();
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    child.kill('SIGKILL');
  };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const r = parser.push(line);
    if (r) opts.onGame?.(r);
    else opts.onLog?.(line);
  });
  readline.createInterface({ input: child.stderr }).on('line', (line) => opts.onLog?.(line));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      rmSync(dir, { recursive: true, force: true });
      resolve({ ...parser.summary(), exitCode: code, cancelled });
    });
  });
}
