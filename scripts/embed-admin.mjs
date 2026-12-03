// Copies admin/admin.html into worker.js (between the ADMIN_HTML markers), so worker.js stays one file to paste.
// Run after editing the page: node scripts/embed-admin.mjs
import { readFileSync, writeFileSync } from "node:fs";
const html = readFileSync(new URL("../admin/admin.html", import.meta.url), "utf8");
const path = new URL("../worker.js", import.meta.url);
const src = readFileSync(path, "utf8");
const start = "// ADMIN_HTML start (made by scripts/embed-admin.mjs from admin/admin.html, do not edit here)\n";
const end = "// ADMIN_HTML end\n";
const block = start + "const ADMIN_HTML = " + JSON.stringify(html) + ";\n" + end;
const i = src.indexOf(start), j = src.indexOf(end);
const out = i >= 0 && j > i ? src.slice(0, i) + block + src.slice(j + end.length) : src.replace(/\n*$/, "\n\n") + block;
writeFileSync(path, out);
console.log("embedded", html.length, "characters");
