#!/usr/bin/env node
// Vendor the unbash bash parser into the guard plugin.
//
// A plugin installs without node_modules, so the guard cannot import `unbash` at runtime. This copies the ESM
// files reachable from unbash's parser entry (node_modules/unbash/dist/parser.js, following relative imports and
// exports) to plugins/guard/core/vendor/unbash/<name>.mjs, with every relative `./x.js` specifier rewritten to
// `./x.mjs`, plus its LICENSE. Any other file in that directory is removed.
//
//   node scripts/vendor_unbash.mjs           write the files
//   node scripts/vendor_unbash.mjs --check   write nothing; exit 1 listing each missing, stale or extra file
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(REPO_ROOT, "node_modules", "unbash");
const TARGET = join(REPO_ROOT, "plugins", "guard", "core", "vendor", "unbash");
const ENTRY = "parser.js";
const RELATIVE_SPECIFIER = /(\bfrom\s*)"\.\/([A-Za-z0-9_-]+)\.js"/g;
function reachable() {
    const seen = new Set();
    const queue = [ENTRY];
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
        if (seen.has(name)) {
            continue;
        }
        seen.add(name);
        const text = readFileSync(join(SOURCE, "dist", name), "utf-8");
        for (const m of text.matchAll(RELATIVE_SPECIFIER)) {
            queue.push(`${m[2] ?? ""}.js`);
        }
    }
    return [...seen].sort();
}
function expected() {
    const pkg = JSON.parse(readFileSync(join(SOURCE, "package.json"), "utf-8"));
    const header = `// Vendored from unbash@${pkg.version} (ISC, Lars Kappert) by scripts/vendor_unbash.mjs: never edit; \`make build\` regenerates it.\n`;
    const files = new Map();
    for (const name of reachable()) {
        const text = readFileSync(join(SOURCE, "dist", name), "utf-8")
            .replace(/\r\n/g, "\n")
            .replace(RELATIVE_SPECIFIER, '$1"./$2.mjs"');
        files.set(`${name.slice(0, -3)}.mjs`, header + text);
    }
    files.set("LICENSE", readFileSync(join(SOURCE, "LICENSE"), "utf-8").replace(/\r\n/g, "\n"));
    return files;
}
export function run(argv = process.argv.slice(2)) {
    const check = argv.includes("--check");
    if (!existsSync(join(SOURCE, "package.json"))) {
        console.error("ERROR: node_modules/unbash missing - run `npm ci` first");
        return false;
    }
    const files = expected();
    const present = existsSync(TARGET) ? readdirSync(TARGET) : [];
    const problems = [];
    for (const [name, content] of files) {
        const path = join(TARGET, name);
        const rel = relative(REPO_ROOT, path);
        if (!existsSync(path)) {
            problems.push(`  MISSING: ${rel}`);
        }
        else if (readFileSync(path, "utf-8") !== content) {
            problems.push(`  OUT OF SYNC: ${rel}`);
        }
    }
    for (const name of present) {
        if (!files.has(name)) {
            problems.push(`  EXTRA: ${relative(REPO_ROOT, join(TARGET, name))}`);
        }
    }
    if (check) {
        if (problems.length > 0) {
            for (const p of problems) {
                console.error(p);
            }
            console.error("\nRun `make build` to regenerate.");
            return false;
        }
        console.log("Vendored unbash is up to date.");
        return true;
    }
    mkdirSync(TARGET, { recursive: true });
    for (const name of present) {
        if (!files.has(name)) {
            rmSync(join(TARGET, name), { recursive: true, force: true });
        }
    }
    for (const [name, content] of files) {
        writeFileSync(join(TARGET, name), content, "utf-8");
    }
    console.log(`  vendored ${String(files.size)} files into ${relative(REPO_ROOT, TARGET)}`);
    return true;
}
export function main(argv = process.argv.slice(2)) {
    if (!run(argv)) {
        process.exit(1);
    }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    try {
        main();
    }
    catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exit(1);
    }
}
