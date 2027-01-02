import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FullResult, Reporter, TestCase, TestError, TestResult } from '@playwright/test/reporter';

/**
 * Stuck-test reporter (t_cc151ab5).
 *
 * When the run hits `globalTimeout`, Playwright stops the test that is still running
 * and reports it as "did not run" (status `skipped`, no error, no trace), so neither
 * the console nor the HTML report says which test blocked. This reporter remembers
 * the tests that have begun and not ended, and when the run ends on a timeout (or an
 * interrupt) it names them:
 *   - on stderr (job log) with the time each test had been running;
 *   - as a GitHub `::error` annotation when running in Actions;
 *   - in `test-results/stuck-tests.json` (uploaded with the Playwright artifact).
 * On a normal run it prints and writes nothing.
 */
type Running = { title: string; file: string; line: number; project: string; startedAt: number };

const OUT_FILE = 'test-results/stuck-tests.json';
const TIMEOUT_RE = /^Timed out waiting \d+s for the test suite to run/;

function describe(test: TestCase): Omit<Running, 'startedAt'> {
  const project = test.parent.project()?.name ?? '';
  return {
    title: test.titlePath().filter(Boolean).slice(1).join(' › '),
    file: test.location.file.replace(`${process.cwd()}/`, ''),
    line: test.location.line,
    project,
  };
}

export default class StuckTestReporter implements Reporter {
  private running = new Map<string, Running>();
  private atTimeout: Running[] | null = null;
  private timeoutAt = 0;

  printsToStdio(): boolean {
    return false;
  }

  onTestBegin(test: TestCase): void {
    this.running.set(test.id, { ...describe(test), startedAt: Date.now() });
  }

  onTestEnd(test: TestCase, _result: TestResult): void {
    this.running.delete(test.id);
  }

  onError(error: TestError): void {
    // Snapshot the running set when the global timeout fires: Playwright then ends the
    // stuck test with a synthetic `skipped` result, which would drop it from the map.
    if (this.atTimeout === null && TIMEOUT_RE.test(error.message ?? '')) {
      this.timeoutAt = Date.now();
      this.atTimeout = [...this.running.values()];
    }
  }

  onEnd(result: FullResult): void {
    if (result.status !== 'timedout' && result.status !== 'interrupted') return;
    const now = this.timeoutAt || Date.now();
    const stuck = (this.atTimeout ?? [...this.running.values()]).map((t) => ({
      ...t,
      runningForSeconds: Math.round((now - t.startedAt) / 1000),
    }));
    const lines = stuck.length
      ? stuck.map((t) => `  [${t.project}] ${t.file}:${t.line} › ${t.title} — running for ${t.runningForSeconds}s`)
      : ['  (no test was running: the time went to webServer start-up or teardown)'];
    process.stderr.write(`\nRun ended: ${result.status}. Test(s) still running at that point:\n${lines.join('\n')}\n`);
    if (process.env.GITHUB_ACTIONS) {
      for (const t of stuck) {
        process.stdout.write(
          `::error file=${t.file},line=${t.line},title=E2E run ${result.status}::` +
            `[${t.project}] ${t.title} was still running after ${t.runningForSeconds}s when the run ended\n`,
        );
      }
    }
    mkdirSync(dirname(OUT_FILE), { recursive: true });
    writeFileSync(OUT_FILE, `${JSON.stringify({ status: result.status, stuck }, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### E2E run ${result.status}\n\nStill running when the run ended:\n\n${lines.join('\n')}\n\n`,
      );
    }
  }
}
