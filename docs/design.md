# Design

Splince is part of [maltasphere](https://maltasphere.com) and uses its tokens unchanged (`web/src/styles/maltasphere.css`):
warm paper and ink, red, yellow and sea, Schibsted Grotesk for words, IBM Plex Mono for labels, times and ids, hairlines, pill buttons.
Only the corners differ: what floats or is touched (bubbles, menus, dialogs, fields, cards) is rounded by `--r`, `--r-bubble` and
`--r-sheet` in `app.css`. Panels, lists, lines and the stripe stay straight.

## The strands

The three-colour stripe of the brand is the signature here, and it always means something:

- **At rest** it is a line: connected, nothing happening.
- **Rippling** means activity: someone types, a file is uploaded, the connection is being restored.
- **In a call** it follows the voices.
- **Under a message** it counts: one strand when the server has it, two when it was delivered, three in colour once read.
- **Between scenes** it sweeps across the screen (theme, call, erase).
- **Held** it fills a button for actions that cannot be undone.
- **Spliced** into an S it is the mark.

Do not add a second decoration next to it.

## Principles

- Yellow is attention: unread, focus, speaking. Red is only for destructive actions and errors.
- Your own messages are ink on paper; other people's are paper with a hairline.
- Large type is set tight, labels are small, monospaced and wide.
- Phones: one column, panels slide in, hold a message for actions, pull it right to reply. Desktop: three columns, right-click,
  double-click to reply, ↑ to edit, Ctrl/⌘ K, N and comma.
- Motion explains where something comes from. With reduced motion everything still works, without movement.
- Touch targets are at least 44 px. Every icon button has a name. States are never shown by colour alone.
