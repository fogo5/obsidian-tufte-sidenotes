import { parseSidenotes } from "../src/parser";
const para = (i: number) => `Paragraph ${i} with some *markdown* text, a [[link]] and a footnote[^n${i}] plus an inline^[margin ${i}] note, \`code [^x]\` and more words to pad the line out a bit.\n\n`;
let body = ""; let defs = "";
for (let i = 0; i < 2000; i++) { body += para(i); defs += `[^n${i}]: Definition ${i} with **bold**.\n`; }
const text = body + "\n" + defs;
console.log("size KB", (text.length / 1024).toFixed(0));
for (let r = 0; r < 3; r++) { const t = performance.now(); const idx = parseSidenotes(text); console.log("parse ms", (performance.now() - t).toFixed(2), idx.notes.length); }
const plain = "Just text without notes.\n".repeat(20000);
let t = performance.now(); parseSidenotes(plain); console.log("no-notes doc", (plain.length/1024).toFixed(0), "KB ms", (performance.now() - t).toFixed(2));
