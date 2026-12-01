// Records the landing page's hero loop (three parallel agent sessions running with permission prompts off, and Reno recording,
// flagging and undoing mistakes in one inbox) and turns it into the README's GIF, in light and dark:
// docs/images/reno-demo-light.gif and reno-demo-dark.gif.
// Needs the site running (`pnpm site:dev`, or `pnpm site:build` and `astro preview`), Microsoft Edge and ffmpeg.
//
//   pnpm demo:gif
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const site = process.env.RENO_SITE_URL ?? 'http://127.0.0.1:4321';
const out = process.env.RENO_SHOTS_DIR ?? join(import.meta.dirname, '..', 'docs', 'images');
// One pass of the loop: its last element appears at 10.65s and it starts over at 15.65s (apps/site/src/components/demo/LoopDemo.astro).
const length = 15.2;
const width = 960;
const fps = 12;

const work = mkdtempSync(join(tmpdir(), 'reno-gif-'));
const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1,
      recordVideo: { dir: work, size: { width: 1280, height: 900 } },
    });
    await context.addInitScript((t) => {
      try { localStorage.setItem('reno-site-theme', t); } catch { /* storage refused */ }
      // The loop (and the page's reveal) start when they scroll into view. Hold every observer until the page is in
      // place, then tell each one its elements are visible, so the recording starts at the loop's first frame.
      const Observer = window.IntersectionObserver;
      const held: (() => void)[] = [];
      const go = window as unknown as { renoGo?: () => void };
      go.renoGo = () => held.splice(0).forEach((release) => release());
      window.IntersectionObserver = class extends Observer {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          let released = false;
          const targets: Element[] = [];
          super((entries, observer) => { if (released) callback(entries, observer); }, options);
          const observe = this.observe.bind(this);
          this.observe = (target: Element) => { targets.push(target); observe(target); };
          held.push(() => {
            released = true;
            callback(targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry), this);
          });
        }
      };
    }, theme);
    const page = await context.newPage();
    const opened = Date.now();
    await page.goto(site, { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: 'astro-dev-toolbar,[data-nav]{display:none!important} [data-reveal]{transition:none!important}' });
    const stage = page.locator('[data-loop]').locator('xpath=..');
    await stage.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    const box = await stage.boundingBox();
    if (!box) throw new Error('The hero loop isn’t on the page.');

    // Show the page and start the loop at the same moment.
    const started = Date.now();
    await page.evaluate(() => (window as unknown as { renoGo: () => void }).renoGo());
    await page.waitForTimeout(length * 1000 + 400);
    const video = page.video();
    await context.close();
    const file = await video!.path();

    // The video starts a little before `opened`, so start early enough to open on an empty terminal.
    const from = Math.max(0, (started - opened) / 1000 - 0.8);
    // Inside the backdrop's rounded corners, so every frame is painted background, not page.
    const inset = 14;
    const crop = `crop=${Math.round(box.width) - inset * 2}:${Math.round(box.height) - inset * 2}:${Math.round(box.x) + inset}:${Math.round(box.y) + inset}`;
    const filters = `${crop},fps=${fps},scale=${width}:-1:flags=lanczos`;
    const palette = join(work, `palette-${theme}.png`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(from), '-t', String(length), '-i', file,
      '-vf', `${filters},palettegen=stats_mode=diff`, palette]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(from), '-t', String(length), '-i', file, '-i', palette,
      '-lavfi', `${filters}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, join(out, `reno-demo-${theme}.gif`)]);
    console.log(`reno-demo-${theme}.gif`);
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
