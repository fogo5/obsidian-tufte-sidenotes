# Sidenote playground

The lighthouses of the northern coast[^quarry] were built from grey granite and lit with whale oil.^[An unnumbered margin note, written inline.] Nobody remembers who first spoke the binding words, but the masons' guild claims the honour.[^guild]

A second paragraph with a **long** run of text so that it wraps across several lines in the editor, and then a reference near the end of the paragraph to test vertical alignment on wrapped lines.[^wrap] More text follows the reference so the line keeps going for a while longer.

```marginnote
A fenced, **unnumbered** margin note. It can hold *markdown*, lists:
- one
- two
```

Third paragraph, which the fence above sits beside. Short.
![[figure.png]]
```marginnotenumbered
A fenced, numbered margin note.
```

Fourth paragraph. Two refs close together[^a] to test[^b] collision handling.

> Quote with a footnote inside[^quote].

- List item with a note[^list]
- Another item

Reusing an earlier reference[^quarry] should not duplicate the note.

| Table | With note |
| ----- | --------- |
| cell  | here[^tbl] |

`code with [^notaref] inside` and a code block:

```
[^alsonotaref]
```

[^quarry]: The **northern coast** lies three days' sail from [[Harbour Town]].

    ![[figure.png]]
[^guild]: The Guild of Lamplighters, founded long ago.
    ![[figure.png]]
[^wrap]: This note belongs to a reference at the end of a wrapped line.
    It has a second, indented continuation line.

    And a second paragraph.
[^a]: Note A, which is fairly long so that it takes several lines in the margin and will collide with note B below it unless we push B down.
[^b]: Note B.
[^quote]: A note from inside a blockquote.
[^list]: A note from a list item.
[^tbl]: A note from a table cell.
[^orphan]: An orphan definition with no reference.
