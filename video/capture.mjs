// Captures the real live panel on the public site: idle state, then a forged approval being rejected.
import { writeFileSync, mkdirSync } from "node:fs";
import { launch } from "./cdp.mjs";

const out = new URL("./assets/", import.meta.url);
mkdirSync(out, { recursive: true });
const b = await launch({ width: 1600, height: 1000, scale: 2 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await b.goto("https://iamharrie-labs.github.io/deen/#live");
  for (let i = 0; i < 40; i++) {
    const ready = await b.evaluate(`/^\\d/.test(document.getElementById('lvBlock').textContent.replace(/,/g,'')) && !document.getElementById('lvHistory').textContent.includes('Reading')`);
    if (ready) break; await wait(500);
  }
  await wait(1500);
  const clip = async (sel, pad = 24) => {
    const r = await b.evaluate(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); return {x:b.x+scrollX,y:b.y+scrollY,w:b.width,h:b.height}; })()`);
    await wait(400);
    return { x: r.x - pad, y: r.y - pad, width: r.w + pad * 2, height: r.h + pad * 2, scale: 1 };
  };
  writeFileSync(new URL("live-stats.png", out), await b.shot({ clip: await clip(".lv-stats"), captureBeyondViewport: true }));
  writeFileSync(new URL("live-grid.png", out), await b.shot({ clip: await clip(".lv-grid"), captureBeyondViewport: true }));
  await b.evaluate(`document.getElementById('lvSend').click()`);
  for (let i = 0; i < 40; i++) { if (await b.evaluate(`!document.getElementById('lvOut').hidden && /BadSignature/i.test(document.getElementById('lvOut').textContent)`)) break; await wait(500); }
  await wait(800);
  const txt = await b.evaluate(`document.getElementById('lvOut').innerText`);
  writeFileSync(new URL("live-reject.png", out), await b.shot({ clip: await clip(".lv-grid .card"), captureBeyondViewport: true }));
  writeFileSync(new URL("live-reject.txt", out), txt);
  console.log(txt.slice(0, 400));
} finally { b.close(); }
