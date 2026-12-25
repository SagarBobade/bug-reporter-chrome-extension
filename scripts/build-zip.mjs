// Builds the Chrome Web Store zip: node scripts/build-zip.mjs (or npm run build)
//
// It packs only files committed to git (so nothing stray like .DS_Store or a local
// note gets in), leaves out tests and docs, checks that every file the extension
// loads is in the package, scans for API keys, runs the tests, and writes
// dist/bug-reporter-<version>.zip with a .sha256 file next to it.
// --allow-dirty builds from uncommitted changes (for trying a build, not for upload).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };

// Not part of the extension
const EXCLUDE = [/^test\//, /^docs\//, /^scripts\//, /^dist\//, /\.md$/, /^package(-lock)?\.json$/, /^\.git/];

if (!process.argv.includes("--allow-dirty") && git("status", "--porcelain", "--untracked-files=no").trim()) {
  fail("There are uncommitted changes. Commit them first, so the zip matches a commit (or pass --allow-dirty to try a build).");
}

const files = git("ls-files").split("\n").filter(Boolean).filter((f) => !EXCLUDE.some((re) => re.test(f)));
const has = new Set(files);
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// Every file the extension refers to must be in the package
const wanted = new Set([
  manifest.background?.service_worker, manifest.action?.default_popup,
  ...Object.values(manifest.icons || {}), ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
].filter(Boolean));
for (const f of files) {
  const text = /\.(html|js)$/.test(f) && !f.startsWith("lib/gif") ? read(f) : "";
  const dir = path.posix.dirname(f);
  for (const [, u] of text.matchAll(/<(?:script|link|img)\b[^>]*?(?:src|href)="([^"#?:]+)"/g)) wanted.add(path.posix.normalize(path.posix.join(dir, u)));
  for (const [, list] of text.matchAll(/(?:importScripts\(|files:\s*\[)([^)\]]*)/g)) for (const [, u] of list.matchAll(/["']([^"']+)["']/g)) wanted.add(u);
  for (const [, u] of text.matchAll(/getURL\(\s*["']([^"']+)["']/g)) wanted.add(u);
}
const missing = [...wanted].filter((f) => !has.has(f));
if (missing.length) fail(`Referenced but not in the package: ${missing.join(", ")}`);

// API keys and private keys must never ship
const SECRET = /sk-ant-[\w-]{20}|AIza[\w-]{30}|xai-\w{30}|sk-(?:proj-)?[A-Za-z0-9]{30}|ghp_\w{30}|-----BEGIN [A-Z ]*PRIVATE KEY/;
const leaked = files.filter((f) => !/\.(png|jpe?g|gif|ico)$/.test(f) && SECRET.test(read(f)));
if (leaked.length) fail(`Looks like a secret in: ${leaked.join(", ")}`);

execFileSync("npm", ["test", "--silent"], { cwd: root, stdio: "inherit" });

const out = path.join(root, "dist", `bug-reporter-${manifest.version}.zip`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
execFileSync("zip", ["-X", "-q", out, "-@"], { cwd: root, input: files.join("\n") });
const sum = createHash("sha256").update(fs.readFileSync(out)).digest("hex");
fs.writeFileSync(`${out}.sha256`, `${sum}  ${path.basename(out)}\n`);
console.log(`✔ ${path.relative(root, out)}: ${files.length} files, ${Math.round(fs.statSync(out).size / 1024)} KB, commit ${git("rev-parse", "--short", "HEAD").trim()}`);
console.log(`  sha256 ${sum}`);
