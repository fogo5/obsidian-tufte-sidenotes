# Tufte Sidenotes for Obsidian

This plugin shows Markdown footnotes as Tufte-style sidenotes: each note sits in the margin, level with the line that refers to it. Short notes without a number go in the left margin as labels, the way Gwern's site does it. It works in Live Preview as well as Reading view, and you can edit a note directly in the margin.

![Sidenotes on the right, margin labels on the left](docs/hero.png)

## Features

The notes are ordinary Markdown footnotes, so nothing about your files changes. Another editor, or an export, still shows them as footnotes at the bottom.

In Live Preview the notes appear in the margin while you write. Click one to edit it there: changes go straight into the footnote in the file, `[[` autocompletes links, and pasted images are saved as attachments like anywhere else in Obsidian.

Numbered sidenotes go in the right margin and unnumbered notes in the left. Every note stays level with its line. When notes are crowded, or one is very tall, it's cut off with a fade, and you can hover or click to read the rest. Hovering a note also highlights the phrase it belongs to, and hovering the phrase highlights the note.

Right-click a note to convert it between a sidenote, a margin note and a block note, to delete it together with its definition, to copy it, or to jump to its source. There are also commands for inserting notes, moving between them, and tidying a note's footnotes (renumbering and sorting the definitions).

The layout follows the width of the pane. On a wide pane the notes use the free space as it is. On a medium one the text column narrows a little to make room. On a narrow pane or a phone the notes fold away, and you tap the number to open a note inline. PDF export keeps the notes in the margins.

Long notes stay fast, because only the notes near the screen are drawn and ordinary typing doesn't make the plugin re-read the whole document.

## Syntax

| Write | Get |
| --- | --- |
| `text[^1]` … `[^1]: The note.` | numbered sidenote (right) |
| `text^[The note.]` | unnumbered margin note (left) |
| `^[Label.] Paragraph…` | a label beside the paragraph |
| ` ```marginnote ` block | unnumbered block note beside the next paragraph (left) |
| ` ```marginnotenumbered ` block | numbered block note (right) |

In Live Preview the footnote definitions are hidden from the bottom of the note, since their text is already in the margin. Move the cursor onto one to see its source.

## Editing in the margin

![Editing a sidenote in the margin](docs/editing.png)

Click a note to edit its Markdown. If you'd rather select text in notes by dragging, switch editing to double-click in the settings. <kbd>Esc</kbd> takes you back to the text, and <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> move to the next or previous note.

## Crowded notes and hover linking

![A cut-off note opened by hovering, with its phrase highlighted](docs/hover.png)

When a note would run into the one below it, it's cut off where the next note begins and marked with ⋯. Hover to see all of it, or click the note (or its number) to keep it open. If you prefer the classic behaviour, where long notes push the following ones down, set *Crowded notes* to *Push down*.

## Narrow panes

<img src="docs/narrow.png" alt="Notes expand inline on a narrow pane" width="360">

When there's no room for margins, the numbers become buttons that open the note inline. Unnumbered notes get a ⊕ to tap instead.

## Settings

You can choose how crowded notes behave (cut off or push down), whether unnumbered notes go in the left margin, the column widths, the minimum width of the text column, the maximum height of a note, whether a click or a double-click starts editing, whether hovering highlights the matching phrase, and whether definitions are hidden in Live Preview. The plugin can also be turned off for Live Preview or for Reading view on its own.

If you use the Style Settings plugin, it adds options for the notes' font, size, line height and colours, and for the alignment and italics of left-margin notes.

To put numbered notes on the left in a particular note, give it `cssclasses: sidenotes-left`.

## Commands

- *Insert sidenote*
- *Insert margin note*
- *Edit sidenote at cursor*
- *Go to next sidenote* and *Go to previous sidenote*
- *Tidy footnotes*

## Install

The simplest way is [BRAT](https://github.com/TfTHacker/obsidian42-brat): add `fogo5/obsidian-tufte-sidenotes` as a beta plugin, and BRAT will keep it updated.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release, or build them yourself (`npm install && npm run build`, output in `dist/`). Copy them into `<vault>/.obsidian/plugins/tufte-sidenotes/`, then enable *Tufte Sidenotes* under *Settings → Community plugins*.

Development notes, the architecture and known limitations are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

---

Large language models were used to help write this project, including the code and this documentation.
