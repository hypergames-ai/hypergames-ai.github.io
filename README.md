# hypergames-ai.github.io

A single static page: Matrix-style green digital rain across a black viewport, with a centred
panel the rain can't enter. Half the drops that reach the panel's top edge splatter, the rest
slip behind it; every stream carries on behind the panel and re-emerges below it. The whole
composition scales with the window and never scrolls. The panel is a small console that types
out film-style "programs" behind a heartbeat cursor.

No framework, no network requests. The page itself needs no build step; one optional command,
`node tools/build-text.js`, refreshes the text copy it carries for readers that can't run it (see
[Text copy](#text-copy)).

## Run it

Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server
# then visit http://localhost:8000
```

GitHub Pages can serve the repository root as-is.

## Files

| File | What it does |
|---|---|
| `index.html` | Two canvases with the panel between them, the panel's full-screen button; inline SVG favicon; the site's text as hidden HTML and the description tag (both written by `tools/build-text.js`) |
| `style.css` | Fixed full-viewport layers, no scrolling, panel size/centring/border/glow |
| `rain.js` | Config, resize/DPR handling, rain simulation, splashes, render loop |
| `console.js` | Console programs, parser, runner, text layout (word wrap, centred runs, embeds and their captions), heartbeat cursor and WebGL glow |
| `fonts/OFL.txt` | Licence for Courier Prime, the console font (embedded in `style.css`) |
| `transcript.txt` | The site's text, as the footer's Transcript link downloads it (written by `tools/build-text.js`) |
| `tools/build-text.js` | Regenerates `transcript.txt` and the text copy in `index.html` from `console.js` (Node) |

## How it scales

Every size is in `u = max(innerWidth, innerHeight) / 100` (CSS `1vmax`): glyph cells, the
panel's border, glow, padding and font, particle sizes and speeds. Rain speeds are in cells per
second. In a landscape window the column count is constant, so shrinking the window gives the
same picture, smaller.

The console's font and the panel's padding are the exception in windows wider than 16:9: there they
follow the height instead (as if the window were 16:9), so the panel always fits the same 19 rows
it shows at 1920×1080 and a shorter window shrinks the text rather than losing rows. Narrower and
portrait windows show more rows.

Portrait windows are sized differently. The panel takes `90vw × 70dvh` (the `--portrait-panel-w`
and `--portrait-panel-h` custom properties at the top of `style.css`), and the console's font is as
large as lets the text area hold a fixed grid: `CFG.portraitCols` × `CFG.portraitRows` in
`console.js` (40 × 34). Whichever of the two runs out first sets the size, so a phone gets exactly
40 columns and a portrait tablet gets more columns at 34 rows. Both sides test
`(orientation: portrait)`, so CSS and JS switch together; landscape is unaffected.

Since the column count changes with the window, the console wraps text by word: a line breaks
at the last space that fits, the spaces at the break hang off its end, and only a word wider than
the whole line breaks mid-word. Copy needs no hand-placed line breaks; a `\n` is a hard break and
blank lines stay paragraph gaps. While a word is being typed, the layout measures the rest of it
(up to the next space, even when it carries on past a tag, a pause or a link's end) ahead of time,
so a word that won't fit starts on the next line from its first letter rather than jumping there
halfway. A `<center>` run longer than a line wraps the same
way, worked out from its full text, and each row is centred on its own. A centred caption straight
after an `<image-embed>` or `<video-embed>` takes as many rows as it wraps to, and the image or
video sizes itself to the space left. When that leaves room (a single picture in a tall window),
media and caption go together as one block centred in the area, the caption just under the media.
The text after an image waits until the image has loaded, so its caption doesn't jump. Every resize lays the text out afresh.

The panel is `75vw × 60vh` (`60dvh` where supported), defined only in `style.css`. `rain.js`
reads its geometry from the DOM on every resize, so changing the panel's CSS keeps the splashes
aligned.

The green diagonal arrow in the panel's top-right corner (`#size-toggle`) switches the panel
between that size and the whole window (`#panel.full`), with no transition. The text lays out
afresh for the new size: in landscape the font stays and there are more columns and rows; in
portrait the 40-column grid fits the wider panel, so the type grows and there are more rows.
`rain.js` watches the panel with a `ResizeObserver`, so it follows the toggle too.

## Tuning: `CFG` at the top of `rain.js`

| Key | Default | Meaning |
|---|---|---|
| `cellU` | `1.2` | Glyph cell size in `u` (≈23 px on a 1920-wide window, ~84 columns) |
| `minCellPx` | `0` | Minimum cell size in px; `0` = pure scaling |
| `dropsPerColumn` | `3` | Independent drops sharing each column |
| `speedMin`, `speedMax` | `8`, `24` | Drop speed range, cells per second |
| `tailMin`, `tailMax` | `10`, `30` | Cells a head travels past the bottom before the drop recycles (never before its trail has left the screen) |
| `fade` | `0.0645` | Trail decay per simulation step for the shortest trail (higher = shorter) |
| `trailMin`, `trailMax` | `1`, `4` | Each drop's trail length as a multiple of the shortest, on a bell curve between the two |
| `mutate` | `0.02` | Chance per drop, each time it advances a cell, that one trail glyph flickers |
| `maxWait` | `2.0` | Max seconds a finished drop waits before restarting |
| `density` | `1.0` | Fraction of drops that are ever active |
| `splashChance` | `0.5` | Fraction of drops that splatter on reaching the panel; the rest pass behind it |
| `splashMin`, `splashMax` | `8`, `14` | Particles per splash |
| `maxParticles` | `400` | Hard cap on live particles |
| `colors` | head `#e6ffe6`, body `#00ff41`, bg `#000` | Hex colours (`#rrggbb` for head and body) |
| `goldColors` | head `#fff5c2`, body `#ffc800` | Head and body after `<gold-rain>` (`#rrggbb`) |
| `fontWeight` | `400` | Rain glyph weight: `'normal'` (400), `'bold'` (700) or `100`–`900`. In-between weights need the font to have them: the katakana (Hiragino on macOS) do, but Menlo's digits only have regular and bold, switching at 600 |
| `reducedMotion` | `'auto'` | `'auto'` follows `prefers-reduced-motion`; `true`/`false` force it. Reduced = half density, half speed |

## Console

`console.js` runs the startup sequence once from launch, starting at the program tagged `start`
(`<tag>start</tag>`) and going on in order, then leaves the screen as the last one left it. Each program clears the screen, then types
its text one character at a time (`CFG.charMs`, default 16 ms, ±50% jitter). Program syntax:

| In the program text | Effect |
|---|---|
| `\n` | New line |
| `<delay>4000ms</delay>` | Pause; the cursor blinks meanwhile |
| `<wait-click>` | Pause until the visitor clicks anywhere on the page; the cursor blinks meanwhile. The click isn't consumed: on an `<a>` link it still opens or downloads (and the program carries on), on a `<prog>` link or `< BACK` it navigates away as usual, and anywhere else it just carries on. The click that started the program doesn't count. Clicks inside a video embed don't reach the page, so they don't count either |
| `<cls>` | Clear the screen; the cursor returns to the top left |
| `<replace hold="2000ms">old<with hold="1000ms">new</replace>` | Type *old*, hold, backspace it one character at a time (`CFG.eraseMinMs`–`eraseMaxMs`, 30–100 ms apart), hold again, then type *new*. Both holds are optional |
| `MM-DD-YY`, `HH:MM:SS`, `HH:MM` | Replaced with the local date and time when the program starts |
| `<tag>label</tag>` (very first characters) | Names the program, for links; label is `a-z`, `0-9`, `_`. Not displayed |
| `<prog ref="label">text</prog>` | A clickable, underlined link to the program tagged *label* (no tags inside *text*), drawn like `<high>` text (lighter green, bold), as `<a>` links are; inside `<grey>` it's grey instead. Grey, still underlined, and inert if no program has that tag |
| `<prog ref="label" one-way>text</prog>` | Same, but the linked program shows without `< BACK` and becomes the base page: the nav stack starts over from it |
| `<prog ref="label" no-stack>text</prog>` | On a page with `< BACK`: the linked program replaces the current page instead of stacking on it, so its back link goes where the current page's would have, and reads `< MENU` instead of `< BACK` (going back to such a page later shows `< MENU` again). Chain main → a → b → c with no-stack links from a and b, and BACK from any of them returns to main. On the base page (no `< BACK`) it replaces the base page, i.e. acts as `one-way`. With `one-way` too, `one-way` wins |
| `<prog ref=back>text</prog>` | A link that does exactly what `< BACK` does: the previous page re-renders instantly, with no typing or delays. It's drawn like any other `<prog>` link (lighter green, bold, underlined; `<grey>` and `bmpage` apply). `back` is reserved, never a program's tag. If there's no page to go back to, clicking it does nothing |
| `<prog ref=next>text</prog>` | A link to the program right after this one in the list (its index + 1), tagged or not; otherwise a normal `<prog>` link (`one-way`, `no-stack` and `bmpage` work as usual). `next` is reserved, never a program's tag. In the last program it's broken (grey, inert) |
| `<stop>` (very last characters) | The startup sequence stops after this program |
| `<goto ref="label">` (very last characters, instead of `<stop>`) | When the program finishes, jumps to the program tagged *label* like a one-way link: nav stack cleared, the target becomes the base page and the sequence carries on from it. Doesn't fire if the program is cut short; a missing tag stops like `<stop>`; ignored inside `<gosub>` templates |
| `<stop make-token>` (very last characters) | Same, and sets the returning-visitor flag when the program finishes (any completed render, however it was reached) |
| `<landing>` (very first characters, before any `<tag>`) | Marks the landing program for returning visitors. Not displayed; even a leading space disables it |
| `<set-bookmark page=N>` | Raises the bookmark to *N* (quotes optional). It only goes up: if *N* is less than or equal to the stored bookmark, nothing happens. See **Bookmark** below |
| `<prog ref="label" bmpage=N>`, `<a href="…" bmpage=N>` | Gates the link on the bookmark (quotes optional; combines with the other attributes in any order). *N* above the bookmark: plain grey text, no link; *N* equal to it: a normal link (the next section); *N* below: still a link, in the same light green (`CFG.highTextColor`) but not bold. *N* can be a list, `bmpage=2,100`: bright when the bookmark is any of them, grey while it is below them all, done otherwise. Without `bmpage`, a link is unaffected |
| `<make-token>` | Sets the returning-visitor flag at that point in the program, without stopping (unlike `<stop make-token>`). `<in-startup>` is unchanged. A `<have-token>` in the same program was already resolved when it started, so only programs that start after it see the change |
| `<delete-token>` | Clears the returning-visitor flag at that point in the program, and turns `<in-startup>` back on: the programs that start after it see the startup sequence as on again, until it ends as usual |
| `<have-token>yes<else>no</have-token>` | Branches on the returning-visitor flag. When the program starts, before anything else, the block is replaced by *yes* (flag set) or *no* (not set), exactly as written (spaces included), and that text then runs like any other program text: links, `<delay>`, `<gosub>`, even the program's closing `<stop>`, `<stop make-token>` or `<goto>`. `<else>` is required (a block without exactly one expands to nothing, with a console warning); either branch may be empty; blocks nest. Evaluated once per run, so a `<delete-token>` earlier in the same program doesn't change it (a BACK re-render evaluates it again). Keep `<landing>` and `<tag>` outside it. Templates' blocks resolve the same way |
| `<in-startup>yes<else>no</in-startup>` | Same rules as `<have-token>`, branching on whether the startup sequence is still on: true from launch until the sequence ends (a program ending in `<stop>`/`<stop make-token>` completes, or the programs run out; a `<goto>` or one-way link carries it on, and pages linked from it still count as in it). False from the start when launch goes straight to the `<landing>` program, and false once the sequence has ended, until a `<delete-token>` turns it back on. The two kinds nest inside each other |
| `<a href="files/report.pdf">text</a>` | A web link, underlined. Relative hrefs (no leading `/`) resolve against the page, so they work on localhost, GitHub Pages and `file://`; absolute `https://…` hrefs work too. Opens in the same tab (Ctrl/Cmd- or middle-click: new tab) |
| `<a href="…" download>` / `download="name.pdf"` | Download instead of navigate, optionally saving as *name* (default: the URL's file name). A link to another origin (e.g. `https://hypergames.ai/…` viewed from localhost) is fetched and saved, which needs the server to allow CORS (GitHub Pages does); if the fetch fails (no CORS, offline, `file://`) it just opens |
| `<a transcript="name.txt">text</a>` | Downloads the site's text as *name* (`download` optional), as Markdown-flavoured plain text: the site's name and tagline, an opening, the Executive Summary, key terms, then each section the welcome screen links to, screen by screen, as a returning visitor sees them. Highlights are bold, pictures and the video are a line with their `alt` text, a side page (one a screen opens with a plain link, and the reader comes BACK from) follows the paragraph that links to it, and the footer and CONTINUE/BACK/MENU/MAIN MENU links are left out (a `next`, `back` or `welcome` link worded as part of a sentence keeps its text). See [Text copy](#text-copy) |
| `<a href="…" target="_blank">` | Always open in a new tab |
| `<gosub ref="label">` | Pastes the program tagged *label* in place, as if written there: its text types and its commands (`<delay>`, `<cls>`, links, `<delete-token>`, …) run inline. Its own `<tag>`/`<landing>`/`<stop …>` are ignored. Templates can include templates; cycles and missing refs paste nothing |
| `<bottom-row>`, `<bottom-row delta=-1>`, `<bottom-row fit>` | Moves the write head and cursor to the left edge of the panel's last visible row, or `delta` rows above it (`delta` ≤ 0). Nothing is erased; text written there draws over whatever is on that row. Re-anchors when the window resizes. `fit` moves it up as many rows as the text after it wraps to (up to the next `<bottom-row>`, `<top-row>` or `<cls>`), so that block ends on the bottom row however narrow the window: a footer that wraps never runs off the panel. `<bottom-row delta=1>` parks the cursor one row below the bottom row, out of the way (e.g. as the last thing on a video page); it's a parking spot only, so don't type anything after it (the screen doesn't scroll for it) |
| `<top-row>`, `<top-row delta=2>` | Moves the write head and cursor to the left edge of the panel's top row, or `delta` rows below it (`delta` ≥ 0). Like `<bottom-row>`, nothing is erased. The program is responsible for a row that fits the panel |
| `<center>text</center>` | Centres *text* horizontally on its line: typing starts where the finished line will be centred. Tags inside work as usual (links, `<delay>`, …). Longer than a line, it wraps by word and each row is centred on its own (a `\n` inside is a hard break); nothing moves as it types. It never moves back over text already on that line (if it won't fit after it, it starts on the next row). Straight after an `<image-embed>` or `<video-embed>`, it's a caption: if the embed doesn't need the area's full height, the two go together as one block centred in the area, the caption just under the media (`CFG.captionGap`, default half a row, apart); otherwise the caption ends on the bottom row, however many rows it takes, and the embed fills the area above it |
| `<video-embed ref=YOUTUBE_ID>`, `<video-embed ref=YOUTUBE_ID t=90>`, `<video-embed ref=YOUTUBE_ID t=83 dur=22>` | A 16:9 YouTube player (standard embed: click to play; loops; suggestions limited to the same channel; fullscreen allowed; optional `t` = start offset in whole seconds, `90` or `90s`, quotes optional; optional `dur` = pause that many seconds after `t`, decimals allowed: the player holds that frame and play carries on from there. It pauses each time playback runs through that point, not when you seek past it. `dur` loads YouTube's IFrame Player API, from youtube.com, on first use), as large as fits between the write head's row (the next row if the line has text) and the bottom row, which stays free for a label and links: text after the tag goes there (a `<center>` caption: see `<center>`); centred both ways. Put it first to fill the panel; on a page with `< BACK` it starts below that line. The next clear removes it (any navigation, `<cls>`); a second one on the same screen replaces it. YouTube refuses to play it from a `file://` page ("Error 153 … Missing or Blocked Referrer Header"): test with a local server, e.g. `python3 -m http.server 8000`, then open http://localhost:8000 |
| `<image-embed ref="files/image.png">`, `<image-embed ref="files/a.png,files/b.jpg">` | An image (site-relative path with extension, quotes optional) in the same area as `<video-embed>`: from the write head's row (the next row if the line has text) down to just above the bottom row, which stays free for a caption and links (text after the tag goes there; a `<center>` caption: see `<center>`; the text after the tag waits for the images to load, at most `CFG.imageWaitMs`, default 4 s). It's as large as fits that area, keeping its aspect ratio, and centred in it both ways. Several paths separated by commas show as a group, a small gap between neighbours (`CFG.imageGap`, default 2 character widths): either a row (all the same height, first on the left) or a column (all the same width, first on top), whichever makes the images larger in total, which usually means a row in a wide window and a column in a tall one. The group is as large as fits and centred both ways. Captions that say "left" and "right" read wrong in a column. They appear once all have loaded (a missing file shows nothing, logs a warning and drops out of the group). The next clear removes it (any navigation, `<cls>`); a later image or video on the same screen replaces it. Works from `file://` too |
| `alt="…"` on `<image-embed>` / `<video-embed>` | What the embed shows: `<image-embed ref="files/cat.png" alt="A cat asleep on a sofa">`. It becomes the page's `<img alt>` (or the player's title) for screen readers, and the embed's line in the transcript. Double quotes are required, and the text can't contain `"`, `<` or `>`. For several images, give one description for the group or one per image separated by a vertical bar (`alt="first \| second"`, written without the backslash) |
| `<freakout hold="1500ms" fade="3000ms">text</freakout>` | Types *text* normally; once it's all typed it holds still for `hold`, then shakes (a noisy x/y jiggle of the whole string) and blurs, both ramping up exponentially over `fade`; during the last 20% of `fade` it also fades linearly to invisible, and stays gone (the space it took stays empty). Quotes optional, either order, missing = 0 ms. Plain text only inside. An instant render shows the end state (nothing); under `prefers-reduced-motion` it blurs and fades without shaking |
| `<start-rain>` | Starts the rain: drops begin falling in a staggered wave. No-op if it's already raining. The rain never starts by itself |
| `<stop-rain>` | Stops the rain: drops already falling finish (and splash), no new ones form |
| `<gold-rain>` / `<green-rain>` | Drops that start from here on fall in "mainframe" gold (`goldColors`) / the normal green; drops already falling (and their splashes) keep their colour, so the change spreads as they finish. Green at launch; the colour carries over between programs. With the rain stopped, it sets the colour of the next `<start-rain>` |
| `<slow-spew>` / `<normal-spew>` | From here on, type at `CFG.slowCharMs` (default 60 ms) / back at `CFG.charMs`, both ±50% jitter. Every program starts at normal speed; backspacing and instant renders are unaffected |
| `<grey>text</grey>` | Draws *text* grey (`CFG.grayTextColor`, default 128,128,128) instead of green, to de-emphasise it. Tags inside work as usual: links stay clickable and underlined, just grey (the same grey as a broken link) and not bold. It can span a `<cls>`; the `< BACK` line stays green. Every program starts green, and an unclosed `<grey>` lasts to the end of the program |
| `<high>text</high>` | The opposite of `<grey>`: *text* in a lighter green (`CFG.highTextColor`, default 150,255,180) and bold (Courier Prime Bold, embedded like the regular face; same character widths, so nothing shifts). Links (`<prog>`, `<a>`) are always drawn this way, without the tag (not `< BACK`). Same rules otherwise: tags inside work (links stay clickable, underlined in the high colour), it can span a `<cls>` while `< BACK` stays normal, and every program starts normal. Don't combine it with `<grey>` (grey wins, still bold) |
| any other `<tag …>` | Not displayed (silently ignored); `<` followed by a space stays literal |

The console is a canvas: text is laid out on a monospace grid in Courier Prime at `1.25vmax`
(18 pt on a 1920×1080 window; height-limited beyond 16:9, `CFG.maxAspect`; Japanese falls back to the system CJK font), and WebGL composites it
with the cursor. A two-level bloom (tight halo plus wide haze) is built in but off for now
(`CFG.glow: false`). Cursor proportions were measured from a frame of the film; the colours sit
halfway between the film's pale mint and the rain's green. The cursor is a block about 1.75
characters wide: steady while typing; when idle it beats every 900 ms — on for 300 ms, fading out
over 200 ms, then dark for 400 ms. It stays steady under `prefers-reduced-motion`. Without WebGL it falls back to a 2D
canvas. Tuning (`charMs`, `slowCharMs`, `fontVmax`, colours, `bookmarkDefault`, `imageGap`, `captionGap`, `imageWaitMs`, `glow`, `glowTight`/`glowWide`, `holdMs`, `fadeMs`,
`beatMs`, and for `<freakout>`: `freakShake` (max jiggle, em), `freakBlur` (max blur σ, em),
`freakCurve` (ramp steepness), `freakHz` (jiggle rate), `freakFadeOut` (fraction of `fade` spent fading out)) is in `CFG` at the top of `console.js`; call `MatrixConsole.refresh()` after changing it
at runtime.

**Pages:** clicking a prog-link opens the tagged program on its own, under a typed, clickable
`< BACK` (underlined while hovered); links stack. `< BACK` pops the stack and re-renders the previous
page instantly (with the one-shot flag below). Back on the startup sequence's page, the sequence
carries on after it unless that program ends with `<stop>` — so programs placed after a `<stop>`
are reachable only through links.

**One-shot `noDisplayDelay`:** while set, the next program runs with no waits at all — no `<delay>`
pauses, no `<wait-click>`, no typing gaps, and no replace effect (only the `<with>` text; `<freakout>` text already faded away) — so its final text appears
at once; `<cls>` still clears. It turns itself off once that program finishes. It starts OFF; `< BACK` sets it.

**Video pages:** a video with a hand-made label and prev/next links on the bottom row:
`'<tag>vid1</tag><video-embed ref=dQw4w9WgXcQ><prog ref="vid0" no-stack>< PREV</prog> Part 1 <prog ref="vid2" no-stack>NEXT ></prog><stop>'`.

**Image pages:** an image with a centred caption, and the cursor parked out of the way:
`'<tag>img1</tag><image-embed ref="files/image.png"><center>The caption</center><bottom-row delta=1><stop>'`. Two at once (a row or a column, whichever fits them larger): `ref="files/before.png,files/after.jpg"`.

**Footers:** `Content…<bottom-row>FOOTER TEXT<bottom-row delta=-1>` puts the footer on the last
row and leaves the cursor blinking at the left edge of the row above it. For a footer that may wrap
(or spans several lines), `Content…<bottom-row fit>FOOTER\nLINKS<bottom-row delta=1>` ends it on the
last row at any width and parks the cursor out of the way.

**Templates:** a template is just a tagged program used via `<gosub>`. Since tagged programs also
run in the startup sequence, put templates after a `<stop>` program so they only appear where
they're included.

**Returning visitors:** the "token" is a presence-only flag in `localStorage`
(key `skip_long_intro`), so it also works from `file://`. At launch, if the number of programs starting
with `<landing>` isn't exactly one, the flag is cleared. With no flag, the console starts at the program tagged `start` (program 0 if none is);
with the flag, the `<landing>` program runs first (as the base page). Either way the rain appears
only when a program runs `<start-rain>` — put one at the top of the landing program to have rain
straight away for returning visitors. Clearing the site's data resets it.

**Bookmark:** a number in `localStorage` (key `bookmark`; `CFG.bookmarkDefault`, 1, until one is
stored) that walks visitors through the sections in order while letting them review finished ones
in any order. Give each menu link `bmpage=N` for its section, and end each section's last page
with `<set-bookmark page=N+1>` before its MAIN MENU link: the menu then shows the sections done in
light green but not bold, the next one bold, and the rest as grey text that isn't a link yet. The bookmark only
goes up, so revisiting an earlier section doesn't lower it; `<delete-token>` leaves it alone.
A link that should light up again later lists both pages: the menu's "One more thing" is `bmpage=2,100`, bright alongside section 2 and again once the deep dive's last page sets 100 (every other section done by then). Each link checks the bookmark as
it's typed, so a `<set-bookmark>` affects links after it, from the same program on.

`<in-startup>` tells a first run through the startup sequence apart from everything after it: a
program that's both part of the sequence and the landing's `<goto>` target can tell which way the
visitor came in.

A program can also branch on the flag with `<have-token>`:

```js
'<tag>hello</tag><have-token>Welcome back.<else>First time here?</have-token><stop>',
'<tag>menu</tag><have-token><prog ref="news">What\'s new</prog><stop><else><prog ref="intro">Start here</prog><stop make-token></have-token>',
```

## Text copy

The console is a canvas, so its words aren't in the page for a screen reader, a search engine or an
AI service asked to summarize the site. The site therefore carries its text three more ways, all
produced by the same function in `console.js` (`transcriptText()`):

- the footer's Transcript link downloads it;
- `transcript.txt` holds it at a plain address (linked from the page's head);
- `index.html` holds it as ordinary HTML in `<main id="transcript">`, which `style.css` clips out of
  sight, and its description tag is the opening's first paragraph.

The last two are files, so they need refreshing when the screens change:

```sh
node tools/build-text.js           # after editing console.js, before committing
node tools/build-text.js --check   # change nothing; exit 1 if a copy is out of date
```

What goes in, in order: the welcome screen's first line; the program tagged `transcript_head` (never
shown on screen); the Executive Summary (the program tagged `execsum`); the program tagged
`transcript_terms` (key terms, also never shown); then each section in menu order, except that any
whose menu text says "optional" goes last. A screen that opens with a wholly highlighted line gets
that line as its heading. Give every picture and video an `alt`; the tool lists any without one.

## JavaScript API

```js
MatrixRain.stop();                       // pause (stays paused across tab switches)
MatrixRain.start();                      // resume
MatrixRain.startRain(); MatrixRain.stopRain();  // rain on/off, as <start-rain>/<stop-rain>; MatrixRain.raining
MatrixRain.setRainColor('gold');         // or 'green', as <gold-rain>/<green-rain>; MatrixRain.rainColor
MatrixRain.setConfig({ density: 0.4 });  // change CFG keys and rebuild
MatrixRain.refresh();                    // re-read panel geometry and rebuild drops

MatrixConsole.run(2);                    // run program 2 now, then the programs after it
MatrixConsole.programs.push('Wake up<delay>2000ms</delay><cls>');  // add a program to the end
MatrixConsole.stop();  MatrixConsole.start();
MatrixConsole.navigate('about');         // open the program tagged "about" (as if its link was clicked)
MatrixConsole.navigate('about', { oneWay: true });  // as a one-way link: no < BACK, stack cleared
MatrixConsole.navigate('about', { noStack: true }); // as a no-stack link: replaces the current page
MatrixConsole.back();                    // same as clicking < BACK; MatrixConsole.navDepth = stack depth
MatrixConsole.makeToken(); MatrixConsole.hasToken(); MatrixConsole.deleteToken();  // the returning-visitor flag
MatrixConsole.getBookmark(); MatrixConsole.setBookmark(3);  // the bookmark (setBookmark only raises it); localStorage.removeItem('bookmark') resets it
MatrixConsole.transcriptText();          // the site's text, as the Transcript link downloads it
MatrixConsole.noDisplayDelay = true;     // next program appears at once: no delays or replace effect (one-shot)
```

## Sharing on X

A post that links to `https://hypergames.ai/` shows a large image card: the feed displays
`card.png` and links to the site. To change it, edit the meta tags in `index.html` and replace
`card.png` (ideally 1200×628; X shows no title or description on this card, so any words go in the
image).

X caches cards, so a change shows up only on a fresh share or after the cache expires.

## Notes

- Simulation runs at a fixed 60 Hz and the rain is redrawn from simulation state, so it looks
  the same on 60 Hz and 120 Hz displays. Each drop's trail fades at its own rate. The loop
  stops while the tab is hidden and doesn't catch up on return.
- Device pixel ratio is capped at 2.
- Glyphs are pre-rendered (mirrored) to a sprite sheet on each resize. The half-width katakana
  come from the system's CJK fallback font, which macOS, Windows, iOS and Android have; on a
  Linux machine without CJK fonts they may render as boxes.
- Courier Prime (latin subset from Google Fonts) is embedded in `style.css` as a data URI because
  Chrome refuses to load font files from `file://`. The console pauses while the tab is hidden.
