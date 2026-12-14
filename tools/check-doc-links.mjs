#!/usr/bin/env node
// Проверка ссылок между документами: относительные ссылки и упоминания *.md в тексте.
// Запуск из корня репозитория: node tools/check-doc-links.mjs
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

const files = [
  ...["README.md", "AGENTS.md", "SECURITY.md"].map((f) => join(root, f)).filter(existsSync),
  ...walk(join(root, "docs")),
  ...walk(join(root, "design-system")),
];

const stripCode = (text) => text.replace(/^(```|~~~).*\n[\s\S]*?^\1.*$/gm, "");

function resolveMention(base, target) {
  const direct = resolve(base, target);
  if (existsSync(direct)) return direct;
  const fromRoot = resolve(root, target);
  return existsSync(fromRoot) ? fromRoot : null;
}

let broken = 0;
for (const file of files) {
  const text = stripCode(readFileSync(file, "utf8"));
  const targets = new Set();
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) targets.add(m[1]);
  for (const m of text.matchAll(/`([^`\s]+\.md)(?:#[^`]*)?`/g)) targets.add(m[1]);
  for (const raw of targets) {
    if (/^(https?:|mailto:|#)/i.test(raw)) continue;
    let target = raw.split("#")[0];
    try {
      target = decodeURIComponent(target);
    } catch {
      // оставляем как есть
    }
    if (!target) continue;
    const found = resolveMention(dirname(file), target);
    if (!found) {
      broken += 1;
      console.log(`${relative(root, file).split(sep).join("/")}: нет цели — ${raw}`);
    }
  }
}

if (broken) {
  console.log(`Ссылки: ${broken} битых`);
  process.exit(1);
}
console.log(`Ссылки: порядок, файлов ${files.length}`);
