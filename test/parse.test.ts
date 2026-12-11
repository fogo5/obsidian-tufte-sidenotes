import { parseSidenotes, serializeNote } from "../src/parser";
import { readFileSync } from "node:fs";
const text = readFileSync(process.argv[2] ?? new URL("./fixtures/playground.md", import.meta.url), "utf8");
const idx = parseSidenotes(text);
for (const n of idx.notes) console.log(n.key.padEnd(10), String(n.num).padStart(2), JSON.stringify(text.slice(n.anchor, n.anchor + 15)), "|", JSON.stringify(n.text).slice(0, 70), "| src:", JSON.stringify(text.slice(n.contentFrom, n.contentTo)).slice(0, 50));
console.log("marks:"); for (const m of idx.marks) console.log(" ", m.kind, m.key, m.num, m.primary, JSON.stringify(text.slice(m.from, m.to)), m.from);
console.log("blocks:"); for (const b of idx.blocks) console.log(" ", JSON.stringify(text.slice(b.from, b.to)).slice(0, 80), "...", JSON.stringify(text.slice(b.to - 20, b.to)));
const w = idx.byKey.get("fn:wrap")!;
console.log("serialize:", JSON.stringify(serializeNote(w, w.text + "\n\nthird para")));
