// Renders the hand-drawn README images from docs/diagrams/src.html with a headless
// Chromium browser (Edge or Chrome). Set DEEN_BROWSER to the browser's path if it isn't found.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SIZES = {
  cover: [1280, 640],
  "cover-16x9": [1280, 720],
  architecture: [1500, 1060],
  flow: [1500, 880],
  attack: [1500, 840],
  authority: [1300, 760],
  story: [1500, 600],
  seal: [1500, 800],
  lifecycle: [1500, 820],
  mcp: [1500, 960],
  scale: [1500, 980],
  "ai-loop": [1500, 900],
  "ai-split": [1500, 1040],
  "ai-scrutiny": [1500, 980],
  "ai-timeline": [1500, 1000],
};

const candidates = [
  process.env.DEEN_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].filter(Boolean);
const browser = candidates.find((p) => existsSync(p));
if (!browser) throw new Error("No Chromium browser found. Set DEEN_BROWSER.");

const src = pathToFileURL(resolve("docs/diagrams/src.html")).href;
const only = process.argv.slice(2);
for (const [name, [w, h]] of Object.entries(SIZES)) {
  if (only.length && !only.includes(name)) continue;
  const out = resolve(name === "cover" ? "docs/cover.png" : name === "cover-16x9" ? "docs/brand/cover-16x9.png" : `docs/diagrams/${name}.png`);
  execFileSync(browser, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
    `--window-size=${w},${h}`, "--virtual-time-budget=10000", `--screenshot=${out}`, `${src}#${name}`,
  ], { stdio: "ignore" });
  console.log("wrote", out);
}
