// Renders video/scene.html frame by frame with headless Edge and pipes the frames to ffmpeg.
//   node video/render.mjs                 -> build/frames.mp4 (silent)
//   node video/render.mjs --stills 3,9.5  -> build/stills/*.png for review
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { launch } from "./cdp.mjs";
import { wordmark } from "../scripts/brand.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const B = here + "build/";
const tl = JSON.parse(readFileSync(B + "timeline.json", "utf8"));
writeFileSync(B + "timeline.js", "window.TIMELINE=" + JSON.stringify(tl) + ";");
writeFileSync(B + "brand.js", "window.WORDMARK=" + JSON.stringify(wordmark("#f3f4f1", { title: false })) + ";");

const FPS = 30;
const args = process.argv.slice(2);
const stills = args[0] === "--stills" ? args[1].split(",").map(Number) : null;

const b = await launch({ width: 1920, height: 1080, port: 9334 });
const errors = [];
await b.send("Log.enable").catch(() => {});
try {
  await b.goto(pathToFileURL(here + "scene.html").href);
  await b.evaluate("window.ready");
  await new Promise((r) => setTimeout(r, 500));
  const warn = await b.evaluate("(window.__w||[]).length");
  if (stills) {
    mkdirSync(B + "stills", { recursive: true });
    for (const t of stills) {
      await b.evaluate(`seek(${t})`);
      writeFileSync(`${B}stills/${String(t).padStart(5, "0")}.png`, await b.shot());
      console.log("still", t);
    }
  } else {
    const frames = Math.ceil(tl.total * FPS);
    const ff = spawn("ffmpeg", ["-y", "-v", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
      "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p", B + "frames.mp4"], { stdio: ["pipe", "inherit", "inherit"] });
    const t0 = Date.now();
    for (let f = 0; f < frames; f++) {
      await b.evaluate(`seek(${f / FPS})`);
      const buf = Buffer.from((await b.send("Page.captureScreenshot", { format: "jpeg", quality: 93, optimizeForSpeed: true })).data, "base64");
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
      if (f % 150 === 0) console.log(`frame ${f}/${frames}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    ff.stdin.end();
    await new Promise((r) => ff.on("close", r));
    console.log("wrote", B + "frames.mp4");
  }
} finally { b.close(); }
