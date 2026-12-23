#!/usr/bin/env node
/**
 * Keeps real life out of the examples. Every test, eval and code comment may only
 * use made-up details, so this looks at all of their text and fails on:
 *  - a capitalised word that is not in example-words.txt (names, places, businesses);
 *  - a date from 2026 to 2036: examples live in 2037 and 2038, which have the same
 *    weekdays and clock changes as 2026 and 2027;
 *  - an email, phone number, postcode, number plate or long number that is not a
 *    reserved or listed example.
 *
 * A new word fails until someone has looked at it. If it is made up, or just an
 * ordinary word, add it with: node scripts/check-examples.mjs --add Word Other
 * Words written in lower case are not checked, so this does not replace reading the diff.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const LIST = "scripts/example-words.txt";
const SKIP = /^(worker-configuration\.d\.ts|public\/|mobile\/web\/|scripts\/check-examples\.mjs)/;
// The nickname dictionary is a list of ordinary given names, and so is its test.
const NICKNAMES = /^(src\/graph\/names\.ts|test\/given-names\.test\.ts)$/;
const isExampleFile = (f) =>
  /^(test|evals|e2e|mobile\/test|mobile\/integration_test)\/|\.test\.ts$|\/demo_api\.dart$/.test(f);

const allowed = new Set(readFileSync(LIST, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("#")));
const flag = process.argv[2];
if (flag === "--add") {
  for (const w of process.argv.slice(3)) allowed.add(w);
  save();
  process.exit(0);
}

function save() {
  const head = readFileSync(LIST, "utf8").split(/\r?\n/).filter((l) => l.startsWith("#"));
  const words = [...allowed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  writeFileSync(LIST, [...head, ...words, ""].join("\n"));
}

/** Pieces of text to check, as [offset, text]. */
function textOf(file, source) {
  if (file.endsWith(".md")) return [[0, source]];
  if (file.endsWith(".dart")) {
    const all = isExampleFile(file);
    return [...source.matchAll(/\/\/.*|'''[\s\S]*?'''|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g)]
      .filter((m) => all || m[0].startsWith("//"))
      .map((m) => [m.index, m[0]]);
  }
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out = new Map();
  const visit = (node) => {
    for (const r of [
      ...(ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(source, node.end) ?? []),
    ]) out.set(r.pos, source.slice(r.pos, r.end));
    const isText =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ||
      node.kind === ts.SyntaxKind.RegularExpressionLiteral;
    if (isText && isExampleFile(file)) out.set(node.getStart(tree), node.getText(tree));
    node.getChildren(tree).forEach(visit);
  };
  visit(tree);
  return [...out];
}

const okEmail = /(?:\.|@)(?:example|test|invalid|local)$|(?:\.|@)example\.(?:com|org|net)$/i;
const okPhone = /^(?:(?:\+?44|0)7700900\d{3}|(?:\+?44|0)1632960\d{3})$/;
const checks = [
  ["word", /(?<![A-Za-z])[A-Z][a-z\u00e0-\u00ff]{2,}/g, (m) => allowed.has(m)],
  ["date", /(?<!\d)20(?:2[6-9]|3[0-6])-?[01]\d-?[0-3]\d(?!\d)/g, (m, before) => /(?:specs|plans)\/$/.test(before) || allowed.has(m)],
  ["email", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => okEmail.test(m) || allowed.has(m)],
  ["phone number", /(?<![\d.])(?:\+44|0)\d[\d ]{8,11}\d(?!\d)/g, (m) => okPhone.test(m.replace(/ /g, "")) || allowed.has(m)],
  ["postcode or number plate", /\b(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|[A-Z]{2}\d{2} ?[A-Z]{3})\b/g, (m) => allowed.has(m)],
  ["long number", /(?<![\w.])\d{7,}(?![\w.])/g, (m) => okPhone.test(m) || allowed.has(m)],
];

const files = execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 1e8 })
  .split("\n")
  .filter((f) => (/\.(ts|tsx|mjs|js|dart)$/.test(f) || /^evals\/.*\.md$/.test(f)) && !SKIP.test(f) && !NICKNAMES.test(f));

const problems = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  for (const [at, text] of textOf(file, source)) {
    for (const [what, pattern, ok] of checks) {
      for (const m of text.matchAll(pattern)) {
        if (ok(m[0], text.slice(0, m.index))) continue;
        const line = source.slice(0, at + m.index).split("\n").length;
        problems.push({ what, value: m[0], where: `${file}:${line}` });
      }
    }
  }
}

if (flag === "--list") {
  console.log([...new Set(problems.map((p) => `${p.what}\t${p.value}\t${p.where}`))].join("\n"));
} else if (problems.length > 0) {
  console.error("These details in tests, evals or comments are not on the made-up list:\n");
  for (const p of problems.slice(0, 40)) console.error(`  ${p.where}  ${p.what}: ${p.value}`);
  if (problems.length > 40) console.error(`  …and ${problems.length - 40} more`);
  console.error("\nIf one comes from real life, replace it. If it is made up, add it with:");
  console.error("  node scripts/check-examples.mjs --add <value>");
  process.exit(1);
}
