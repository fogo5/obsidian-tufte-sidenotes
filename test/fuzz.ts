// Fuzz: random edits; the fast-path mapped index must equal a fresh parse.
import { mapIndex, parseSidenotes, SidenoteIndex } from "../src/parser";
import { readFileSync } from "node:fs";
let text = readFileSync(new URL("./fixtures/playground.md", import.meta.url), "utf8");
const alphabet = "abc xyz [^]`~$%\\\n-   ^[]:".split("");
let seed = 31337; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const strip = (i: SidenoteIndex) => JSON.stringify({ n: i.notes.map(({ key, kind, num, anchor, contentFrom, contentTo, text, blockFrom, blockTo, hostEnd }) => ({ key, kind, num, anchor, contentFrom, contentTo, text, blockFrom, blockTo, hostEnd })), m: i.marks, b: i.blocks });
let idx = parseSidenotes(text); let fast = 0, slow = 0, bad = 0;
for (let it = 0; it < 200000; it++) {
  const from = Math.floor(rnd() * text.length); const del = rnd() < 0.3 ? Math.floor(rnd() * 3) : 0;
  const ins = rnd() < 0.8 ? (rnd() < 0.85 ? "abcdefgh "[Math.floor(rnd()*9)] : alphabet[Math.floor(rnd() * alphabet.length)]) : "";
  const to = Math.min(text.length, from + del);
  const next = text.slice(0, from) + ins + text.slice(to);
  const delta = ins.length - (to - from);
  const map = (p: number, a: -1 | 1) => (p < from ? p : p > to ? p + delta : p === from && p === to ? (a < 0 ? p : p + delta) : a < 0 ? from : from + ins.length);
  const lineAt = (p: number) => { const s = next.lastIndexOf("\n", p - 1) + 1; let e = next.indexOf("\n", p); if (e < 0) e = next.length; return { from: s, text: next.slice(s, e) }; };
  const m = mapIndex(idx, [{ fromA: from, toA: to, fromB: from, deleted: text.slice(from, to), inserted: ins }], map, lineAt);
  const full = parseSidenotes(next);
  if (m) { fast++; if (strip(m) !== strip(full)) { bad++; if (bad < 4) console.log("MISMATCH", JSON.stringify({ from, del: text.slice(from, to), ins, ctx: next.slice(from - 30, from + 30) })); } } else slow++;
  text = next; idx = full;
  if (text.length > 6000 || text.length < 800) { text = readFileSync(new URL("./fixtures/playground.md", import.meta.url), "utf8"); idx = parseSidenotes(text); }
}
console.log({ fast, slow, bad });
