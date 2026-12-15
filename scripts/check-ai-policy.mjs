import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const forbiddenPatterns = [
  /@anthropic-ai\//i,
  /\bfrom\s+["']anthropic["']/i,
  /\brequire\(["']anthropic["']\)/i,
  /ANTHROPIC_API_KEY/,
  /api\.anthropic\.com/i,
];

const filesToScan = ["package.json", ".env.example"];

function walkDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".next", ".git", "playwright-report", "test-results"].includes(entry.name)) {
        continue;
      }
      walkDir(full);
    } else if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(entry.name)) {
      filesToScan.push(path.relative(root, full));
    }
  }
}

walkDir(path.join(root, "src"));

const violations = [];
for (const relPath of filesToScan) {
  const fullPath = path.join(root, relPath);
  if (!fs.existsSync(fullPath)) continue;
  const content = fs.readFileSync(fullPath, "utf8");
  for (const pattern of forbiddenPatterns) {
    if (pattern.test(content)) {
      violations.push(`${relPath} matched forbidden pattern ${pattern}`);
    }
  }
}

if (violations.length > 0) {
  console.error("AI policy check failed:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`AI policy check passed (${filesToScan.length} files scanned).`);
