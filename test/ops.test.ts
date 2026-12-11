import { parseSidenotes } from "../src/parser";
import { applyChanges, convertNote, deleteNote, tidyFootnotes, NoteKindTarget } from "../src/ops";
const doc = `# T

Alpha sentence.[^b] Beta^[inline note] here.

Gamma line with ref[^a] and more.

\`\`\`marginnote
Block body
- item
\`\`\`

Delta paragraph.

\`\`\`marginnotenumbered
Numbered block
\`\`\`

[^b]: Note B
    second line
[^a]: Note A
[^9]: orphan
`;
const show = (label: string, t: string) => console.log(`--- ${label}\n${t}`);
const run = (label: string, f: (t: string) => any) => { const idx = parseSidenotes(doc); const ch = f(doc); const out = applyChanges(doc, ch); show(label, out); const re = parseSidenotes(out); console.log("   notes:", re.notes.map(n => `${n.key}#${n.num}:${JSON.stringify(n.text)}`).join(" | ")); };
run("delete fn:b", t => deleteNote(t, parseSidenotes(t), "fn:b"));
run("delete in:0", t => deleteNote(t, parseSidenotes(t), "in:0"));
run("delete fe:0", t => deleteNote(t, parseSidenotes(t), "fe:0"));
for (const [k, tg] of [["fn:b","inline"],["fn:a","block"],["fn:a","blockNumbered"],["in:0","footnote"],["in:0","block"],["fe:0","footnote"],["fe:0","inline"],["fe:1","block"],["fe:1","footnote"]] as [string, NoteKindTarget][])
  run(`convert ${k} -> ${tg}`, t => convertNote(t, parseSidenotes(t), k, tg));
run("tidy", t => tidyFootnotes(t));
