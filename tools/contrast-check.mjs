#!/usr/bin/env node
// ============================================================================
// SUCCESS ACADEMY — DESIGN SYSTEM CONTRAST CHECKER (WCAG 2.1 AA)
// Parses css/variables.css, resolves tokens, and verifies all active
// text/surface pairs meet >= 4.5:1 for body text or >= 3.0:1 for large text/UI.
// Exits with code 1 on any failure.
// ============================================================================

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const variablesPath = path.resolve(__dirname, "../css/variables.css");

if (!fs.existsSync(variablesPath)) {
  console.error(`❌ Error: Could not find variables.css at ${variablesPath}`);
  process.exit(1);
}

const cssContent = fs.readFileSync(variablesPath, "utf8");

// Helper to parse CSS variable declarations from a block
function parseCssBlock(css, selectorPattern) {
  const match = css.match(selectorPattern);
  if (!match) return {};
  const blockContent = match[1];
  const vars = {};
  const regex = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = regex.exec(blockContent)) !== null) {
    vars[`--${m[1]}`] = m[2].trim();
  }
  return vars;
}

const lightVars = parseCssBlock(cssContent, /:root\s*\{([\s\S]*?)\n\}/);
const darkVars = parseCssBlock(cssContent, /\[data-theme=["']dark["']\]\s*\{([\s\S]*?)\n\}/);

// Resolve variable references (var(--x)) recursively
function resolveVar(val, varMap, fallbackMap = {}) {
  let current = val;
  let iterations = 0;
  while (current && current.includes("var(") && iterations < 10) {
    iterations++;
    current = current.replace(/var\((--[a-zA-Z0-9_-]+)(?:,\s*([^)]+))?\)/g, (_, name, fallback) => {
      if (varMap[name]) return varMap[name];
      if (fallbackMap[name]) return fallbackMap[name];
      return fallback ? fallback.trim() : "";
    });
  }
  return current;
}

// Convert Hex or named color to RGB
function hexToRgb(rawHex) {
  if (!rawHex) return null;
  let hex = rawHex.trim();
  // Strip trailing comments or other CSS tokens
  const hexMatch = hex.match(/#([0-9a-fA-F]{3,8})\b/);
  if (!hexMatch) return null;
  hex = hexMatch[1];

  if (hex.length === 3) {
    hex = hex.split("").map(c => c + c).join("");
  }
  if (hex.length === 8) {
    hex = hex.slice(0, 6); // ignore alpha for standard solid surface contrast
  }
  const intVal = parseInt(hex, 16);
  return [(intVal >> 16) & 255, (intVal >> 8) & 255, intVal & 255];
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function getLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function calculateContrast(hex1, hex2) {
  const rgb1 = hexToRgb(hex1);
  const rgb2 = hexToRgb(hex2);
  if (!rgb1 || !rgb2) return null;
  const l1 = getLuminance(rgb1);
  const l2 = getLuminance(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// Token pairs actually used in SUCCESS ACADEMY portal & landing page
const PAIRS_TO_TEST = [
  // LIGHT MODE
  { mode: "light", fg: "--c-forest", bg: "--surface-page", min: 4.5, desc: "Primary body text on page" },
  { mode: "light", fg: "--c-forest", bg: "--surface-card", min: 4.5, desc: "Card heading / ink text" },
  { mode: "light", fg: "--c-text-secondary", bg: "--surface-card", min: 4.5, desc: "Secondary text on card" },
  { mode: "light", fg: "--c-text-muted", bg: "--surface-card", min: 4.5, desc: "Muted text on card/table" },
  { mode: "light", fg: "--c-primary-strong", bg: "--surface-card", min: 4.5, desc: "Primary text / link on card" },
  { mode: "light", fg: "--c-primary-strong", bg: "--surface-page", min: 4.5, desc: "Primary link on page canvas" },
  { mode: "light", fg: "--c-white", bg: "--c-primary-strong", min: 4.5, desc: "White text on primary button" },
  { mode: "light", fg: "--c-white", bg: "--c-forest", min: 4.5, desc: "White text on forest sidebar" },
  { mode: "light", fg: "--c-primary", bg: "--c-forest", min: 3.0, desc: "Primary accent icon/text on forest" },
  { mode: "light", fg: "--c-success", bg: "--surface-card", min: 4.5, desc: "Success badge/text on card" },
  { mode: "light", fg: "--c-warning", bg: "--surface-card", min: 4.5, desc: "Warning badge/text on card" },
  { mode: "light", fg: "--c-danger", bg: "--surface-card", min: 4.5, desc: "Danger badge/text on card" },
  { mode: "light", fg: "--c-info", bg: "--surface-card", min: 4.5, desc: "Info badge/text on card" },
  { mode: "light", fg: "--c-white", bg: "--c-danger", min: 4.5, desc: "White text on danger button" },

  // DARK MODE
  { mode: "dark", fg: "--c-text", bg: "--surface-page", min: 4.5, desc: "Dark mode body text on page" },
  { mode: "dark", fg: "--c-text", bg: "--surface-card", min: 4.5, desc: "Dark mode text on card" },
  { mode: "dark", fg: "--c-text-secondary", bg: "--surface-card", min: 4.5, desc: "Dark mode secondary on card" },
  { mode: "dark", fg: "--c-text-muted", bg: "--surface-card", min: 4.5, desc: "Dark mode muted on card" },
  { mode: "dark", fg: "--c-primary", bg: "--surface-card", min: 4.5, desc: "Dark mode primary accent on card" },
  { mode: "dark", fg: "--c-primary", bg: "--surface-page", min: 4.5, desc: "Dark mode primary accent on page" },
  { mode: "dark", fg: "--c-white", bg: "--surface-sidebar", min: 4.5, desc: "White text on dark sidebar" },
  { mode: "dark", fg: "--c-white", bg: "--c-primary-strong", min: 4.5, desc: "White on primary strong button" },
  { mode: "dark", fg: "--c-success", bg: "--surface-card", min: 4.5, desc: "Dark mode success text on card" },
  { mode: "dark", fg: "--c-warning", bg: "--surface-card", min: 4.5, desc: "Dark mode warning text on card" },
  { mode: "dark", fg: "--c-danger", bg: "--surface-card", min: 4.5, desc: "Dark mode danger text on card" },
  { mode: "dark", fg: "--c-info", bg: "--surface-card", min: 4.5, desc: "Dark mode info text on card" }
];

console.log("================================================================================");
console.log("  SUCCESS ACADEMY DESIGN SYSTEM — COLOR CONTRAST VERIFICATION (WCAG 2.1 AA)");
console.log("================================================================================\n");

let failures = 0;
let passes = 0;

console.log(
  "Mode  | Foreground Token       | Background Token     | FG Hex  | BG Hex  | Ratio   | Min Req | Result"
);
console.log(
  "------+------------------------+----------------------+---------+---------+---------+---------+-------"
);

for (const pair of PAIRS_TO_TEST) {
  const isDark = pair.mode === "dark";
  const varMap = isDark ? darkVars : lightVars;
  const fallbackMap = isDark ? lightVars : {};

  const rawFg = varMap[pair.fg] || fallbackMap[pair.fg];
  const rawBg = varMap[pair.bg] || fallbackMap[pair.bg];

  const resolvedFg = resolveVar(rawFg, varMap, fallbackMap);
  const resolvedBg = resolveVar(rawBg, varMap, fallbackMap);

  const ratio = calculateContrast(resolvedFg, resolvedBg);

  if (ratio === null) {
    console.log(
      `${pair.mode.padEnd(5)} | ${pair.fg.padEnd(22)} | ${pair.bg.padEnd(20)} | UNRESOLVED           | FAIL`
    );
    failures++;
    continue;
  }

  const ratioFormatted = ratio.toFixed(2) + ":1";
  const isPass = ratio >= pair.min;
  const statusStr = isPass ? "✓ PASS" : "✗ FAIL";

  if (isPass) {
    passes++;
  } else {
    failures++;
  }

  const fgHexClean = (resolvedFg.match(/#[0-9a-fA-F]{3,8}/) || [resolvedFg])[0];
  const bgHexClean = (resolvedBg.match(/#[0-9a-fA-F]{3,8}/) || [resolvedBg])[0];

  console.log(
    `${pair.mode.padEnd(5)} | ${pair.fg.padEnd(22)} | ${pair.bg.padEnd(20)} | ${fgHexClean.padEnd(7)} | ${bgHexClean.padEnd(7)} | ${ratioFormatted.padEnd(7)} | ${(pair.min.toFixed(1) + ":1").padEnd(7)} | ${statusStr}`
  );
}

console.log("\n================================================================================");
console.log(`  CONTRAST AUDIT SUMMARY: ${passes} PASSED, ${failures} FAILED`);
console.log("================================================================================\n");

if (failures > 0) {
  console.error("❌ Contrast check FAILED. One or more color pairs do not meet WCAG 2.1 AA requirements.");
  process.exit(1);
} else {
  console.log("✓ All color pairs meet or exceed WCAG 2.1 AA contrast requirements.");
  process.exit(0);
}
