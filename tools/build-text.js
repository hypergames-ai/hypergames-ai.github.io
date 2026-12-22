#!/usr/bin/env node
// Refreshes the site's text copies from console.js. Run it after changing the screens, before
// committing:
//
//   node tools/build-text.js           write the copies
//   node tools/build-text.js --check   write nothing; exit 1 if a copy is out of date
//
// The copies, for readers that can't run the page (screen readers, search engines, AI summarizers):
//   transcript.txt   the text the footer's Transcript link downloads
//   index.html       the same text as HTML in <main id="transcript"> (style.css hides it from view),
//                    and the description tag: the first paragraph of the transcript_head program
//
// It runs console.js's own transcriptText(), so the copies always say what the link says.
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const check = process.argv.includes('--check');
const src = fs.readFileSync(path.join(root, 'console.js'), 'utf8');

// console.js needs a page to run, but its text functions don't. Lift them out by name: each is a
// `function name(` or a one-statement `const NAME =` at the two-space level of console.js's main
// block. Start from transcriptText and add whatever turns out to be missing.
function liftFunction(name) {
  const i = src.indexOf(`\n  function ${name}(`);
  return i < 0 ? null : src.slice(i + 1, src.indexOf('\n  }\n', i) + 4);
}
function liftConst(name) {
  const i = src.indexOf(`\n  const ${name} =`);
  if (i < 0) return null;
  return src.slice(i + 1, name === 'PROGRAMS' ? src.indexOf('\n  ];', i) + 5 : src.indexOf(';\n', i) + 1);
}
function runSite() {
  const pieces = new Map([['PROGRAMS', liftConst('PROGRAMS')], ['transcriptText', liftFunction('transcriptText')]]);
  if (!pieces.get('PROGRAMS') || !pieces.get('transcriptText')) throw new Error('console.js has no PROGRAMS or no transcriptText()');
  for (let tries = 0; tries < 60; tries++) {
    const code = [...pieces.values()].join('\n') + `
      const hasToken = () => true, inStartup = false;             // the transcript sets its own state
      const text = transcriptText();
      const head = taggedIndex('transcript_head');
      const description = head < 0 ? '' : (screenTranscript(head).screens[0] || '').split('\\n\\n')[0].replace(/\\*\\*/g, '');
      const noAlt = [];
      PROGRAMS.forEach(p => { const r = readProgram(p); for (const op of parse(r.body)) if ((op.images && !(op.alts && op.alts.length)) || (op.video !== undefined && !op.alt)) noAlt.push(r.label || '(untagged)'); });
      return { text, description, noAlt };`;
    try { return new Function(code)(); }
    catch (e) {
      const missing = /^(\w+) is not defined$/.exec(e.message);
      const piece = missing && !pieces.has(missing[1]) && (liftFunction(missing[1]) || liftConst(missing[1]));
      if (!piece) throw e;
      pieces.set(missing[1], piece);
    }
  }
  throw new Error("couldn't lift the text functions out of console.js");
}

// Markdown-flavoured text (#, ##, ### headings; "- " lists; **bold**) → plain HTML.
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = s => esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
function toHtml(text) {
  return text.trim().split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    const h = lines.length === 1 && /^(#{1,3}) (.+)$/.exec(block);
    if (h) return `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
    if (lines.every(l => l.startsWith('- '))) return '<ul>\n' + lines.map(l => `<li>${inline(l.slice(2))}</li>`).join('\n') + '\n</ul>';
    return `<p>${lines.map(inline).join('<br>\n')}</p>`;
  }).join('\n');
}

const { text, description, noAlt } = runSite();
const files = [];   // [name, wanted content, what it is]

files.push(['transcript.txt', text, 'the transcript']);

const indexPath = path.join(root, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
const START = /<!-- text-copy:start[^>]*-->\n/, END = '  <!-- text-copy:end -->';
const start = START.exec(html), end = html.indexOf(END);
if (!start || end < start.index) throw new Error('index.html has lost its <!-- text-copy:start … --> / <!-- text-copy:end --> comments');
html = html.slice(0, start.index + start[0].length) + `  <main id="transcript">\n${toHtml(text)}\n  </main>\n` + html.slice(end);
const DESCRIPTION = /<meta name="description" content="[^"]*">/;
if (!DESCRIPTION.test(html)) throw new Error('index.html has lost its <meta name="description" content="…"> tag');
html = html.replace(DESCRIPTION, () => `<meta name="description" content="${esc(description).replace(/"/g, '&quot;')}">`);
files.push(['index.html', html, 'the hidden text copy and the description tag']);

let stale = 0;
for (const [name, wanted, what] of files) {
  const file = path.join(root, name);
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (current === wanted) { console.log(`${name}: up to date`); continue; }
  stale++;
  if (check) console.log(`${name}: OUT OF DATE (${what})`);
  else { fs.writeFileSync(file, wanted); console.log(`${name}: ${current === null ? 'created' : 'updated'} (${what})`); }
}
console.log(`${(text.match(/\S+/g) || []).length} words; description: "${description}"`);
if (noAlt.length) console.log(`no alt text on the embed in: ${noAlt.join(', ')} (add alt="…" so the transcript can describe it)`);
if (check && stale) { console.log('run: node tools/build-text.js'); process.exit(1); }
