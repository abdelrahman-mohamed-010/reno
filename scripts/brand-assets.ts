// Generates every Reno logo file in apps/web/public from one drawing. Run: pnpm brand:assets
// The mark is "Echo": a faded chevron (what the agent said) above a solid one (what really happened).
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const ink = '#15171c';
const paper = '#eceef2';
const out = resolve('apps/web/public');
const stroke = 'fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"';
const chevrons = (color: string, ghost = 0.4) =>
  `<path ${stroke} stroke="${color}" opacity="${ghost}" d="M8 9l8 8 8-8"/><path ${stroke} stroke="${color}" d="M8 15l8 8 8-8"/>`;
const svg = (body: string, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${extra}${body}</svg>\n`;

/** The app icon: the mark on an ink tile. `bleed` fills the whole square, for platforms that round corners themselves. */
const tile = (bleed = false) => svg(`<rect width="32" height="32" rx="${bleed ? 0 : 7}" fill="${ink}"/>${chevrons('#fff')}`);

const alertDot = '#e5484d';
const maskedChevrons = (color: string, ghost = 0.4) =>
  `<defs><mask id="cut"><rect width="32" height="32" fill="#fff"/><circle cx="25" cy="7" r="6.4" fill="#000"/></mask></defs><g mask="url(#cut)">${chevrons(color, ghost)}</g><circle cx="25" cy="7" r="4.6" fill="${alertDot}"/>`;

// The bare mark follows the viewer's theme: ink on light, light on dark. Used for the browser tab, READMEs and docs.
const themeStyle = `<style>.m{stroke:${ink}}@media (prefers-color-scheme:dark){.m{stroke:${paper}}}</style>`;
const themed = svg(chevrons(ink).replaceAll(`stroke="${ink}"`, 'class="m"'), themeStyle);
const themedAlert = svg(maskedChevrons(ink).replaceAll(`stroke="${ink}"`, 'class="m"'), themeStyle);

const files: Record<string, string> = {
  'reno.svg': themed,
  'reno-alert.svg': themedAlert,
  'reno-mark.svg': themed,
  'reno-mark-dark.svg': svg(chevrons(ink, 0.32)),
  'reno-mark-light.svg': svg(chevrons(paper, 0.35)),
};

/** An .ico holding PNG images, which every current browser and Windows accept. */
function ico(images: { size: number; png: Buffer }[]) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const at = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, at); header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

mkdirSync(out, { recursive: true });
for (const [name, body] of Object.entries(files)) writeFileSync(resolve(out, name), body);

const browser = await chromium.launch({ channel: process.env.RENO_TEST_CHANNEL || undefined });
const page = await browser.newPage();
async function png(markup: string, size: number) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
try {
  const alertDark = svg(maskedChevrons(ink, 0.32));
  const pngs = {
    // The .ico is for older browsers, which can't switch with the theme: ink on transparent, like the tab icon in light mode.
    'favicon-16.png': await png(files['reno-mark-dark.svg'], 16), 'favicon-32.png': await png(files['reno-mark-dark.svg'], 32), 'favicon-48.png': await png(files['reno-mark-dark.svg'], 48),
    'favicon-alert-16.png': await png(alertDark, 16), 'favicon-alert-32.png': await png(alertDark, 32), 'favicon-alert-48.png': await png(alertDark, 48),
    'apple-touch-icon.png': await png(tile(true), 180),
    'icon-192.png': await png(tile(), 192), 'icon-512.png': await png(tile(), 512), 'icon-maskable-512.png': await png(tile(true), 512),
  };
  writeFileSync(resolve(out, 'favicon.ico'), ico([16, 32, 48].map((size) => ({ size, png: pngs[`favicon-${size}.png` as keyof typeof pngs] }))));
  writeFileSync(resolve(out, 'favicon-alert.ico'), ico([16, 32, 48].map((size) => ({ size, png: pngs[`favicon-alert-${size}.png` as keyof typeof pngs] }))));
  for (const [name, data] of Object.entries(pngs)) if (!name.startsWith('favicon-')) writeFileSync(resolve(out, name), data);
} finally { await browser.close(); }

writeFileSync(resolve(out, 'site.webmanifest'), `${JSON.stringify({
  name: 'Reno', short_name: 'Reno', start_url: '/', display: 'standalone', background_color: '#f4f5f7', theme_color: ink,
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
}, null, 2)}\n`);
console.log(`Reno logo files written to ${out}`);
