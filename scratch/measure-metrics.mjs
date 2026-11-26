import fs from "fs";
import path from "path";

function getAllFiles(dir, exts, ignoreDirs = ["node_modules", ".git", "dist", "build", "scratch"]) {
  let results = [];
  const list = fs.readdirSync(dir);
  for (const file of list) {
    const full = path.join(dir, file);
    const stat = fs.statSync(full);
    if (stat && stat.isDirectory()) {
      if (!ignoreDirs.includes(file)) {
        results = results.concat(getAllFiles(full, exts, ignoreDirs));
      }
    } else {
      if (exts.some(ext => file.endsWith(ext))) {
        results.push(full);
      }
    }
  }
  return results;
}

// 1. HTML style= occurrences
const htmlFiles = getAllFiles(".", [".html"]);
let htmlStyleCount = 0;
for (const file of htmlFiles) {
  const content = fs.readFileSync(file, "utf8");
  const matches = content.match(/style=["'][^"']*["']/gi) || [];
  htmlStyleCount += matches.length;
}

// 2. CSS !important occurrences
const cssFiles = getAllFiles("css", [".css"]);
let cssImportantCount = 0;
let hardcodedHexInCss = 0;
for (const file of cssFiles) {
  const content = fs.readFileSync(file, "utf8");
  const importantMatches = content.match(/!important/gi) || [];
  cssImportantCount += importantMatches.length;
  if (!file.includes("variables.css")) {
    const hexMatches = content.match(/#(?:[0-9a-fA-F]{3,4}){1,2}\b/g) || [];
    hardcodedHexInCss += hexMatches.length;
  }
}

// 3. Emoji count in UI (excluding tests and whatsapp templates if marked)
const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1FA70}-\u{1FAFF}]/gu;
let emojiCount = 0;
const allUiFiles = [...htmlFiles, ...getAllFiles("js", [".js"])];
for (const file of allUiFiles) {
  const content = fs.readFileSync(file, "utf8");
  const lines = content.split("\n");
  for (const line of lines) {
    if (line.includes("wa.me") || line.includes("whatsapp") || line.includes("WhatsApp")) {
      continue; // Skip outbound WhatsApp templates
    }
    const matches = line.match(emojiRegex);
    if (matches) {
      emojiCount += matches.length;
    }
  }
}

console.log("==================================================");
console.log("  METRICS SNAPSHOT");
console.log("==================================================");
console.log(`HTML style="" occurrences:       ${htmlStyleCount}`);
console.log(`CSS !important occurrences:      ${cssImportantCount}`);
console.log(`CSS hardcoded hex (non-tokens):  ${hardcodedHexInCss}`);
console.log(`UI Emoji occurrences:            ${emojiCount}`);
console.log("==================================================");
