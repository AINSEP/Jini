#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { loadPlaywright, launchChromium } from "./lib/playwright-loader.mjs";
import { HELP_OPTIONS, num, parseCliArgs, text } from "./lib/cli-args.mjs";
import { createCliStreams, runCli, runIfMain } from "./lib/main-guard.mjs";

// fs / Playwright / output are ports with real defaults wired here at the CLI edge.
const DEFAULT_DEPS = { fs, loadPlaywright, launchChromium: (chromium) => launchChromium({ chromium }), ...createCliStreams({}) };

export function usage({}, { log = createCliStreams({}).log } = {}) {
  log(`Usage:
  node scripts/visual-diff.mjs --original <png> --clone <png> --out visual-diff.json [--diff visual-diff.png] [--threshold 0.08]

Compares screenshots in a real browser canvas and outputs numeric visual-diff metrics.
`);
}

const ARG_SPEC = {
  defaults: { original: "", clone: "", out: "visual-diff.json", diff: "", threshold: 0.08 },
  options: {
    ...HELP_OPTIONS,
    "--original": { key: "original", parse: text({ fallback: "" }) },
    "--clone": { key: "clone", parse: text({ fallback: "" }) },
    "--out": { key: "out", parse: text({ fallback: "visual-diff.json" }) },
    "--diff": { key: "diff", parse: text({ fallback: "" }) },
    "--threshold": { key: "threshold", parse: num({ fallback: "0.08" }) },
  },
};

export function parseArgs({ argv }, _optional = {}) {
  return parseCliArgs({ argv, ...ARG_SPEC });
}

export function imageDataUrl({ file }, { fsPort = fs } = {}) {
  const ext = path.extname(file).slice(1).toLowerCase() || "png";
  const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
  return `data:${mime};base64,${fsPort.readFileSync(file).toString("base64")}`;
}

// [max diff-pixel ratio, max mean abs diff, score], best band first; a diff
// within both limits of a band earns its score, anything worse scores 1.
const SCORE_BANDS = [
  [0.01, 0.01, 5],
  [0.04, 0.025, 4.5],
  [0.08, 0.05, 4],
  [0.16, 0.08, 3],
  [0.3, 0.14, 2],
];

export function scoreFromDiff({ diffRatio, meanAbsDiff }, _optional = {}) {
  const band = SCORE_BANDS.find(([maxRatio, maxMean]) => diffRatio <= maxRatio && meanAbsDiff <= maxMean);
  return band ? band[2] : 1;
}

// Playwright serializes this function without its module scope.
async function compareScreenshotsInPage({ original, clone, threshold }) {
  function loadImage(src) {
    const image = new Image();
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
    });
    image.src = src;
    return loaded.then(() => image, () => { throw new Error(`Failed to load image: ${src.slice(0, 80)}`); });
  }

  function comparePixels(a, b, diff, pixels) {
    let changedPixels = 0, sumAbs = 0, sumSq = 0;
    for (let i = 0; i < a.length; i += 4) {
      let delta = 0;
      for (let channel = 0; channel < 4; channel++) delta += Math.abs(a[i + channel] - b[i + channel]);
      delta /= 1020;
      sumAbs += delta;
      sumSq += delta * delta;
      const changed = delta > threshold;
      if (changed) changedPixels++;
      const tint = changed ? Math.max(0, 80 - delta * 80) : 0;
      diff[i] = changed ? 255 : shade(a[i]);
      diff[i + 1] = changed ? tint : shade(a[i + 1]);
      diff[i + 2] = changed ? tint : shade(a[i + 2]);
      diff[i + 3] = 255;
    }
    return { changedPixels, totalPixels: pixels, diffPixelRatio: changedPixels / pixels, meanAbsDiff: sumAbs / pixels, rmse: Math.sqrt(sumSq / pixels) };
  }

  function shade(channel) { return Math.round(channel * 0.25 + 245 * 0.75); }

  const [left, right] = await Promise.all([loadImage(original), loadImage(clone)]);
  const width = Math.max(left.naturalWidth, right.naturalWidth);
  const height = Math.max(left.naturalHeight, right.naturalHeight);
  const canvases = Array.from({ length: 3 }, () => document.createElement("canvas"));
  for (const canvas of canvases) Object.assign(canvas, { width, height });
  const [ctxA, ctxB, ctxDiff] = canvases.map(canvas => canvas.getContext("2d"));
  for (const ctx of [ctxA, ctxB]) ctx.fillStyle = "white";
  for (const ctx of [ctxA, ctxB]) ctx.fillRect(0, 0, width, height);
  ctxA.drawImage(left, 0, 0);
  ctxB.drawImage(right, 0, 0);
  const [a, b] = [ctxA, ctxB].map(ctx => ctx.getImageData(0, 0, width, height));
  const diff = ctxDiff.createImageData(width, height);
  const metrics = comparePixels(a.data, b.data, diff.data, width * height);
  ctxDiff.putImageData(diff, 0, 0);
  return {
    original: { width: left.naturalWidth, height: left.naturalHeight },
    clone: { width: right.naturalWidth, height: right.naturalHeight },
    comparedCanvas: { width, height }, threshold, ...metrics,
    diffPngDataUrl: canvases[2].toDataURL("image/png"),
  };
}

export async function compareInBrowser({ page, original, clone, threshold }, _optional = {}) {
  return page.evaluate(compareScreenshotsInPage, { original, clone, threshold });
}

function writeDiffPng(file, diffDataUrl, fsPort) {
  const base64 = diffDataUrl.replace(/^data:image\/png;base64,/, "");
  fsPort.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fsPort.writeFileSync(file, Buffer.from(base64, "base64"));
}

async function visualDiff(args, deps) {
  const { chromium } = deps.loadPlaywright();
  const browser = await deps.launchChromium(chromium);
  const page = await browser.newPage();
  const result = await compareInBrowser({ page, original: imageDataUrl({ file: args.original }, { fsPort: deps.fs }), clone: imageDataUrl({ file: args.clone }, { fsPort: deps.fs }), threshold: args.threshold });
  await browser.close();

  const diffDataUrl = result.diffPngDataUrl;
  delete result.diffPngDataUrl;
  result.visualScore = scoreFromDiff({ diffRatio: result.diffPixelRatio, meanAbsDiff: result.meanAbsDiff });
  result.files = {
    original: path.resolve(args.original),
    clone: path.resolve(args.clone),
    diff: args.diff ? path.resolve(args.diff) : "",
  };

  deps.fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  deps.fs.writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
  if (args.diff) writeDiffPng(args.diff, diffDataUrl, deps.fs);

  deps.log(path.resolve(args.out));
  return 0;
}

/**
 * CLI entry: compare two screenshots, write metrics JSON (+ optional diff PNG).
 * @returns {Promise<number>} exit code (0 ok, 1 usage error or failure).
 */
export async function main({ argv }, deps = {}) {
  const io = { ...DEFAULT_DEPS, ...deps };
  return runCli({ label: "visual-diff", body: () => {
    const args = parseArgs({ argv });
    if (args.help || !args.original || !args.clone) {
      usage({}, { log: io.log });
      return args.help ? 0 : 1;
    }
    return visualDiff(args, io);
  }, report: io.error });
}

await runIfMain({ moduleUrl: import.meta.url, main }, { stdout: process.stdout, stderr: process.stderr });
