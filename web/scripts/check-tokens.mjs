// Fails if a stylesheet or component uses a raw design value instead of a token.
// Raw values are allowed only in src/styles/tokens.css.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../src/", import.meta.url).pathname;
const ALLOWED = new Set(["styles/tokens.css"]);

const CSS_RULES = [
  [/#[0-9a-f]{3,8}\b/i, "hex colour"],
  [/\b(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(/i, "colour function"],
  [/(?<![\w-])-?\d*\.?\d+(px|rem|em|pt)\b/, "length"],
  [/(?<![\w-])(white|black)(?![\w-])/, "named colour"],
  [/font-family\s*:(?!\s*var\()/, "font-family"],
  [/z-index\s*:\s*-?\d/, "z-index"],
  [/opacity\s*:\s*-?\d/, "opacity"],
  [/(^|[\s:])\d+ms\b/, "duration"],
];
// In TSX, catch inline styles with raw values, e.g. style={{ padding: 12 }} or "12px".
const TSX_RULES = [
  [/style=\{\{[^}]*:\s*-?\d/, "numeric inline style"],
  [/["'`][^"'`]*\d(px|rem)\b[^"'`]*["'`]/, "length string"],
  [/["'`]#[0-9a-f]{3,8}["'`]/i, "hex colour string"],
];

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(css|tsx)$/.test(name)) files.push(p);
  }
})(ROOT);

const problems = [];
for (const file of files) {
  const rel = relative(ROOT, file);
  if (ALLOWED.has(rel)) continue;
  const rules = file.endsWith(".css") ? CSS_RULES : TSX_RULES;
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const code = line.replace(/\/\*.*?\*\/|\/\/.*$/g, "");
    for (const [re, what] of rules) {
      if (re.test(code)) problems.push(`${rel}:${i + 1}  raw ${what}: ${line.trim()}`);
    }
  });
}

if (problems.length) {
  console.error(`Design tokens: ${problems.length} raw value(s) outside tokens.css:\n` + problems.join("\n"));
  process.exit(1);
}
console.log(`Design tokens: OK (${files.length} files checked)`);
