// Renders public/icons/icon.svg to the PNG sizes the PWA manifest needs (run once: node scripts/make-icons.cjs).
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
(async () => {
  const svg = fs.readFileSync(path.join(__dirname, "../public/icons/icon.svg"), "utf8");
  const b = await chromium.launch();
  for (const n of [192, 512]) {
    const p = await b.newPage({ viewport: { width: n, height: n } });
    await p.setContent(`<html><body style="margin:0;background:#0c0d11">${svg.replace("<svg ", `<svg width="${n}" height="${n}" `)}</body></html>`);
    await p.screenshot({ path: path.join(__dirname, `../public/icons/icon-${n}.png`), omitBackground: false });
  }
  await b.close();
})();
