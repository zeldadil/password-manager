import { test } from '@playwright/test';

// QA self-test (t_cc151ab5) — NEGATIVE CONTROL, never merged.
// One normal test, then a test that blocks forever with its own per-test timeout
// disabled, so only Playwright's globalTimeout can end the run.
test('QA-HANG-PROBE control: effective globalTimeout', async () => {
  console.log(`QA-HANG-PROBE globalTimeout=${test.info().config.globalTimeout} CI=${process.env.CI ?? ''}`);
});

test('QA-HANG-PROBE blocks forever (setTimeout(0))', async ({ page }) => {
  test.setTimeout(0);
  await page.setContent('<p>stuck</p>');
  console.log('QA-HANG-PROBE entering the hang');
  await new Promise<void>(() => {});
});
