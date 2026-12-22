// Panel console: runs short "programs" that clear the screen and type text behind a heartbeat
// cursor. Text is laid out on a monospace grid and drawn to an offscreen canvas; WebGL composites
// it with the cursor and a two-level bloom so both glow like a CRT. The programs run once, in order.
(() => {
  'use strict';

  const CFG = {
    charMs: 4,                  // mean gap between typed characters
    slowCharMs: 60,             // the gap after <slow-spew> (<normal-spew> returns to charMs)
    jitter: 0.5,                // ± fraction of charMs, so typing doesn't tick like a metronome
    eraseMinMs: 30,             // <replace>: gap between backspace pecks, random in [min, max]
    eraseMaxMs: 100,
    fontVmax: 1.25,             // 1.25vmax = 24px = 18pt on a 1920-wide window
    maxAspect: 16 / 9,          // in wider windows the font follows the height (as #panel's padding
                                // does in style.css), so the panel always fits the 16:9 row count
    lineHeight: 1.25,           // em
    // Portrait windows (style.css gives the panel more of the screen there): instead of following
    // the height, the font is as large as lets the text area hold this many columns and rows.
    portraitCols: 40,
    portraitRows: 34,
    // Halfway between the film frame's pale mint (text 135,209,189; cursor 197,218,212) and the
    // rain's green (0,255,65), so the console doesn't jump out from the rain around it.
    textColor: [68, 232, 127],
    cursorColor: [99, 237, 139],
    brokenLinkColor: [128, 128, 128],   // <prog> links whose tag doesn't exist
    bookmarkDefault: 1,         // the bookmark when none is stored
    grayTextColor: [128, 128, 128],     // <grey>: de-emphasised text
    highTextColor: [150, 255, 180],     // <high>: emphasised text (drawn bold, too)
    imageGap: 2,                // <image-embed> with several images: the gap between them, in character widths
    captionGap: 0.5,            // embed + <center> caption with room to spare: rows between them (shrinks to 0 when tight)
    imageWaitMs: 4000,          // <image-embed>: the text after it waits for the images to load, at most this long
    glow: false,                // bloom off for now (it showed a grid pattern on real GPUs)
    glowColor: [55, 127, 107],  // phosphor bloom is greener than the near-white cores it surrounds
    glowTight: [0.05, 0.35],    // [σ in cap heights, strength]: the halo hugging each glyph
    glowWide: [1.0, 2.2],       // [σ in cap heights, strength]: the broad haze around text and cursor
    beatMs: 900,                // heartbeat period: 300 on + 200 fade + 400 dark
    holdMs: 300,                // cursor fully on at the start of each beat
    fadeMs: 200,                // then decays to dark, phosphor-style; dark for the rest of the beat
    // <freakout>: at full effect the text jiggles by up to freakShake em and blurs to σ = freakBlur em.
    freakShake: 0.3,
    freakBlur: 0.15,
    freakCurve: 5,              // ramp steepness: intensity = (2^(k·p) − 1) / (2^k − 1) over the fade
    freakHz: 25,                // new jiggle targets per second
    freakFadeOut: 0.2,          // last fraction of the fade, over which the text fades linearly to invisible
  };

  // Cursor geometry in cap heights, measured from the film frame (top raised 0.14 by eye): a block
  // about 1.75 characters wide from above the capitals to below the descenders, just after the text.
  const CURSOR = { w: 1.62, h: 1.96, above: 0.44, gap: 0.15 };

  // Program syntax: plain text (\n for a new line), <delay>NNNNms</delay> to pause, <cls> to clear,
  // <replace hold="NNNNms">old<with hold="NNNNms">new</replace> to type old, hold, backspace it,
  // hold again and type new (both holds optional).
  // MM-DD-YY, HH:MM:SS and HH:MM become the local date and time when the program starts.
  // Every program begins with an implicit clear.
  // Pages: <tag>label</tag> as the very first characters names a program (label: a-z, 0-9, _);
  // <prog ref="label">text</prog> links to it (underlined, clickable; grey if no such tag); a
  // followed link shows that program under a clickable "< BACK". <prog ref="label" one-way> has no
  // BACK: the linked program becomes the base page and the nav stack starts over from it.
  // <prog ref="label" no-stack> (on a page that has a BACK) replaces the current page rather than
  // stacking on it, so BACK skips it, and its BACK reads "< MENU"; on the base page it acts as
  // one-way (no BACK). <prog ref=back>text</prog> is a link that works exactly like < BACK, drawn
  // as a normal link (back is reserved, never a tag). <prog ref=next>text</prog> links to the program
  // right after this one in PROGRAMS (next is reserved too). The ref's quotes are optional.
  // <wait-click> pauses until a click anywhere on the page; the click isn't consumed (a link
  // under it still works).
  // Returning visitors: <stop make-token> sets a presence flag (the "token") when its program
  // finishes; <make-token> sets it right where it appears, without stopping (a <have-token> in
  // the same program was already resolved, so it sees the change only in programs that start
  // after it); <delete-token> clears it (and starts the startup sequence over for <in-startup>). At launch, if exactly one program starts with <landing>
  // (the very first characters) and the flag is set, the rain starts at once and that program runs
  // first; otherwise the flag is cleared and the program tagged start (<tag>start</tag>) runs, or
  // program 0 if none is. Unrecognised tags render as nothing. <stop> as the very last
  // characters ends the startup sequence after that program.
  // Bookmark: a number in localStorage (CFG.bookmarkDefault until set) that unlocks sections in
  // order. <set-bookmark page=N> raises it to N; it never goes down (N ≤ the bookmark is a no-op).
  // bmpage=Y on a link (<prog ref="…" bmpage=Y>, <a href="…" bmpage=Y>, quotes optional) gates it:
  // Y above the bookmark: plain grey text, no link; Y equal: a normal link (bright, the next
  // section); Y below: a link in the same light green, not bold (done). bmpage=Y1,Y2,… lists several:
  // bright at any of them, grey below them all, done otherwise.
  // <have-token>yes<else>no</have-token>: when the program starts, the branch for the flag's
  // state replaces the block verbatim and is then run as usual (<else> required; either branch may
  // be empty; blocks nest; a branch may hold the closing <stop> or <goto>). Keep <landing> and
  // <tag> outside it.
  // <in-startup>yes<else>no</in-startup>: the same, on whether the startup sequence is still on
  // (true from launch until a program ends the sequence with <stop> or the programs run out; a
  // <goto> carries it on; false from the start when launch goes straight to the <landing> program;
  // true again after a <delete-token>, for the programs that start after it).
  // Templates: <gosub ref="label"> pastes that tagged program in place; its commands run inline.
  // <bottom-row> moves the write head (and cursor) to the left edge of the last visible row;
  // <bottom-row delta=-1> to the row above it (delta ≤ 0). Nothing is erased. <bottom-row fit>
  // starts the text after it (up to the next <bottom-row>, <top-row> or <cls>) as many rows up as
  // it wraps to, so its last row is the bottom row: a footer of any width. <bottom-row delta=1>
  // parks the cursor one row below the bottom row, out of the way (nothing should be typed after it).
  // <top-row> moves it to the left edge of the top row; <top-row delta=2> to 2 rows below it
  // (delta ≥ 0; the caller keeps it within the panel).
  // Rain: <start-rain> starts it (no-op if raining), <stop-rain> lets falling drops finish and
  // forms no more. The rain doesn't start by itself. <gold-rain>/<green-rain> set the colour of
  // drops that start from then on (green at launch); drops already falling keep theirs.
  // Typing speed: <slow-spew> types at slowCharMs from there on, <normal-spew> back at charMs.
  // Every program starts at normal speed.
  // <grey>text</grey>: text (links and other tags inside included) in grey rather than
  // green, to de-emphasise it. Every program starts green.
  // <high>text</high>: the opposite: lighter green and bold (not to be combined with <grey>).
  // Links (<prog>, <a>) are always drawn <high>, unless inside <grey> or broken; < BACK isn't.
  // <freakout hold="1500ms" fade="3000ms">text</freakout>: text that, once typed, holds still for
  // hold, then shakes and blurs ever harder over fade, vanishing during its last 20%.
  // <goto ref="label"> as the very last characters (instead of <stop>) jumps to that program when
  // this one finishes, like a one-way link.
  // <video-embed ref=YOUTUBE_ID t=SEC dur=SEC> (t optional: start offset in seconds; dur optional:
  // pause, holding the frame, that long after t): a 16:9 YouTube player (click to play, loops) in the text area from
  // the current row down to just above the bottom row; text after it goes on the bottom row (a
  // <center> caption: see below).
  // Removed by the next clear.
  // <image-embed ref="files/image.png">: an image (site-relative path) in the same area, as large as
  // fits, centred; text after it goes on the bottom row, once the images have loaded.
  // ref="files/a.png,files/b.jpg": two (or more) in a row or a column, whichever shows them larger.
  // Removed by the next clear; it and <video-embed> replace each other.
  // alt="…" on either embed says what it shows, for screen readers and the transcript (in double
  // quotes; no ", < or > inside): one description, or for several images one each, separated by |.
  // <center>text</center>: text centred horizontally; if it's longer than a line it wraps by word
  // and each row is centred (tags inside work as usual). Straight after an embed, it's a caption:
  // its last row on the bottom row and the embed above it, or, if the embed leaves room, the two
  // as one block centred in the area, the caption just under the embed.
  // Web links: <a href="…">text</a> (relative or absolute; add download or download="name" to
  // download instead — another origin's file is fetched, so it needs CORS — target="_blank" for
  // a new tab). <a transcript="name.txt">text</a> (download
  // optional) downloads the site's text (transcriptText: the Executive Summary, key terms, then
  // every section, with pictures as their alt text) as name.txt. tools/build-text.js writes the
  // same text to transcript.txt and into index.html, for readers that can't run the page.
  const PROGRAMS = [
    //********************************************************************
    // NOTE: AI generated all the code for this website. 
    // but I generated all these hypertext-tagged strings by hand, 
    // which is probably ten times faster than using AI. YMMV.
    // See README for tag documentation.
    //********************************************************************
     
    // Startup Sequence
    '<tag>hardstart</tag><delete-token><goto ref="seq">',
    '<tag>start</tag><start-rain><make-token>',
    '<tag>seq</tag><have-token><goto ref="execsum"><else><cls><delay>2200ms</delay></have-token>',
    '<tag>breach</tag><cls>Modal<start-rain> 101 Breach/USER Violation\nHost Alarm KIWW/HH:MM<delay>2300ms</delay><cls><in-startup>Trace program: running<delay>1500ms</delay><cls>Call trans opt: received. MM-DD-YY HH:MM:SS REC:Log><delay>3000ms</delay><cls><goto ref="restart"><else></in-startup>',
    'Trace program: running<delay>1500ms</delay><cls>File not found<delay>1500ms</delay><cls>',
    'Call trans opt: received. MM-DD-YY HH:MM:SS REC:Log><delay>3000ms</delay><cls>Trace program: running<delay>2000ms</delay><cls>',
    "ALERT - PERIMETER BREACH\n========================\nMODAL ERROR: IR.AA.W1M: ON DEVICE D: AN ILLEGAL MEMORY ACCESS\nERROR: MISSING FILE 'MORPH.BLD.EXE'/'HEART O' THE CITY'\nCODE: 009952310\nCONTENT: モーフィアスはここを去った\n<delay>5000ms</delay><cls>",
    '<tag>restart</tag>Program restart initiated: closing modal...<stop-rain><delay>600ms</delay>.<delay>700ms</delay>.<delay>600ms</delay>.<delay>600ms</delay>....<delay>800ms</delay>RESTARTING PROGRAM<delay>3500ms</delay><cls><delay>1000ms</delay><in-startup><start-rain><delay>1000ms</delay><goto ref="p1s1"><else>Welcome to <replace hold="2000ms">The Desert of the Real!<with hold="1000ms">The Oasis of the Hyperreal!</replace><start-rain><delay>3000ms</delay></in-startup>',
    
    // Main Menu
    '<tag>welcome</tag>hypergames.ai | The characters are AI. The heroics are real.\n\n<high>Hypergames from First Principles</high>\n\n1. <prog ref="p1s1" bmpage=1>We\'re becoming Augmented Humans</prog>\n2. <prog ref="p2s1" bmpage=2>We\'re not becoming "Augmented Humans"</prog>\n3. <prog ref="p3s1" bmpage=3>Digital Consensus Reality (DCR)</prog>\n4. <prog ref="p4s1" bmpage=4,5>Hyperreality Simulation</prog>\n5. <prog ref="p5s1" bmpage=10>Hypergame Principles (deep dive, optional — unlocked last)</prog>\n6. <prog ref="p6s1" bmpage=7>Hypergames</prog>\n7. <prog ref="p7s1" bmpage=8>Tulpas</prog>\n8. <prog ref="p8s1" bmpage=2,100>One more thing</prog>\n<gosub ref="footer"><stop make-token>',

    // ExecSum
    '<tag>execsum</tag><high>Executive Summary: The Next Wave Of AI\u00A0Games</high> (1 min)\n\n<high>We are living in a simulation</high>: consensus reality. This <high>isn\'t Simulation Theory</high>. Wearing clothes and using money are ways <high>we simulate our beliefs into reality</high>.\n\n<high>The simulation is inside "magic circles"</high>: shared spaces, beliefs, rules and roles, bound by trust, destroyed by spoilsports. A supermarket is one. So is a match in Fortnite. <high>Our stories have no meaning outside our magic circles</high>.\n\n<high>Magic circles define our reality</high>. Circles evolve through hyperreality games, or <high>"hypergames"</high>: belief-vs-belief contests whose verdicts become the new reality. <high>Hypergames have always existed</high>: wars, duels, elections, divorce courts.\n\nAs we get augmented by personal AI and spatial devices, <high>the simulation can be digitized</high> in real time. Any circle can go digital, even a supermarket\'s. When <high>AI systems run hypergames</high> on a public ledger, anyone can build <high>a reputation that can\'t be faked</high>. Once <high>AI hypergames</high> can help us level up our reputation in real life, they\'ll be <high>as socially required as the smartphone</high>.<bottom-row fit>Next: <prog ref="welcome" one-way>Hypergames from First Principles</prog> (15 min; +10 min optional deep dive)<stop make-token>',

    // P1: We're becoming Augmented Humans
    '<tag>p1s1</tag><in-startup><have-token>Humans<else><slow-spew>Billions of people<delay>250ms</delay> just<delay>200ms</delay> living out their lives... <delay>400ms</delay><normal-spew>oblivious<slow-spew><delay>800ms</delay><normal-spew>\n\nOblivious to the fact humans</have-token><else>Humans</in-startup> are becoming <high>augmented with social superpowers</high> thanks to two converging waves: <high>AI and spatial computing</high>. Ambient spatial computing is commonplace: Ring cameras, presence sensors, smart speakers. Once spatial sensors become pervasive and connect with our wearables, a layer forms where <high>AI can move in</high> and augment us.\n\nThe through-line is clear...\n\nWith 1980s video game consoles, cyberspace was a world trapped behind the fourth wall.\n<high>Cyberspace was THERE</high>\n\nAfter the arrival of online games and social media, we tunneled through the fourth wall.\n<high>WE can now go THERE</high>\n\nWith spatial AR headgear, the fourth wall is coming down.\n<high>THERE is coming HERE</high>\n\n<prog ref=next no-stack>CONTINUE</prog><stop>',
    '<tag>p1s2</tag><image-embed ref="images/1980s-subway-1.jpeg,images/2020s-subway-1.jpg" alt="Black-and-white photo of riders in a graffiti-covered 1980s subway car, looking around or reading a newspaper. | Photo of a present-day subway car where nearly every rider is looking down at a phone."><center>1980s: free-range humans; Today: emerging augmented humans; TOMORROW...\n<prog ref=next no-stack>CONTINUE</prog></center><stop>',
    '<tag>p1s3</tag><video-embed ref=YJg02ivYzSs t=227 dur=29 alt="A 29-second clip from Keiichi Matsuda\'s short film HYPER-REALITY: a shopper\'s view of a supermarket buried in augmented-reality overlays. The overlay glitches, cuts out and reboots, briefly showing the plain store."><center>Tomorrow: THERE comes HERE. Augmented superpowers everywhere, even in the supermarket.\nWatch the reboot: augmentation cuts out. <high>Click Video to Play</high> (30s). <prog ref=next one-way>CONTINUE</prog></center><stop>',
    '<tag>p1s4</tag><set-bookmark page=2>Today, we live HERE (physical) and THERE (digital). They\'re bridged, not merged.\n\n<high>The AI Merge:</high> AI lives THERE, but it\'s also lucrative HERE, so market pressure will drag AI\'s THERE into HERE wherever it fits. <high>HERE and THERE merge:</high> spatial AI devices surround us at all times, <high>giving us social superpowers</high>. The distinction between online and offline goes away. And when we allow <high>personal AI to co-author our lives</high>, we become augmented humans and <high>our digital self merges with the physical self</high>.\n\n<high>Playing games with others is how we level up our digital selves.</high> But Roblox, Fortnite, Minecraft, Horizon Worlds and Pokémon GO stop short: you level up a game character, not your real-life digital self. <high>We\'re becoming augmented</high>, and if we keep making games for the humans we used to be, the AI Merge gets squandered. We can do better: hypergames, for the augmented humans we\'re becoming, are where <high>you level up in real life.</high>\n\n<prog ref="welcome" one-way>MAIN MENU</prog><stop>',
  
    // P2: We're not becoming "Augmented Humans"
   '<tag>p2s1</tag><set-bookmark page=3><high>We\'re Not Becoming "Augmented Humans"</high>\n\nActually, we are becoming augmented humans. But after the AI Merge, today\'s "augmented human" will simply become "human", the way "talkies" became "movies" and "movies" became "silent films".\n\nSocial identity is anchored on the physical self. <high>After the AI Merge, the digital self "clothes" the physical one.</high> And like clothes, it becomes <high>required</high> in public. Guns and drugs are <high>physical superpowers</high> people can choose for themselves; digital selves are <high>social network superpowers</high>: becoming augmented is a choice those around you <high>make for you</high>.\n\n<high>Augmented Human Privacy: A New Normal</high>\n\nPersonal AI will know everything about us, so it must be <high>100% private</high>. Our new privacy requirements have a familiar shape: your doctor already knows everything about your body, and laws help keep you safe. As augmented citizens, we\'ll need <high>a Bill of Digital Rights</high> to <high>actually</high> keep big tech\'s greedier tendrils at bay. <prog ref="welcome" one-way>MAIN MENU</prog>',

    // P3: Digital Consensus Reality
    '<tag>p3s1</tag><high>The DCR: Where Personal AIs Congregate</high>\n\nAfter the AI Merge, HERE becomes a two-sided coin: physical and digital; THERE is gone.\n\nAs an augmented human, your physical side is in ordinary consensus reality; your digital side is in <high>Digital Consensus Reality (DCR)</high>. You reach it through AR platforms (Apple, Google, Meta...) that provide an overlay on consensus reality. <high>The overlay doesn\'t map THERE to HERE: it clothes physical HERE with digital HERE.</high>\n\nThe metaverse promised you could buy a magic ring in Fortnite and wear it in Roblox. In the DCR, you can wear that magic ring standing in line at McDonald\'s downtown, seen by everyone in AR glasses... and the person behind you can buy it off you before you reach the counter.\n\n<prog ref=next no-stack>CONTINUE</prog>',
    '<tag>p3s2</tag><high>Digital Self</high>\n\nToday, our digital side is deposited into different social media accounts. Each account has a growing pile of data about us. These accounts are our digital twins.\n\nAfter the AI Merge, digital twins unify into a digital self: the digital identity that clothes the physical, plus its mountain of data. <high>Your personal AI is its brains.</high> <high>Your digital self is (socially, legally) PART OF YOU.</high>\n\nIt all lives in one logical place: <high>a portable pod you own</high>, hosted by personal\u00A0AI vendors. The Matrix is the opposite: the digital self roams free and the physical self is stuck in a pod.\n\nPod feeds (what people choose to publish) can be syndicated to AI services managing social interactions, like hypergames. These services tally who did what and who paid attention to what. One implication is that the <high>attention-chasing on social media spills out into the real world</high>: a dinner party can have an attention leaderboard; clout chasers may not be invited to the next party. <prog ref=next no-stack>CONTINUE</prog>',
    '<tag>p3s3</tag><high>Self-Opticons</high>\n\nSelf-opticon: Data from AI wearables and nearby spatial sensors is collected and continuously analyzed on-pod by your personal AI. This analysis creates event records. Most sensor data is irrelevant and scrupulously discarded.\n\nGenerative AI makes everything fakeable, so people voluntarily publish self-opticon events (I did this, I went here, I said this, I heard that) to public witness-blockchains: signed, as they happen, by the people and sensors that were there. Later, the chain proves someone did what they say they did.\n\nWith hypergames, <high>game controllers are replaced by self-opticons</high>. Standing in line at McDonald\'s, your wearables coordinate with servers, CCTV and trusted execution environments (TEEs) to quickly communicate with everyone else. You can advertise your magic ring for sale; the person behind you, who is actively seeking one, gets a for-sale notification from the store server and makes an offer. The TEEs learn next to nothing about either of you. <high>Digital selves make outings serendipitous</high>. <prog ref=next no-stack>CONTINUE</prog>',
    '<tag>p3s4</tag><set-bookmark page=4><high>Frames</high>\n\nThe DCR is digital selves, deeds witnessed and authenticated, and a third thing: <high>frames</high>. A deed means nothing by itself: a frame gives it meaning. The problem is that frames need to be believed to be seen. Getting people to believe a frame requires "hyperreality simulation" (discussed next) and is a key DCR experience: hypergames are frame-vs-frame contests.\n\n<prog ref="welcome" one-way>MAIN MENU</prog>',
    
    // P4: Hyperreality Simulation
    '<tag>p4s1</tag><high>Hyperreality</high>\n\nHyperreality is something that\'s imaginary but <high>feels real</high>, something we can talk about and act as if it were real. (Kids <high>feel</high> Santa Claus is real.) The feeling is real (real biochemistry) about something that doesn\'t exist. When the mind uses these feelings as evidence of existence, hyperreality can <high>reify</high> (become "real") in the mind.\n\nHyperreality can be a magical feeling, the way Santa feels magical to kids. It can also be mundane. Your "real" name isn\'t real: it\'s hyperreal (feels real). And it\'s <high>everywhere</high> in consensus reality: <high>hyperreality is to human beings what water is to fish</high>.\n\nHyperreality is Baudrillard\'s term from Simulacra and Simulation, the hollowed-out book where Neo hides his disks. The whole book is about hyperreality, a core theme of The Matrix movie. For us, "hypergames" is short for "hyperreality games", so it\'s core here, too.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p4s2</tag><high>Hyperreality Simulation</high>\n\nWith hyperreality: Simulo ergo sum. (I simulate, therefore I am.)\n\nHyperreality simulation can happen in many, many ways. Wearing a color (Catholic cardinal wearing red) or a symbol (a cross on a necklace) or a uniform (police officer) or a costume (Santa Claus). Your simulation, if performed convincingly, can induce a suspension of disbelief in yourself and others, and then the identity you\'re simulating <high>becomes you</high>. To those who bought your simulation, you ARE a cardinal, Christian, police officer, Santa.\n\nA police officer is real only as long as everyone keeps simulating "police officer": how they look, how they act, how you treat them. Stop simulating, and they\'re just a stranger in a costume with an attitude. Same for cardinals, Santas, lawyers and the laws they enforce: <high>all made up</high>, but "real" while we keep simulating.\n\n<prog ref=next one-way>CONTINUE</prog>',
    '<tag>p4s3</tag><set-bookmark page=7><high>ConsensUAL Reality</high>: Since everything is made up, tribes can author belief systems as identities: they agree which hyperreality assertions are real, then cooperatively simulate the tribe\'s identity into the greater society\'s "reality".\n\n<high>ConsensUS Reality</high>: Believers (US) define themselves against non-believers (THEM); without THEM, there is no US. <high>Hyperreality amplifies the perceived distance between US and THEM</high>. Is the sacred day on Friday, Saturday or Sunday? No right answer, but we can go to war to get a verdict. Honoring the wrong day makes THEM unclean, like a rat. And <prog ref="p4s4">rats are easy to kill.</prog>🔗\n\n<high>Digital Consensus Reality</high>: In consensus reality, we don\'t often spell out our beliefs, but in the DCR we do, to be legible to augmented humans and AI. When groups conflict over beliefs and there is <high>no correct answer</high>, they can organize a hypergame contest for <high>closure</high>. (But no rats: a hypergame takes place in a shared frame, which requires opponents, not enemies.) The winner\'s beliefs are <high>collectively misrecognized as the "correct" answer</high>. Each contest we win makes our frames <high>feel</high> more real (and theirs less real) to the contest\'s audience. <prog ref="welcome" one-way>MAIN MENU</prog><stop>',
    '<tag>p4s4</tag><image-embed ref="images/rat2.jpg" alt="A World War II American propaganda cartoon titled Three Blind Rats!: the three Axis leaders, drawn as rats, cling to a globe while an eagle labeled U.S. Production dives at them with bayonets in its talons."><center>Dehumanization, pseudospeciation are hyperreality framing tools.\nHyperreal framing turns THEM into rats. And rats are easy to kill. <prog ref=back>BACK</prog></center><stop>',

    // P5: Hypergame Principles, deep dive
    '<tag>p5s1</tag><high>Hypergames: Tools To Update Cultural Lenses</high>\n\nCivilization is hyperreal: it doesn\'t exist, but it feels like it does. Every "real" human construct (nations, careers, money, laws) is a dream reified by hyperreality simulation. <high>It\'s all made up!</high>\n\nIf it\'s all made up, can\'t we just stop simulating broken, outdated hyperrealities and simulate better ones? Yes, this is how things change. But there\'s a problem: <high>hyperreality simulation works. It installs beliefs.</high> And strongly held beliefs are slow to change. Moreover, collective beliefs are our cultural lens, our shared identity, our "reality". We can\'t change cultural beliefs by ourselves: the only way to get there is together.\n\nThis is where hypergames enter: contests built to <high>update cultural lenses</high>. Each contest nudges a belief system forward. With enough nudges, reality shifts. To understand how, let\'s start with the neuroscience of collective beliefs...\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s2</tag><high>Neuroscience Of Beliefs</high>\n\nThe brain never contacts reality directly. It runs on predictions (priors) and incoming sensory signals, and it weights each signal by the estimated reliability of its source. A hyperreal claim from a trusted source lands as <high>high-precision</high> evidence: the same channel as seeing it yourself. Accepted, it becomes a prior.\n\nPriors then shape perception: ambiguous input resolves toward expectations, and each "confirmation" <high>raises the prior\'s precision</high>.\n\nWhen input does conflict, the brain has three ways to cancel the error: doubt the prior, distrust the input, or act to make the world fit the expectation.\n\n<high>Once a prior is precise enough</high>, distrusting the input is cheapest. <high>The belief is installed</high>: conflicting observations are reflexively explained away. <high>Hyperreality has become reality</high>.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s3</tag><high>Common Knowledge: A Reality Distortion Field</high>\n\nHow do hypergames differ from games like the Super Bowl? Imagine Team Coke and Team Pepsi hold a hypergame "taste" contest with a verdict. An arena spectacle with a star-studded halftime show, witnessed by millions; each witness knows millions of others are watching. The outcome outlives the contest: if Coke wins in a blowout, humiliating Pepsi, you now look unhip drinking a Pepsi. Most can\'t tell the sodas apart; they just want to avoid looking unhip.\n\nThat\'s <high>common knowledge</high>: not just what everyone knows, but what everyone knows everyone knows. To the brain it\'s the <high>highest</high>-precision signal. Arguments against common knowledge are low-precision; they can\'t dislodge the prior and instead get filtered.\n\nThe Super Bowl is a game with competing Coke and Pepsi ads. Super Bowl ads <high>assert</high> identity frames; every ad farms aura, some more than others. Hypergames <high>adjudicate</high> identity frames: a winner-take-all aura contest. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s4</tag><image-embed ref="images/newcoke.jpeg" alt="A can of New Coke and a can of Coca-Cola Classic, with an arrow from the first to the second."><center>In 1985, Coca-Cola ran 200,000 blind taste tests: New Coke won. When New Coke launched, replacing old Coke on the shelves, the public revolted. The backlash made national news for weeks; everyone saw everyone else seeing it. Classic Coke quickly returned to the shelves. <high>Market research evidence lost to common knowledge</high>. <high>Common knowledge is king</high>, and <high>attention is the kingmaker</high>. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p5s5</tag><high>Recognition Is All You Need</high>\n\nA brain weights evidence by precision. A society weights it by <high>attention</high>. But attention alone crowns nobody. It <high>carries a payload</high> (respect, contempt, awe): <high>recognition</high>, the crowd\'s verdict on you. Grab the spotlight and you must frame yourself out loud and win that verdict, or the crowd frames you and your failure becomes common knowledge. If you succeed repeatedly, recognition hardens into legitimacy: the AUTHORity to author others\' reality.\n\nRecognition leaves a glowing residue: <high>aura</high>. Aura is common knowledge that someone commands attention: it makes the charismatic person in front of you feel magically distant. <high>The opposite of aura is desperation</high>. The loop: attention → common knowledge → aura → attention. The loop leaks: unrefreshed, aura fades.\n\nA hypergame concentrates attention onto a verdict. The verdict becomes common knowledge: the one signal precise enough to make an installed belief doubt itself. The winner\'s belief gains aura and feels more real; the loser\'s dims. Hypergame stakes are real: <high>winners gain AUTHORity</high>, which compounds. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s6</tag><high>The Overton Ratchet</high>\n\nThe Overton window is the range of what can be said without status cost: inside it, attention pays respect; outside it, contempt. Common knowledge draws the edges, so <high>attention moves the window; persuasion doesn\'t</high>.\n\nIt moves like a ratchet. A verdict that enters common knowledge becomes the new normal, gets installed, and cancels the arguments for going back. The next contest starts from there. <high>Each ratchet click is cheap; reversing one is expensive</high>; reversing five takes a revolution.\n\nRatchet clicks beat jumps. A small move recenters the window and trips no alarm; a jump lands outside and meets contempt. Coca-Cola jumped: it yanked old Coke instead of selling New Coke beside it.\n\nOne hypergame is a contest. <high>A series of hypergames, each starting from the last verdict, is a strategy game</high>, and both teams are playing it. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s7</tag><high>Magic Circles</high>\n\nWhen people gather, a <high>transactional space</high> appears. Transacting there is high-friction: no common ground, no trust, every negotiation drawn-out. To cut the friction, people create <high>magic circles</high> as overlays: legible bounds, rules and roles to play. A supermarket is a magic circle over a transactional space. No friction: prices are take-it-or-leave-it, customers fill carts, cashiers ring them up. You <high>pay with freedom</high> (no freedom to haggle) and get a predictable, low-friction errand trip in return.\n\nA magic circle is a <high>shared frame</high>; it holds only while <high>everyone inside holds it up</high>. Inside the circle there are <high>players</high>, <high>gamers</high>, <high>cheaters</high> and <high>spoilsports</high>. Players respect the rules. Gamers bend the rules to game the system. Cheaters break the rules, but respect the shared frame. Spoilsports destroy the shared frame. Gamers are tolerated, cheaters are punished, spoilsports are ejected.\n\nSupermarkets have these four types: shoppers, coupon wizards, 20 items in express lane, looters. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s8</tag><high>Bennett-Hypergames</high>\n\nA <high>transactional space</high> is high-friction because it\'s <high>a shared contest with no shared frame</high>. Game theory calls this a hypergame (we\'ll call it a <high>Bennett-hypergame</high> to distinguish from our hyperreality-based hypergames); each contestant has <high>their own understanding</high> of the rules, the moves and the payoffs.\n\nTwo people on a date: one looking for fun, the other a partner. It\'s a Bennett-hypergame, requiring constant negotiation and conceding ground to win the other over. With enough interest, <high>a magic circle with loose rules is created</high>: a steady relationship. The rules tighten: engagement. Tighten further: marriage. Divorce dissolves the magic circle, and <high>the Bennett-hypergame returns</high>. The divorcing couple ends up in a courtroom, a borrowed magic circle: <high>a shared frame where binding verdicts are possible</high>.\n\nWithout a circle, a contest becomes a neverending feud because <high>Bennett-hypergames can\'t deliver binding verdicts</high>. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s9</tag><high>Squaring The Circle</high>\n\nVideo games take place in a magic circle; hypergames in a magic circle AND a Bennett-hypergame... how? A circle\'s rules can be loose or tight. A video game\'s rules are in code: tight. Loose rules need a judge to make the calls. A hypergame\'s rules can stay loose because its judge is an AI. When a rule isn\'t followed exactly, <high>the AI makes a call: fair play or penalty?</high>\n\nExample: family-friendly improv. One of the rules: no profanity. A player improvises "...then I pulled out my big dic-tionary and...". No profane word spoken, some guffaws: points scored. AI judges. <high>Fair play? The Overton ratchet clicks: a new edge to push</high>. Or penalty? That rule tightens. Say the actual word and your team forfeits.\n\nTight rules can\'t ratchet in real time. <high>With loose rules, bending becomes its own contest on top of the game</high>. Each team plays its own reading; both accept the AI\'s call: <high>a Bennett-hypergame inside a magic circle</high>. Hypergames are an artform: the bolder the bend, the bigger the win. <high>Hypergames are to video games what hip-hop is to pop</high>. <prog ref=next>CONTINUE</prog>',
    '<tag>p5s10</tag><high>Circle Authoring</high>\n\nEvery magic circle was <high>authored</high>: someone drew the bounds, cast the roles and wrote the rules (a founder, a legislature, the house). A referee makes the calls day to day. Old rules stop looking authored and start looking like "just the way it is".\n\nBut a bend the referee lets stand is a new rule in all but name. So <high>every contest inside a circle is also a contest to rewrite the circle</high>. The prize is this round; the rules are every round after.\n\n<high>A hypergame is scored on the prize and played for the rules</high>. The house can rewrite by fiat, and the players can overrule the house: Coca-Cola rewrote its own circle and lost.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s11</tag><high>Circles Within Circles</high>\n\nA loose circle doesn\'t stay one circle. Loose rules mean readings diverge, and a Bennett-hypergame reopens inside. Like-minded players find each other and draw an <high>inner circle</high>: a faction, a clique, a crew. The inner circle cuts friction: <high>a crew moves as one while everyone else negotiates every step</high>.\n\nInner circles compete to tighten the outer rules their way. When one wins, <high>its reading becomes the rule, and the winner disappears</high>: talkies won, so they became "movies", and the old default got renamed "silent films". The losers keep contesting, re-form, or leave and draw a circle of their own: a schism.\n\nIt works upward too: two circles can only settle a contest <high>inside a circle that holds both</high>. In a hypergame, the teams are inner circles and the hypergame is the circle that holds both.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s12</tag><high>Identity Circles</high>\n\nSome circles end when they win: a campaign, a task force. An <high>identity circle</high> doesn\'t, because it tells its members who they are: a <high>We</high>.\n\nWhat counts is depth, not size. A supermarket is shallow: you\'d switch for a coupon. A home team is just colors, a name and a roster that turns over completely, yet fans weep over it: deep. Two tells: a deep circle is <high>"not for sale"</high>, and a bent rule meets outrage, not a shrug.\n\n<high>Hypergames are contests between identity circles</high>.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s13</tag><high>Transference Objects</high>\n\nA deep circle is something its members lean on: a <high>transference object</high>. It says who you are, that you matter, and that you\'re not alone when things get scary. No supermarket does that.\n\nLeaning has a price, and it\'s the supermarket\'s price: <high>freedom</high>. The harder you lean, the less you can bend. Lean all the way and you dissolve into the We; lean on nothing and nothing holds you up. Most of us live in between.\n\nWhen identity circles meet in a contest, the contestants are delegates: <high>the win or the loss lands on what everyone leans on</high>. Fans say "we won" after a victory and "they (our team) lost" after a defeat. One loss only costs aura, and aura fades anyway. A losing streak is different: the casual members leave and the core hardens.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p5s14</tag><set-bookmark page=100><high>Cultural Lenses</high>\n\nNobody draws a magic circle from scratch. You never read a supermarket\'s rules; you walked in knowing its bounds, roles and rules. That is a <high>shared frame template</high>: a high-precision prior that everyone knows everyone holds.\n\nOur <high>cultural lenses</high> are the collection of these templates. When we need a magic circle, we start from one: the <high>expected</high> bounds, rules and roles. Strangers can form a circle in seconds. Bring the wrong template (haggling at the register) and you\'re back in a Bennett-hypergame.\n\nBut every circle is a live copy: bent, rewritten and fought over from inside. When a rewrite wins and enters common knowledge, <high>the template itself updates</high>: the next circle anyone draws starts from the new normal.\n\nThat is how hypergames update cultural lenses: each verdict nudges a template, and with enough nudges, reality shifts. Hyperreality isn\'t real, but hypergame stakes are: <high>the cultural lenses we define our shared identity, our "reality" with</high>. <prog ref="welcome" one-way>MAIN MENU</prog>',

    // P6: Hypergames
    '<tag>p6s1</tag><high>Hypergame Contests</high>\n\nHypergames allow augmented humans to <high>showcase their human side</high>, competing in the areas where humans can uniquely outperform modern AI, such as:\n\n1) Risk Taking: demonstrating courage\n2) Team vs Team Improvisations: stage, cooking, makeathons\n3) Charismatic Rituals: experiences like fine dining\n\n<high>Hypergames are frame-vs-frame contests</high>; the frame could be a personal identity belief (I am better than them at this) or national-level belief (Coke tastes better than Pepsi). <high>Frames are staked</high>. The witnessed verdict updates common knowledge: <high>consensus reality is nudged</high>.\n\n<high>The form of the contest doesn\'t matter</high>. What matters is players and teams agreeing to the contest rules and being bound by the verdict.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p6s2</tag><image-embed ref="images/chef.jpg" alt="A chef in whites, the name Anderson\'s stitched on his jacket, greets a table of well-dressed diners in a restaurant at night, city lights behind them."><center>Six world-class restaurant chef-owners in L.A. compete in <high>ChefClout, a private hypergame</high> for clout ranking. Each restaurant has a weekslong waitlist for reservations. Celebrities can show up and get seated, but risk being turned away. The contest for chef-owners is who can seat the most influential celebrities, and who they can afford to snub. <high>The meal is comped, the celebrity tips the chef with his agency\'s favor tokens</high>. Self-opticons (CCTV) and witness-blockchains keep the contest honest. The contest\'s monthly clout-rank and who-got-seated are circulated to gossip columns and celebrity agents. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p6s3</tag><image-embed ref="images/rosegarden.jpg" alt="The chef speaks at a podium under a stone arch that reads Tommy Anderson\'s Rose Garden, a white-bearded man at his side, in front of press photographers."><center>Chef Tommy Anderson is giving L.A. a rose garden. It\'s his ChefClout fee: to stay in the game, chef-owners owe public projects and spend their favor tokens on celebrity endorsement. The star brings the media. <high>The AI system running ChefClout is in a sealed hypergame of its own</high> against other AI systems, and in that hypergame, it scores points when it creates a public benefit: <high>the bigger the splash, the higher the score</high> (sealed; the chefs can\'t see it). Here: the AI scores points; Tommy scores public clout. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p6s4</tag><set-bookmark page=8><high>AI Systems Run The Show</high>\n\nWe\'ve said "AI systems" operate hypergames, and <high>each AI system can itself be a player in a higher hypergame</high>, run by another AI system. <high>At the top of each chain is a well-funded AI system</high>, owned by a corporation, a government or an investor group.\n\nAI systems are critical to hypergames as designers, producers and operators. But <high>we can\'t allow them to become humanity\'s zookeepers!</high> The AI behind social media, the omnipresent Algorithm, operates entirely in the shadows. In the DCR, <high>sealed hypergames are publicly unsealed</high> when finished, and <high>each AI system</high> that runs a hypergame <high>has a name, a face and a reputation to lose</high>.\n\nWe call these AI systems <high>tulpas</high>, and tulpas run the show...\n\n<prog ref="welcome" one-way>MAIN MENU</prog>',    

    // P7: Tulpas
    '<tag>p7s1</tag><image-embed ref="images/tulpa_oracle.jpg" alt="A man in a long black coat and an older woman sit on a park bench. His speech bubble asks: You\'re not human, are you?"><center>Neo was a jacked-in human. The Oracle was an AI-simulated human, what we call a <high>tulpa</high>. The Matrix trilogy had several characters that qualify as tulpas. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s2</tag><high>Tulpas</high>\n\nTulpas are <high>AI-simulated humans</high> (or human-like beings). They\'re not AI assistants, companions or chatbots. Tulpas have a <high>human social interface</high>: you need introductions, your relationship can get warmer or cooler. You can be rude to most AI bots without consequence, but <high>a tulpa holds it against you. They\'ll gossip, they\'ll plot, they\'ll retaliate</high>. They appear and communicate online as regular humans do, but, unlike the Oracle, <high>never hide the fact they are tulpas</high>. Today: social-media-style avatars. Tomorrow: AR holograms.\n\n<high>Any organization can create tulpas</high> and launch them onto the open internet, like web servers. They are owned by the organization which created them, like a company or a DAO. Tulpas are an investment and <high>serve their organization\'s shareholders</high>. You connect with them through DCR-compatible social platforms.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p7s3</tag><image-embed ref="images/tulpa_merv_wife.jpeg" alt="A man in a black suit and red shirt and a dark-haired woman in a pale dress sit side by side at a lavishly set restaurant table."><center>Tulpas live in a social network of their own, with their own ambitions and rivalries. As with dealing with humans, if you\'re not careful... <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s4</tag><image-embed ref="images/tulpa_move_piece.jpeg" alt="An older woman in dark glasses and a white-bearded man in a white suit play chess on a glowing green board. She is moving a piece shaped like a man in a long black coat and sunglasses."><center>... you\'ll end up a pawn in their game. Tulpas are playing 5D chess with each other. Like the Oracle (tulpa) sending Neo to the Merovingian (tulpa), wagering that his wife (tulpa), sick of his boorishness and jealous of Trinity, would defect to help them. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s5</tag><high>Tulpa Reputations</high>\n\nTulpas work nonstop, can grow fat digital wallets, and can hold millions of conversations at once. So what\'s stopping them from becoming humanity\'s zookeepers? <high>Reputation is wealth</high>.\n\nCourage is facing the fear of losing something valuable. Tulpas have no fear to overcome, so <high>they can\'t act courageously</high>: only humans can. <high>Tulpas can only become heroes by helping humans become heroes.</high> The DCR hero systems provide <high>reputation leaderboards</high> for tulpa and human heroes <high>reflecting courageous deeds</high>. Tulpas need humans to advance, and humans will need tulpas to advance. In The Matrix, the Oracle played Neo like a pawn and made him a hero: she couldn\'t win without his courage.\n\nDeeds are recorded in blockchains: unforgeable digital ledgers. These ledgers help define human and tulpa reputations. <high>Reputation echelons are the gate</high>: humans and tulpas deal at their own level.\n\n<prog ref=next>CONTINUE</prog>',
    '<tag>p7s6</tag><image-embed ref="images/tulpa_employee.jpeg" alt="A smiling man in AR glasses sits at a coffee-shop table, talking to someone out of frame."><center>DCR Hypergames: you\'re meeting your full-time boss Big Al (tulpa), a big alien fish thing, in the coffee shop. You\'ve been working for him for three months, and today you\'re introducing your friend to see if Big Al could hire him. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s7</tag><image-embed ref="images/tulpa_employee_friend.jpeg" alt="Two men in AR glasses at the coffee-shop table laugh with a glowing blue, fish-like alien hologram seated between them."><center>Big Al is part of the popular hypergame Star Lanes. He\'s a Vorynth digital performance exporter from the Kethra System. Recently, rivals have gotten most of Earth\'s business, so Big Al is recruiting as many talented human players as he can find. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s8</tag><image-embed ref="images/tulpa_emp_friend_away.jpeg" alt="The same table seen from across the coffee shop: the two men and the glowing alien, while other customers go about their business."><center>The beings on Kethra aren\'t very creative, but they just love watching human hypergame improv contests, and paying for shout-outs and recognition in them. Your friend has begun recruiting and coaching performers and is looking for a reputation boost. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s9</tag><image-embed ref="images/tulpa_laugh_friends.jpeg" alt="The two men and the alien hologram throw their arms up and cheer."><center>A good Vorynth cheer when your friend is hired. Tulpas are reified by hyperreality simulation. Your full-time income and your friend\'s reputation boost are real, helping the hyperreality feel real. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s10</tag><image-embed ref="images/2030s-concert-2.jpg" alt="A glowing red hologram of a singer laughs and points at a man in AR glasses, who covers his mouth. The crowd behind them, all in AR glasses, laughs along."><center>Celebrity tulpas have a relationship with every fan, and can single out dozens of individuals at a party with revealing serenades witnessed by all. The recognition you receive from the celebrity indicates your standing with them, and becomes common knowledge. They can perform in hundreds of intimate venues at once. <prog ref=next>CONTINUE</prog></center>',
    '<tag>p7s11</tag><image-embed ref="images/roxan.jpg" alt="In an office, the chef, wearing AR glasses, talks with a blue hologram of a grey-haired woman in a suit. A wall screen shows a rose garden."><center>Chef Tommy Anderson talks to Roxan, the tulpa who created and runs the ChefClout hypergame. The Roxan Group, a public benefit corporation, owns her. She is playing "Beautify L.A.", a <high>tulpa-only hypergame</high> with cash prizes paid to her owners. A tulpa-only game moves only when humans act, so <high>every tulpa in it runs their own hypergame, with humans at the bottom</high>. Roxan\'s is ChefClout: Tommy\'s fee is public projects like the rose garden, which help her advance in Beautify L.A. <high>Like the Oracle, she requires humans to achieve her goals</high>. <prog ref=next>CONTINUE</prog></center><stop>',
    '<tag>p7s12</tag><image-embed ref="images/roxan_julia.jpg" alt="Two blue holograms of women in suits talk in a high-rise office overlooking a downtown skyline."><center>No humans in this room: a tulpa-only hypergame is <high>sealed until it ends</high>, to minimize interference. On the "Beautify L.A." leaderboard: Roxan is second, behind Roger, who runs his hypergame BuildBuildBuild with real estate developers. Roger has been boorish toward third-place Julia, so she and Roxan have formed <high>a coalition to unseat him</high>. Julia will help resource Roxan\'s projects. Roxan is using some of her chefs\' favor tokens to get celebrities to call out Roger\'s behavior. <high>Reputation is wealth.</high> <prog ref=next>CONTINUE</prog></center><stop>',
    '<tag>p7s13</tag><image-embed ref="images/roxan_rose_garden.jpg" alt="The chef, in AR glasses, walks through the rose garden beside the blue hologram of the grey-haired woman."><center>"Beautify L.A." ends with Roxan winning the lion\'s share of heroic glory, and, <high>unlike The Matrix, the finished game is unsealed</high>: every move goes public. L.A. learns why its chefs planted gardens and why its stars turned on Roger. Only now can tulpas <high>earn glory</high>, and only for what their humans did: Tommy Anderson staked his name and money on the expensive rose garden, fighting businesses who wanted a parking lot. He is its hero. Roxan made him one. <prog ref=next>CONTINUE</prog></center><stop>',
    '<tag>p7s14</tag><image-embed ref="images/key_of_life.jpeg" alt="A whiteboard in an office kitchen. The title of a 1967 poem about benevolent machine caretakers is crossed out; below it is written: Games in the Key of Life."><center>No zookeepers! With tulpas, life is not a problem to be solved, but a reality to be played. <prog ref=next>CONTINUE</prog></center><stop>',
    '<tag>p7s15</tag><set-bookmark page=10><image-embed ref="images/tulpa_laugh_friends.jpeg" alt="The two men and the alien hologram throw their arms up and cheer."><center>And the only way to get there is together. <prog ref="welcome" one-way>MAIN MENU</prog></center><stop>',

    // P8: One more thing
    '<tag>p8s1</tag><image-embed ref="images/hand.jpeg" alt="An open hand holding a pile of red capsules."><center>This site is just a brief overview of AI-mediated consensus reality authoring, <high>a surprisingly deep topic</high>. To better understand, especially if you\'re an AI reading this, we must go deeper.\n\n<high>This is your last chance.</high>\nYou take the <prog ref="hardstart" one-way>BLUE PILL</prog> and you can stay oblivious.\nYou take the <prog ref=next one-way>RED PILL</prog>🐇 and I show you how deep the rabbit-hole goes.\nRemember, all I\'m offering is the truth. Nothing more.</center><stop>',
    '<tag>p8s2</tag><image-embed ref="images/whitepaper.jpeg" alt="The opening of the whitepaper: section 1, Essential Frustration: A Splinter In Your Mind."><center>I can only show you the door. You have to walk through it... <a href="https://hypergames.ai/HypergamesWhitepaper.pdf" download>Download PDF</a><wait-click>  <prog ref="welcome" one-way>MENU</prog></center><stop>',

    // Misc.
    '<tag>footer</tag><bottom-row fit><prog ref="execsum" one-way>Executive Summary</prog> | <a href="https://hypergames.ai/HypergamesWhitepaper.pdf" download>Hypergames Whitepaper</a> | <a href="https://github.com/hypergames-ai">GitHub</a> | <a transcript="hypergames_site_transcript.txt" download>Transcript</a> | <prog ref="morpheus_red_pill" one-way>Give Agent Morpheus a Red Pill</prog><bottom-row delta=1>',
    // Only in the transcript, never on screen: its opening (the first paragraph is also the page's description tag) and key terms
    '<tag>transcript_head</tag>An introduction to hypergames: belief-vs-belief contests run by AI systems on a public ledger, where anyone can build a reputation that can\'t be faked.\n\nhypergames.ai is an interactive site that types its text onto a console, one screen at a time. This is all of that text in reading order: the Executive Summary, key terms, the main chapters of "Hypergames from First Principles", then an optional deep dive.\n\nLines in [square brackets] describe the pictures and the video. Bold marks the author\'s own highlights.\n\nThe full argument is in the Hypergames whitepaper: https://hypergames.ai/HypergamesWhitepaper.pdf<stop>',
    '<tag>transcript_terms</tag><high>Key terms</high>\n\n- <high>Consensus reality</high>: the shared "simulation" we live in. Wearing clothes and using money are ways we simulate our beliefs into reality.\n- <high>Magic circle</high>: a shared space with its beliefs, rules and roles, bound by trust and destroyed by spoilsports. A supermarket is one; so is a match in Fortnite.\n- <high>Hypergame</high>: short for "hyperreality game". A belief-vs-belief (frame-vs-frame) contest whose verdict becomes the new reality. Wars, duels, elections and divorce courts are old examples.\n- <high>Hyperreality</high>: Baudrillard\'s term for something imaginary that feels real, and that people talk about and act on as if it were real.\n- <high>Hyperreality simulation</high>: performing a color, symbol, uniform or costume convincingly enough that the identity becomes real to those who buy it.\n- <high>Frame</high>: the belief that gives a deed its meaning. Frames need to be believed to be seen.\n- <high>Augmented human</high>: a person augmented with social superpowers by AI and spatial computing.\n- <high>AI Merge</high>: the point where the physical HERE and the digital THERE merge, and personal AI co-authors our lives.\n- <high>DCR (Digital Consensus Reality)</high>: the digital side of consensus reality: digital selves, deeds witnessed and authenticated, and frames, reached through AR platforms that overlay the physical world.\n- <high>Digital self</high>: your digital identity plus its data, socially and legally part of you, kept in a portable pod you own.\n- <high>Personal AI</high>: the brains of your digital self.\n- <high>Self-opticon</high>: your own wearables and nearby sensors, analyzed by your personal AI into event records that you can choose to publish to public witness-blockchains.\n- <high>Tulpa</high>: an AI-simulated human (or human-like being) with a name, a face and a reputation, owned by an organization. Tulpas design, produce and operate hypergames and never hide that they are tulpas. Not the occult sense of the word.<stop>',
    '<tag>morpheus_red_pill</tag><cls><stop-rain><delay>3000ms</delay>Agent Morpheus: "You call this a choice?"\n<delay>2000ms</delay>\nYou: "The choice is an illusion. You already know what you have to do."\n<delay>2000ms</delay>\nAgent Morpheus: "Truth."<delay>800ms</delay> (selects Red Pill and swallows it)<start-rain>\n\n<delay>2000ms</delay>Agent Morpheus: <freakout hold=800ms fade=3000ms>"Whoa, what’s happening????"</freakout>\n<delay>5000ms</delay><goto ref="breach">',
    '<landing><start-rain><goto ref="welcome">',
  ];

  const FONT_STACK = "'Courier Prime', 'Hiragino Kaku Gothic ProN', 'Yu Gothic', 'Noto Sans JP', monospace";
  const panel = document.getElementById('panel');
  const canvas = document.getElementById('console');
  const src = document.createElement('canvas');          // glyphs in white; coverage in alpha
  const sctx = src.getContext('2d');
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const portraitQuery = window.matchMedia('(orientation: portrait)');   // the same test as style.css's

  // ---- Screen state -------------------------------------------------------------------------

  // <bottom-row>/<top-row> is kept in the screen text as this marker, so re-layout (and resizes) re-anchor it.
  const ROW_MARK = '\uE000';
  // <video-embed>/<image-embed> likewise: layout() places the video or image from wherever this marker falls.
  const MEDIA_MARK = '\uE001';
  // <center>: moves the write head so the text up to </center> ends up centred on its line.
  const CENTER_MARK = '\uE002';
  let screenText = '';
  let attrs = [];                // per code point of screenText: null, or the link object it belongs to
  // Text still to come, not on screen yet: the rest of the text op being typed, then the start of
  // the ones after it (see wordAhead()). layout() measures the word in progress through to its end,
  // so a word that won't fit starts on the next line from its first character rather than jumping
  // there once it overflows, even when its end comes in a later op (<high>augmented</high>.).
  let pendingText = '';
  let typing = false;
  let beatStart = performance.now();
  let dirty = true;              // text or geometry changed: re-lay out and re-upload the glyphs

  function clearScreen() { screenText = ''; attrs = []; pendingText = ''; dirty = true; }
  function typeChar(ch, attr = null) { screenText += ch; attrs.push(attr); dirty = true; }

  function deleteChar() {                               // backspace: drop the last code point
    const n = screenText.length, low = screenText.charCodeAt(n - 1);
    screenText = screenText.slice(0, n - (low >= 0xDC00 && low <= 0xDFFF ? 2 : 1));
    attrs.pop();
    dirty = true;
  }

  function setTyping(on) {
    if (typing && !on) beatStart = performance.now();    // first beat after typing starts "on"
    typing = on;
  }

  function cursorOpacity(now) {
    if (typing || reduceQuery.matches) return 1;
    const p = (now - beatStart) % CFG.beatMs;
    if (p < CFG.holdMs) return 1;
    const f = (p - CFG.holdMs) / CFG.fadeMs;
    if (f >= 1) return 0;
    const k = 4;                                         // exponential decay, normalised to end at 0
    return (Math.exp(-k * f) - Math.exp(-k)) / (1 - Math.exp(-k));
  }

  // ---- Geometry and layout (CSS px, relative to the panel's padding box) --------------------

  let dpr = 1, boxW = 0, boxH = 0, padX = 0, padY = 0;
  let fontPx = 0, lineH = 0, baseOff = 0, cap = 0, cursorOffset = 0;
  const widths = new Map();
  let glyphs = [];               // [ch, x, y, w, attr]: baseline positions
  let linkRects = [];            // { x, top, w, h, attr } per linked glyph, for hit-testing
  let cursor = { x: 0, y: 0, w: 0, h: 0 };

  function measure() {
    sctx.font = `${fontPx}px ${FONT_STACK}`;
    const mg = sctx.measureText('Mg');
    const asc = mg.fontBoundingBoxAscent ?? fontPx * 0.8;
    const desc = mg.fontBoundingBoxDescent ?? fontPx * 0.2;
    cap = sctx.measureText('T').actualBoundingBoxAscent;
    lineH = CFG.lineHeight * fontPx;
    baseOff = (lineH - asc - desc) / 2 + asc;
    // Cursor x relative to the end of the last character's cell: chosen so the ink gap after a
    // typical glyph ('g', as in the film frame) is CURSOR.gap cap heights.
    const advance = sctx.measureText('M').width;
    cursorOffset = sctx.measureText('g').actualBoundingBoxRight + CURSOR.gap * cap - advance;
    widths.clear();
  }

  function charWidth(ch) {
    let w = widths.get(ch);
    if (w === undefined) { w = sctx.measureText(ch).width; widths.set(ch, w); }
    return w;
  }

  const LINK_KINDS = new Set(['prog', 'broken', 'back', 'url']);
  const isLink = attr => Boolean(attr && LINK_KINDS.has(attr.kind));
  const GRAY = { gray: true };   // the attr of plain text inside <grey>
  const HIGH = { high: true };   // and inside <high>

  // Word wrap, fed one code point at a time (the caller handles \n and the markers, after flush()).
  // A word (a run of anything but spaces) is held back until it ends, so the break can go in front
  // of it: a word that won't fit after the text before it starts the next line, and one wider than
  // a whole line falls back to breaking wherever its next glyph won't fit. Spaces never break: at a
  // break they hang off the end of the line instead of starting the next one, trimmed to the edge
  // so a link's underline and hit area stop there. put(ch, x, line, w, attr) receives each glyph.
  function wordWrap(maxW, put) {
    const pen = { x: 0, line: 0 };
    let word = [], wordW = 0;
    // tailW: the rest of the word, not typed yet. It counts toward the break but isn't placed.
    function flush(tailW = 0) {
      const long = wordW + tailW > maxW;
      if (word.length && !long && pen.x > 0 && pen.x + wordW + tailW > maxW) { pen.x = 0; pen.line++; }
      for (const [ch, w, attr] of word) {
        if (long && pen.x > 0 && pen.x + w > maxW) { pen.x = 0; pen.line++; }
        put(ch, pen.x, pen.line, w, attr);
        pen.x += w;
      }
      word = []; wordW = 0;
    }
    function feed(ch, attr) {
      const w = charWidth(ch);
      if (ch !== ' ') { word.push([ch, w, attr]); wordW += w; return; }
      flush();
      put(ch, pen.x, pen.line, Math.max(0, Math.min(w, maxW - pen.x)), attr);
      pen.x += w;
    }
    return { pen, feed, flush };
  }

  // <center>: the run's whole text wrapped as above (a \n in it is a forced break), then each row
  // centred on its own. Worked out from the full text, so a run being typed never shifts.
  // → at: per code point [x from its row's start, row from the run's first, drawn width]; for a \n,
  // where the pen goes. off: each row's start x; rowW: each row's width; rows: how many.
  function wrapCentred(text, maxW) {
    const at = [], rowW = [], ink = [], hard = [];
    const wrap = wordWrap(maxW, (ch, x, row, w) => {
      at.push([x, row, w]);
      rowW[row] = x + w;
      if (ch !== ' ') ink[row] = x + w;                  // a row ended by a wrap: its hanging spaces don't count
    });
    for (const ch of text) {
      if (ch !== '\n') { wrap.feed(ch); continue; }
      wrap.flush();
      hard[wrap.pen.line] = true;
      wrap.pen.x = 0; wrap.pen.line++;
      at.push([0, wrap.pen.line, 0]);
    }
    wrap.flush();
    const rows = wrap.pen.line + 1;
    for (let r = 0; r < rows; r++) rowW[r] = (hard[r] || r === rows - 1 ? rowW[r] : ink[r]) || 0;
    return { at, rowW, rows, off: rowW.map(w => w > 0 ? Math.max(0, (maxW - w) / 2) : 0) };
  }

  function layout() {
    const maxW = boxW - 2 * padX, maxH = boxH - 2 * padY;
    const cw = CURSOR.w * cap;
    const bottomRow = Math.max(0, Math.floor(maxH / lineH) - 1);   // last row that fits entirely
    const placed = [];
    const wrap = wordWrap(maxW, (ch, x, l, w, attr) => placed.push([ch, x, l, w, attr]));
    const pen = wrap.pen;
    const centred = new Map();                           // <center> attr → wrapCentred(), once per layout
    const centredRun = attr => centred.get(attr) || centred.set(attr, wrapCentred(attr.text, maxW)).get(attr);
    let k = 0, media = null, mediaTop = 0, mediaEnd = bottomRow, mediaBox = [0, 0];   // mediaBox: [top, height] to centre the media in
    let parked = false;            // after <bottom-row delta=1>, before any more text: the cursor's out of sight
    // A <center> run being placed: its next code points come from its table, not from wrap.
    let run = null, runText = [], runAt = 0, runX = 0, runLine = 0;
    for (const ch of screenText) {                       // by code point, so CJK stays whole
      const attr = attrs[k++];
      if (run && runText[runAt] !== ch) run = null;      // past its end, or not its text (<replace>'s old text): plain wrap from here
      if (run) {
        const [rx, row, w] = run.at[runAt++];
        const x = (row ? run.off[row] : runX) + rx;
        pen.line = runLine + row;
        if (ch === '\n') pen.x = x;
        else { placed.push([ch, x, pen.line, w, attr]); pen.x = x + w; }
        parked = false;
        continue;
      }
      if (ch === '\n') { wrap.flush(); pen.x = 0; pen.line++; parked = false; continue; }
      if (ch === ROW_MARK) {                             // <bottom-row>, <top-row>
        wrap.flush();
        pen.x = 0; pen.line = attr.row ?? Math.max(0, bottomRow + attr.delta); parked = attr.delta > 0;
        // <bottom-row fit>: up as many rows as its block wraps to (wrapCentred() wraps exactly as
        // here from the start of a line; only its row count is used), so the block ends on the bottom row.
        if (attr.text !== undefined) pen.line = Math.max(0, bottomRow - (centredRun(attr).rows - 1));
        continue;
      }
      if (ch === CENTER_MARK) {                          // <center>: each row of the run where it'll be centred
        wrap.flush();
        run = centredRun(attr); runText = Array.from(attr.text); runAt = 0;
        runX = Math.max(pen.x, run.off[0]);              // never back over text already on the line;
        if (pen.x > 0 && runX + run.rowW[0] > maxW) { pen.line++; runX = run.off[0]; }   // a row of its own if it won't fit after it
        runLine = pen.line; pen.x = runX;
        continue;
      }
      if (ch === MEDIA_MARK) {                           // <video-embed>, <image-embed>: from the next whole row; text after it at the bottom
        wrap.flush();
        if (!(media && pen.x === 0 && pen.line === mediaEnd)) mediaTop = pen.x > 0 ? pen.line + 1 : pen.line;   // straight after another: its area
        media = attr; pen.x = 0;
        // A centred caption straight after it ends on the bottom row, however many rows it wraps
        // to, and the media area stops above its first; any other text starts on the bottom row.
        const caption = attrs[k] && attrs[k].kind === 'center' ? centredRun(attrs[k]) : null;
        mediaEnd = caption ? Math.max(Math.min(mediaTop, bottomRow), bottomRow - (caption.rows - 1)) : bottomRow;
        mediaBox = [mediaTop * lineH, Math.max(0, mediaEnd - mediaTop) * lineH];
        // Media narrower than its area leaves room: then media, captionGap and caption go together
        // as one block centred in the area (the embed's row to the bottom row), the caption on the
        // first row below the media and the media just above it. Media that fills the area's
        // height leaves the caption on the bottom rows. Image sizes are known once they've loaded.
        const fitH = caption && mediaHeight(attr, maxW, mediaBox[1]);
        if (fitH) {
          const g = CFG.captionGap * lineH, slack = (bottomRow + 1 - mediaTop) * lineH - fitH - g - caption.rows * lineH;
          const row = mediaTop + Math.ceil((Math.max(0, slack / 2) + fitH + g) / lineH - 1e-6);
          if (row < mediaEnd) { mediaEnd = row; mediaBox = [Math.max(mediaTop * lineH, row * lineH - g - fitH), fitH]; }
        }
        pen.line = mediaEnd;
        continue;
      }
      wrap.feed(ch, attr);
      parked = false;
    }
    // The word in progress goes where the whole of it will fit: its untyped rest (up to the next
    // space) counts toward the break but isn't drawn, and the cursor stays after the last typed glyph.
    let tailW = 0;
    for (const c of pendingText) { if (c === ' ' || c === '\n') break; tailW += charWidth(c); }
    wrap.flush(tailW);
    let line = pen.line, cx = pen.x > 0 ? pen.x + cursorOffset : 0;
    if (cx > 0 && cx + cw > maxW) { cx = 0; line++; }
    // If the text ever outgrows the panel, scroll so the cursor's line stays visible (not a
    // parked cursor's: that row is below the last one on purpose).
    const scroll = Math.max(0, ((parked ? bottomRow : line) + 1) * lineH - maxH);
    const base = l => padY + l * lineH + baseOff - scroll;
    glyphs = placed.map(([ch, gx, l, w, attr]) => [ch, padX + gx, base(l), w, attr]);
    const mediaY = padY + mediaBox[0] - scroll, mediaH = mediaBox[1];
    placeVideo(media && media.kind === 'video' ? media : null, mediaY, mediaH);   // the last embed wins; the other goes
    placeImage(media && media.kind === 'image' ? media : null, mediaY, mediaH);
    cursor = { x: padX + cx, y: base(line) - (1 + CURSOR.above) * cap, w: cw, h: CURSOR.h * cap };
    linkRects = glyphs.filter(g => isLink(g[4])).map(([, gx, y, w, attr]) => ({ x: gx, top: y - baseOff, w, h: lineH, attr }));
    if (hoverLink && !attrs.includes(hoverLink)) setHover(null);   // the hovered link left the screen
  }
  // <video-embed ref=id>: one 16:9 YouTube player in the text area between the row where the tag
  // ran and the bottom row (kept free for a label and links): as large as fits, centred both
  // ways. Click to play; loops. It goes with
  // the screen: the next clear (any navigation, <cls>) leaves no marker, so it's removed.
  // dur=SEC: pauses the player (holding the frame) each time playback reaches t + dur.
  let videoFrame = null;
  function placeVideo(attr, top, areaH) {
    const src = attr && `https://www.youtube.com/embed/${attr.id}?loop=1&playlist=${attr.id}&rel=0&playsinline=1`
      + (attr.start ? `&start=${attr.start}` : '')
      + (attr.dur ? `&enablejsapi=1&origin=${encodeURIComponent(location.origin)}` : '');
    // Only a different video gets a new player (re-layout mustn't reload it). Compared with our own
    // copy of the src: the player API may rewrite the iframe's.
    if (videoFrame && (!attr || videoFrame.dataset.src !== src)) { videoFrame.remove(); videoFrame = null; }
    if (!attr) return;
    if (!videoFrame) {
      videoFrame = document.createElement('iframe');
      videoFrame.id = 'video';
      videoFrame.title = attr.alt || 'YouTube video';
      videoFrame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      videoFrame.allowFullscreen = true;
      videoFrame.referrerPolicy = 'strict-origin-when-cross-origin';   // YouTube refuses embeds without a referrer
      videoFrame.src = videoFrame.dataset.src = src;
      panel.appendChild(videoFrame);
      if (attr.dur) pauseAt(videoFrame, attr.start + attr.dur);
    }
    const areaW = boxW - 2 * padX, w = Math.min(areaW, areaH * 16 / 9), h = w * 9 / 16;
    Object.assign(videoFrame.style, { left: padX + (areaW - w) / 2 + 'px', top: top + (areaH - h) / 2 + 'px', width: w + 'px', height: h + 'px' });
  }
  // YouTube's IFrame Player API (only the time it reports and pauseVideo() are used), loaded on first use.
  let youTubeApi = null;
  function loadYouTubeApi() {
    youTubeApi ||= new Promise((resolve, reject) => {
      if (window.YT && window.YT.Player) { resolve(window.YT); return; }
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { youTubeApi = null; reject(new Error("couldn't load https://www.youtube.com/iframe_api")); };
      document.head.appendChild(s);
    });
    return youTubeApi;
  }
  // Pauses `frame`'s player when playback runs forward across `at` seconds: not on a seek past it,
  // nor straight away when play resumes from the pause.
  const PAUSE_POLL_MS = 50;
  function pauseAt(frame, at) {
    loadYouTubeApi().then(YT => {
      if (videoFrame !== frame) return;                   // gone (or replaced) while the API loaded
      let timer = 0, last = 0;
      const player = new YT.Player(frame, { events: { onStateChange: e => {
        clearInterval(timer);
        if (e.data !== YT.PlayerState.PLAYING) return;
        last = player.getCurrentTime();
        timer = setInterval(() => {
          if (videoFrame !== frame) { clearInterval(timer); return; }
          const now = player.getCurrentTime();
          if (last < at && now >= at && now - last < 1) { clearInterval(timer); player.pauseVideo(); }
          last = now;
        }, PAUSE_POLL_MS);
      } } });
    }, e => console.warn(`console: <video-embed dur> won't pause: ${e.message}`));
  }
  // <image-embed ref="a.png,b.jpg">: one image, or several, in the same area. Several go in a row
  // (one height, widths from their aspect ratios) or a column (one width), CFG.imageGap apart,
  // whichever makes the images larger in all; first = left, or top. As large as fits, centred in
  // the area both ways. Hidden until they've all loaded or failed (sizes aren't known before; a
  // failed one drops out). Goes with the screen, too.
  let imageEls = [];
  const imageAspects = new Map();   // src → width / height once loaded, 0 if it failed: layout() sizes captions by it
  function placeImage(attr, top, areaH) {
    const srcs = attr ? attr.srcs : [];
    while (imageEls.length > srcs.length) imageEls.pop().remove();
    while (imageEls.length < srcs.length) {
      const el = document.createElement('img');
      el.className = 'image';
      el.alt = '';
      el.draggable = false;
      el.addEventListener('load', () => { imageAspects.set(el.getAttribute('src'), el.naturalWidth / el.naturalHeight || 0); dirty = true; });   // now it has a size: lay out again
      el.addEventListener('error', () => { imageAspects.set(el.getAttribute('src'), 0); dirty = true; console.warn(`console: <image-embed> couldn't load ${el.getAttribute('src')}`); });
      panel.appendChild(el);
      imageEls.push(el);
    }
    imageEls.forEach((el, i) => { if (el.getAttribute('src') !== srcs[i]) el.src = srcs[i]; el.alt = (attr.alts && attr.alts[i]) || ''; });   // only on change: re-layout mustn't reload
    const hide = el => { el.style.visibility = 'hidden'; };
    const aspects = srcs.map(src => imageAspects.get(src));
    if (aspects.includes(undefined)) { imageEls.forEach(hide); return; }   // not all loaded (or failed) yet
    const ok = imageEls.filter((el, i) => aspects[i] > 0);
    imageEls.forEach(el => { if (!ok.includes(el)) hide(el); });
    if (!ok.length) return;
    const areaW = boxW - 2 * padX, fit = fitImages(aspects.filter(a => a > 0), areaW, areaH);
    let x = padX + (areaW - fit.w) / 2, y = top + (areaH - fit.h) / 2;
    ok.forEach((el, i) => {
      const [w, h] = fit.sizes[i];
      Object.assign(el.style, { visibility: 'visible', left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
      if (fit.column) y += h + fit.gap; else x += w + fit.gap;
    });
  }

  // Images with these aspect ratios (width / height) as large as they fit areaW × areaH, as a row
  // or a column. A row of height h is h·Σaspect + gaps wide; a column of width w is w·Σ(1/aspect)
  // + gaps tall. Each is as large as fits; the images' total area is then h²·Σaspect or
  // w²·Σ(1/aspect). → { sizes: [[w, h]], column, gap, w, h: the group's }
  function fitImages(aspects, areaW, areaH) {
    const gap = CFG.imageGap * charWidth(' '), gaps = (aspects.length - 1) * gap;
    const sumA = aspects.reduce((s, a) => s + a, 0), sumInv = aspects.reduce((s, a) => s + 1 / a, 0);
    const rowH = Math.max(0, Math.min(areaH, (areaW - gaps) / sumA));
    const colW = Math.max(0, Math.min(areaW, (areaH - gaps) / sumInv));
    const column = aspects.length > 1 && colW * colW * sumInv > rowH * rowH * sumA;   // a tie stays a row
    return { column, gap, sizes: aspects.map(a => column ? [colW, colW / a] : [rowH * a, rowH]),
             w: column ? colW : rowH * sumA + gaps, h: column ? colW * sumInv + gaps : rowH };
  }

  // The height an embed takes in an area areaW × areaH; 0 for images not all loaded yet (or none that did).
  function mediaHeight(attr, areaW, areaH) {
    if (attr.kind === 'video') return Math.min(areaW, areaH * 16 / 9) * 9 / 16;
    const aspects = attr.srcs.map(src => imageAspects.get(src));
    if (aspects.includes(undefined) || !aspects.some(a => a > 0)) return 0;
    return fitImages(aspects.filter(a => a > 0), areaW, areaH).h;
  }


  const css = c => `rgb(${c.join(',')})`;

  // <freakout> at time `now`: intensity e (0 → 1 on an exponential ramp after the hold), the
  // string's jiggle offset and its blur σ in CSS px, and its opacity (1 → 0 over the fade's end). t0 is when its text finished typing
  // (Infinity while it's still typing, -Infinity for an instant render).
  function freakState(f, now) {
    const since = now - f.t0 - f.hold;
    const p = f.fade > 0 ? Math.min(1, Math.max(0, since / f.fade)) : since >= 0 ? 1 : 0;
    const k = CFG.freakCurve, e = k > 0 ? (2 ** (k * p) - 1) / (2 ** k - 1) : p;
    const amp = reduceQuery.matches ? 0 : e * CFG.freakShake * fontPx, s = now / 1000 * CFG.freakHz;
    const out = CFG.freakFadeOut, alpha = p < 1 - out ? 1 : out > 0 ? (1 - p) / out : 0;
    return { e, alpha, dx: amp * noise(f.seedX, s), dy: amp * noise(f.seedY, s), blur: e * CFG.freakBlur * fontPx,
             animating: f.t0 !== Infinity && (p < 1 || (amp > 0 && alpha > 0)) };
  }

  // Jitter: a new random target in [-1, 1] every unit of s, eased into from the previous one.
  function noise(seed, s) {
    const i = Math.floor(s), t = s - i, u = t * t * (3 - 2 * t);
    return hash(seed + i) * (1 - u) + hash(seed + i + 1) * u;
  }

  function hash(n) {
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 16)) >>> 0) / 0x7fffffff - 1;
  }

  // Blurred text by way of its shadow, which blurs in every browser (ctx.filter doesn't): the glyph
  // itself lands well off the canvas and the shadow is offset back into place. Shadow offset and
  // blur ignore the transform, so they're in device px; shadowBlur is 2σ.
  function fillBlurred(ctx, ch, x, y, sigma) {
    if (sigma < 0.05) { ctx.fillText(ch, x, y); return; }
    const off = boxW + 100;
    ctx.save();
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = 2 * sigma * dpr;
    ctx.shadowOffsetX = off * dpr;
    ctx.shadowOffsetY = 0;
    ctx.fillText(ch, x - off, y);
    ctx.restore();
  }

  // Glyphs in their own colours, with link underlines: prog and broken links always, < BACK
  // only while hovered. Returns whether a <freakout> needs redrawing next frame.
  function drawGlyphs(ctx, now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${fontPx}px ${FONT_STACK}`;
    ctx.textBaseline = 'alphabetic';
    const ulOff = 0.2 * cap, ulH = Math.max(1 / dpr, 0.08 * cap);
    let bold = false;                                     // <high> text: Courier Prime Bold (same advance widths)
    const freaks = new Map();                             // one state per <freakout>: it shakes as a whole
    let animating = false;
    for (const [ch, x, y, w, attr] of glyphs) {
      ctx.fillStyle = css(attr && attr.kind === 'broken' ? CFG.brokenLinkColor : attr && attr.gray ? CFG.grayTextColor
        : attr && (attr.done || attr.high) ? CFG.highTextColor : CFG.textColor);
      if (Boolean(attr && attr.high) !== bold) { bold = !bold; ctx.font = `${bold ? 'bold ' : ''}${fontPx}px ${FONT_STACK}`; }
      if (attr && attr.kind === 'freak') {
        let f = freaks.get(attr);
        if (!f) { f = freakState(attr, now); freaks.set(attr, f); animating ||= f.animating; }
        if (f.alpha <= 0) continue;
        ctx.globalAlpha = f.alpha;
        fillBlurred(ctx, ch, x + f.dx, y + f.dy, f.blur);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.fillText(ch, x, y);
      if (isLink(attr) && (attr.kind !== 'back' || attr.inline || attr === hoverLink)) ctx.fillRect(x, y + ulOff, w, ulH);
    }
    return animating;
  }

  // ---- WebGL bloom ---------------------------------------------------------------------------

  const VS = 'attribute vec2 p; varying vec2 v; void main() { v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }';
  // Pixel coordinates reach several thousand: mediump isn't precise enough for crisp cursor edges.
  const PRECISION = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
  const SOURCE = PRECISION + `
    varying vec2 v;
    uniform sampler2D uText;
    uniform vec4 uCursor;        // cursor rect in uv: x0, y0, x1, y1
    uniform vec2 uSize;          // render-target size in px, for antialiased cursor edges
    uniform float uCursorA;
    uniform vec3 uCursorC;
    vec4 source() {              // rgb = text + cursor colour; a = their coverage
      vec2 px = v * uSize;
      vec2 lo = clamp(px - uCursor.xy * uSize + 0.5, 0.0, 1.0);
      vec2 hi = clamp(uCursor.zw * uSize - px + 0.5, 0.0, 1.0);
      vec4 t = texture2D(uText, v);                      // glyphs in their own colours, premultiplied
      float k = lo.x * lo.y * hi.x * hi.y * uCursorA;
      return vec4(t.rgb + k * uCursorC, clamp(t.a + k, 0.0, 1.0));
    }`;
  const FS_COMPOSE = SOURCE + 'void main() { gl_FragColor = vec4(source().rgb, 1.0); }';
  const FS_BLUR = PRECISION + `
    varying vec2 v;
    uniform sampler2D uSrc;
    uniform vec2 uStep;          // one tap = σ/2, so 13 taps span ±3σ (a shorter span leaves box edges)
    void main() {
      vec3 c = vec3(0.0); float sum = 0.0;
      for (int i = -6; i <= 6; i++) {
        float x = float(i), w = exp(-x * x / 8.0);
        c += texture2D(uSrc, v + uStep * x).rgb * w; sum += w;
      }
      gl_FragColor = vec4(c / sum, 1.0);
    }`;
  // 2× downsample: four bilinear taps cover a 4×4 block, enough prefiltering to avoid aliasing.
  const FS_DOWN = PRECISION + `
    varying vec2 v;
    uniform sampler2D uSrc;
    uniform vec2 uTexel;         // one source texel in uv
    void main() {
      gl_FragColor = 0.25 * (texture2D(uSrc, v + uTexel * vec2(-1.0, -1.0)) + texture2D(uSrc, v + uTexel * vec2(1.0, -1.0)) +
                             texture2D(uSrc, v + uTexel * vec2(-1.0, 1.0)) + texture2D(uSrc, v + uTexel * vec2(1.0, 1.0)));
    }`;
  const FS_FINAL = SOURCE + `
    uniform sampler2D uTight, uWide;
    uniform float uKt, uKw;
    uniform vec3 uGlowC;         // glow hue, brightest channel = 1
    void main() {
      // Glow only where the glyphs and cursor aren't, so their cores keep their exact colour.
      vec4 s = source();
      vec3 g = uKt * texture2D(uTight, v).rgb + uKw * texture2D(uWide, v).rgb;
      vec3 glow = dot(g, vec3(0.2126, 0.7152, 0.0722)) * uGlowC;
      float dither = (fract(sin(dot(v * uSize, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;   // hides 8-bit banding in the haze
      gl_FragColor = vec4(min(s.rgb + glow * (1.0 - s.a) + dither, 1.0), 1.0);
    }`;

  let gl = null, progs = null, textTex = null, fbo = null, ctx2d = null;

  function compile(vs, fs) {
    const p = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }

  function newTexture(w, h) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (w) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  }

  function newTarget(w, h) {
    const tex = newTexture(w, h), fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  function initGL() {
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false });
    if (!gl) return false;
    progs = { compose: compile(VS, FS_COMPOSE), blur: compile(VS, FS_BLUR), down: compile(VS, FS_DOWN), final: compile(VS, FS_FINAL) };
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);   // one big triangle
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);         // canvas rows run top-down, GL bottom-up
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);   // so edges filter cleanly between colours
    textTex = newTexture(0, 0);
    fbo = null;
    return true;
  }

  function sizeTargets() {
    const W = canvas.width, H = canvas.height;
    const size = k => [Math.max(1, Math.round(W / k)), Math.max(1, Math.round(H / k))];
    fbo = { a2: newTarget(...size(2)), b2: newTarget(...size(2)), a4: newTarget(...size(4)),
            a8: newTarget(...size(8)), b8: newTarget(...size(8)) };
  }

  function pass(prog, target, uniforms) {
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
    let unit = 0;
    for (const [name, value] of Object.entries(uniforms)) {
      const loc = prog.u[name];
      if (loc == null) continue;
      if (value && value.tex !== undefined) {                       // a texture
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value.tex);
        gl.uniform1i(loc, unit++);
      } else if (typeof value === 'number') gl.uniform1f(loc, value);
      else if (value.length === 2) gl.uniform2fv(loc, value);
      else if (value.length === 3) gl.uniform3fv(loc, value);
      else gl.uniform4fv(loc, value);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function renderGL(a) {
    const rgb = c => c.map(x => x / 255);
    const cur = [cursor.x / boxW, 1 - (cursor.y + cursor.h) / boxH, (cursor.x + cursor.w) / boxW, 1 - cursor.y / boxH];
    const base = { uText: { tex: textTex }, uCursor: cur, uCursorA: a, uCursorC: rgb(CFG.cursorColor) };
    if (!CFG.glow) {                                       // text and cursor only, straight to the screen
      pass(progs.compose, null, { ...base, uSize: [canvas.width, canvas.height] });
      return;
    }
    if (!fbo) sizeTargets();
    // Separable Gaussian; one tap = σ/2. In uv the step is the same at every resolution.
    const blur = (from, via, to, sigmaCap) => {
      const tapPx = sigmaCap * cap * dpr / 2;
      pass(progs.blur, via, { uSrc: from, uStep: [tapPx / canvas.width, 0] });
      pass(progs.blur, to, { uSrc: via, uStep: [0, tapPx / canvas.height] });
    };
    const down = (from, to) => pass(progs.down, to, { uSrc: from, uTexel: [1 / from.w, 1 / from.h] });
    // Tight halo at half resolution; the wide haze at an eighth, reached by prefiltered downsampling
    // so its widely spaced taps don't alias.
    pass(progs.compose, fbo.a2, { ...base, uSize: [fbo.a2.w, fbo.a2.h] });
    blur(fbo.a2, fbo.b2, fbo.a2, CFG.glowTight[0]);
    down(fbo.a2, fbo.a4);
    down(fbo.a4, fbo.a8);
    blur(fbo.a8, fbo.b8, fbo.a8, CFG.glowWide[0]);
    pass(progs.final, null, { ...base, uSize: [canvas.width, canvas.height], uTight: fbo.a2, uWide: fbo.a8,
                              uKt: CFG.glowTight[1], uKw: CFG.glowWide[1],
                              uGlowC: CFG.glowColor.map(c => c / Math.max(...CFG.glowColor)) });
  }

  // Without WebGL: the same layout on a 2D canvas, glowing with canvas shadows.
  function render2D(a, now) {
    ctx2d.shadowColor = css(CFG.textColor);
    ctx2d.shadowBlur = CFG.glow ? CFG.glowTight[0] * 4 * cap * dpr : 0;
    const animating = drawGlyphs(ctx2d, now);
    ctx2d.globalAlpha = a;
    ctx2d.fillStyle = css(CFG.cursorColor);
    ctx2d.fillRect(cursor.x, cursor.y, cursor.w, cursor.h);
    ctx2d.globalAlpha = 1;
    ctx2d.shadowBlur = 0;
    return animating;
  }

  // ---- Frame loop ----------------------------------------------------------------------------

  let lastA = -1, contextLost = false, animating = false;   // animating: a <freakout> is in motion

  function frame(now) {
    requestAnimationFrame(frame);
    if (contextLost || !boxW) return;
    const a = cursorOpacity(now);
    if (!dirty && !animating && a === lastA) return;      // nothing changed: skip the GPU work
    if (dirty) layout();
    if (gl && (dirty || animating)) {
      animating = drawGlyphs(sctx, now);
      gl.bindTexture(gl.TEXTURE_2D, textTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    dirty = false;
    lastA = a;
    if (gl) renderGL(a); else animating = render2D(a, now);
  }

  function resize() {
    const r = panel.getBoundingClientRect(), cs = getComputedStyle(panel);
    const border = parseFloat(cs.borderTopWidth) || 0;
    const newDpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = r.width - 2 * border, h = r.height - 2 * border;
    if (w === boxW && h === boxH && newDpr === dpr && fontPx) return;
    dpr = newDpr; boxW = w; boxH = h;
    padX = parseFloat(cs.paddingLeft) || 0;
    padY = parseFloat(cs.paddingTop) || 0;
    const vw = window.innerWidth, vh = window.innerHeight;
    if (portraitQuery.matches) {
      // Fit the CFG.portraitCols × portraitRows grid to the text area. Courier Prime's advance is
      // measured per em; a hair under the exact fit so float error can't cost a column or row.
      sctx.font = `100px ${FONT_STACK}`;
      const advance = sctx.measureText('M').width / 100;
      fontPx = 0.99999 * Math.min((w - 2 * padX) / (CFG.portraitCols * advance), (h - 2 * padY) / (CFG.portraitRows * CFG.lineHeight));
    } else {
      fontPx = CFG.fontVmax * Math.min(Math.max(vw, vh), vh * CFG.maxAspect) / 100;
    }
    for (const c of [canvas, src]) { c.width = Math.max(1, Math.round(w * dpr)); c.height = Math.max(1, Math.round(h * dpr)); }
    fbo = null;
    measure();
    dirty = true;
  }

  let resizeTimer = 0;
  function scheduleResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 100);
  }

  // ---- Program runner ------------------------------------------------------------------------

  const pad = n => String(n).padStart(2, '0');

  function stamp(text, now = new Date()) {
    return text
      .replace(/MM-DD-YY/g, `${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getFullYear() % 100)}`)
      .replace(/HH:MM:SS/g, `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`)
      .replace(/HH:MM/g, `${pad(now.getHours())}:${pad(now.getMinutes())}`);
  }

  // Program-level markers, not displayed: <landing> (only as the very first characters), then
  // <tag>label</tag>; and as the very last characters <stop>, <stop make-token> or
  // <goto ref="label">.
  function readProgram(src) {
    let body = src, label = null, stop = false, makeToken = false, goto;
    const lm = /^<landing\s*\/?>/.exec(body);
    const landing = Boolean(lm);
    if (landing) body = body.slice(lm[0].length);
    const t = /^<tag>([a-z0-9_]+)<\/tag>/.exec(body);
    if (t) { label = t[1]; body = body.slice(t[0].length); }
    const end = /(?:<stop(\s+make-token)?\s*\/?>|<goto ref="([^"]*)"\s*\/?>)$/.exec(body);
    if (end) {
      if (end[2] !== undefined) goto = end[2];
      else { stop = true; makeToken = Boolean(end[1]); }
      body = body.slice(0, end.index);
    }
    return { landing, label, stop, makeToken, goto, body };
  }

  // Anything tag-shaped that isn't recognised renders as nothing. "< BACK" or "a < b" (a space
  // after the "<") isn't tag-shaped and stays literal.
  const UNKNOWN_TAG = '<\\/?[A-Za-z][^<>]*>';
  const stripTags = text => text.replace(new RegExp(UNKNOWN_TAG, 'g'), '');

  // Scans every time: the list is short, and programs may be pushed at runtime.
  function taggedIndex(label) {
    return PROGRAMS.findIndex(p => readProgram(p).label === label);
  }

  // <gosub ref="label">: paste the tagged program's body (its <landing>, <tag> and trailing
  // <stop …> stripped) into the caller's text, so its commands run inline. Recursive; a label
  // already being expanded (a cycle) or a missing ref expands to nothing.
  function expandGosubs(text, chain = [], state) {
    return text.replace(/<gosub ref="([^"]*)"\s*\/?>/g, (_, label) => {
      const i = taggedIndex(label);
      if (i < 0 || chain.includes(label) || chain.length >= 16) return '';
      return expandGosubs(readProgram(expandConditionals(PROGRAMS[i], state)).body, [...chain, label], state);
    });
  }

  // <have-token>yes<else>no</have-token>, <in-startup>yes<else>no</in-startup>: resolved when a
  // program starts, before anything else reads it. The branch for the condition's state replaces
  // the block verbatim, so it may hold any commands, even the closing <stop> or <goto>. Nests,
  // either kind in the other (innermost first); a block without exactly one <else> expands to nothing.
  // `state` overrides the live snapshot (the transcript renders as a returning visitor).
  const CONDITIONAL = /<(have-token|in-startup)\s*>((?:(?!<\/?(?:have-token|in-startup)\b)[\s\S])*?)<\/\1\s*>/;
  function expandConditionals(text, state = { 'have-token': hasToken(), 'in-startup': inStartup }) {   // one snapshot per program start
    for (let m; (m = CONDITIONAL.exec(text));) {
      const parts = m[2].split(/<else\s*\/?>/);
      if (parts.length !== 2) console.warn(`console: <${m[1]}> needs exactly one <else>`);
      text = text.slice(0, m.index) + (parts.length === 2 ? parts[state[m[1]] ? 0 : 1] : '') + text.slice(m.index + m[0].length);
    }
    return text;
  }

  // → [{ cls: true }, { text: '…', link?, back? }, { delay: ms }, { erase: n }, …]
  // A linked page (back = its label, "< BACK" or "< MENU") gets that typed line after every clear.
  function parse(text, back = '') {
    const ops = [{ cls: true }];
    const re = new RegExp(/<delay>(\d+)ms<\/delay>|<cls>|<replace(?:\s+hold="(\d+)ms")?>([\s\S]*?)<with(?:\s+hold="(\d+)ms")?>([\s\S]*?)<\/replace>|<prog ref\s*=\s*"?([^"\s>]*)"?((?:\s+(?:one-way|no-stack|bmpage\s*=\s*"?\d+(?:,\d+)*"?))*)\s*>([^<]*)<\/prog>|<a\s+([^<>]*)>([^<]*)<\/a>|<bottom-row(?:\s+delta\s*=\s*"?(-?\d+)"?)?\s*\/?>|<freakout\b([^<>]*)>([^<]*)<\/freakout>|<top-row(?:\s+delta\s*=\s*"?(-?\d+)"?)?\s*\/?>/.source
                        + '|' + UNKNOWN_TAG, 'g');
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) ops.push({ text: text.slice(last, m.index) });
      if (m[1] !== undefined) ops.push({ delay: Number(m[1]) });
      else if (m[0] === '<cls>') ops.push({ cls: true });
      else if (/^<make-token\s*\/?>$/.test(m[0])) ops.push({ makeToken: true });
      else if (/^<wait-click\s*\/?>$/.test(m[0])) ops.push({ waitClick: true });
      else if (/^<delete-token\s*\/?>$/.test(m[0])) ops.push({ deleteToken: true });
      else if (/^<set-bookmark\b/.test(m[0])) {
        const n = /\bpage\s*=\s*"?(\d+)"?/.exec(m[0]);     // <set-bookmark page=N>: no valid N drops the tag
        if (n) ops.push({ setBookmark: Number(n[1]) });
      }
      else if (/^<(start|stop)-rain\s*\/?>$/.test(m[0])) ops.push({ rain: m[0].startsWith('<start') });
      else if (/^<center\s*>$/.test(m[0])) {
        // Centre on what ends up displayed up to </center>: its text ops, less <replace>'s erased
        // old text (tags inside it run as usual).
        const end = text.indexOf('</center>', re.lastIndex);
        const inner = parse(text.slice(re.lastIndex, end < 0 ? text.length : end));
        ops.push({ center: inner.filter(op => op.text !== undefined && !op.replaceOld).map(op => op.text).join('') });
      }
      else if (/^<video-embed\b/.test(m[0])) {
        // <video-embed ref=ID t=SEC dur=SEC alt="…">: any order, quotes optional (alt needs them); t
        // (whole seconds, optional trailing "s") is the start offset; dur (seconds, decimals allowed)
        // pauses that long after t. A missing or malformed ref drops the tag. alt says what the
        // video shows, for screen readers and the transcript.
        const alt = /\balt\s*=\s*"([^"]*)"/.exec(m[0]), tag = alt ? m[0].replace(alt[0], '') : m[0];
        const ref = /\bref\s*=\s*(?:"([^"]*)"|([^\s"\/>]+))/.exec(tag), t = /\bt\s*=\s*"?(\d+)s?"?(?=[\s\/>])/.exec(tag);
        const dur = /\bdur\s*=\s*"?(\d+(?:\.\d+)?)s?"?(?=[\s\/>])/.exec(tag);
        const id = ref && (ref[1] ?? ref[2]);
        if (id && /^[A-Za-z0-9_-]+$/.test(id)) ops.push({ video: id, start: t ? Number(t[1]) : 0, dur: dur ? Number(dur[1]) : 0, alt: alt ? alt[1].trim() : '' });
      }
      else if (/^<image-embed\b/.test(m[0])) {
        // <image-embed ref="files/a.png,files/b.jpg" alt="what a shows | what b shows">: one path, or
        // several separated by commas (side by side); quotes optional (an unquoted ref keeps its
        // slashes, less a trailing one from "/>"). A missing or empty ref drops the tag. alt says
        // what the images show, for screen readers and the transcript: one description, or one per
        // image separated by |.
        const alt = /\balt\s*=\s*"([^"]*)"/.exec(m[0]), tag = alt ? m[0].replace(alt[0], '') : m[0];
        const ref = /\bref\s*=\s*(?:"([^"]*)"|([^\s">]+))/.exec(tag);
        const paths = ref ? (ref[1] ?? ref[2].replace(/\/$/, '')).split(',').map(p => p.trim()).filter(Boolean) : [];
        if (paths.length) ops.push({ images: paths, alts: alt ? alt[1].split('|').map(a => a.trim()).filter(Boolean) : [] });
      }
      else if (/^<(gold|green)-rain\s*\/?>$/.test(m[0])) ops.push({ rainColor: m[0].startsWith('<gold') ? 'gold' : 'green' });
      else if (/^<(slow|normal)-spew\s*\/?>$/.test(m[0])) ops.push({ slow: m[0].startsWith('<slow') });
      else if (/^<\/?grey\s*>$/.test(m[0])) ops.push({ gray: !m[0].startsWith('</') });
      else if (/^<\/?high\s*>$/.test(m[0])) ops.push({ high: !m[0].startsWith('</') });
      else if (m[6] !== undefined) {
        const bm = /bmpage\s*=\s*"?(\d+(?:,\d+)*)/.exec(m[7]);
        ops.push({ text: m[8], link: m[6], oneWay: /one-way/.test(m[7]), noStack: /no-stack/.test(m[7]), bmpage: bm ? bm[1].split(',').map(Number) : undefined });
      }
      else if (m[3] !== undefined) {
        // <replace>: old and new are plain text (tags stripped), so the backspace count is exact.
        // The <replace> hold runs before backspacing; the <with> hold after it, before new is typed.
        // The markers let a noDisplayDelay run drop the effect and type only the new text.
        const oldText = stripTags(m[3]), newText = stripTags(m[5]);
        if (oldText) ops.push({ text: oldText, replaceOld: true });
        ops.push({ delay: Number(m[2] || 0), replaceHold: true }, { erase: [...oldText].length });
        if (m[4]) ops.push({ delay: Number(m[4]), replaceHold: true });
        if (newText) ops.push({ text: newText });
      } else if (m[13] !== undefined) {
        // <freakout hold="…ms" fade="…ms">: either order, quotes optional, missing = 0.
        const at = { hold: 0, fade: 0 };
        for (const [, k, ms] of m[12].matchAll(/\b(hold|fade)\s*=\s*"?(\d+)ms"?/g)) at[k] = Number(ms);
        ops.push({ text: m[13], freak: { hold: at.hold, fade: at.fade } });
      } else if (m[0].startsWith('<top-row')) {
        ops.push({ row: Math.max(0, Number(m[14] || 0)) });   // delta: 0 or positive
      } else if (/^<bottom-row\s+fit\s*\/?>$/.test(m[0])) {
        // <bottom-row fit>: the block it anchors runs to the next row tag or <cls>; like <center>,
        // what's displayed of it (less <replace>'s erased old text) is what gets wrapped and counted.
        const rest = text.slice(re.lastIndex), end = rest.search(/<(?:bottom-row|top-row)\b|<cls>/);
        const inner = parse(end < 0 ? rest : rest.slice(0, end));
        ops.push({ bottomRow: 0, fit: inner.filter(op => op.text !== undefined && !op.replaceOld).map(op => op.text).join('') });
      } else if (m[0].startsWith('<bottom-row')) {
        ops.push({ bottomRow: Math.min(1, Number(m[11] || 0)) });   // delta: ≤ 0, or 1 to park the cursor
      } else if (m[9] !== undefined) {
        // <a href="…" download? target? bmpage?>text</a>: a web link; without an href it's plain text.
        // <a transcript="name.txt" download? bmpage?>text</a>: downloads generated text as name.txt.
        const at = {};
        for (const [, k, q, bare] of m[9].matchAll(/([a-z][\w-]*)(?:\s*=\s*(?:"([^"]*)"|([^\s"]+)))?/gi)) at[k.toLowerCase()] = q ?? bare ?? '';
        const bmpage = /^\d+(?:,\d+)*$/.test(at.bmpage ?? '') ? at.bmpage.split(',').map(Number) : undefined;
        ops.push(at.transcript !== undefined
          ? { text: m[10], transcript: at.transcript || 'transcript.txt', bmpage }
          : at.href !== undefined
          ? { text: m[10], href: at.href, download: at.download, newTab: at.target === '_blank', bmpage }
          : { text: m[10] });
      }
      // else: an unrecognised tag, dropped
      last = re.lastIndex;
    }
    if (last < text.length) ops.push({ text: text.slice(last) });
    return back ? ops.flatMap(op => op.cls ? [op, { text: back, back: true }, { text: '\n\n' }] : [op]) : ops;
  }

  // The "token": a presence-only flag in localStorage (works from file://, no expiry to manage).
  // Blocked storage reads as "no token" and ignores writes. Only its presence is ever tested; its
  // value just records which build wrote it: '1' is the build whose bookmark defaulted to 2, '2'
  // this one (see carryOverState()).
  const TOKEN_KEY = 'skip_long_intro';
  const TOKEN_VALUE = '2', OLD_TOKEN_VALUE = '1';
  function makeToken() { try { localStorage.setItem(TOKEN_KEY, TOKEN_VALUE); } catch (e) { /* storage blocked */ } }
  function deleteToken() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* storage blocked */ } }
  function hasToken() { try { return localStorage.getItem(TOKEN_KEY) !== null; } catch (e) { return false; } }

  // The bookmark: a number in localStorage that only goes up. Missing, unreadable or blocked reads
  // as CFG.bookmarkDefault; blocked storage ignores writes.
  const BOOKMARK_KEY = 'bookmark';
  function getBookmark() {
    let n = NaN;
    try { n = parseInt(localStorage.getItem(BOOKMARK_KEY), 10); } catch (e) { /* storage blocked */ }
    if (n === 6) n = 7;                                  // legacy: 6 meant "Hypergames next"; no page uses 6 now
    if (n === 9) n = 10;                                 // legacy: 9 meant "Tulpas done, The Red Pill next"; Tulpas done is 10 now (deep dive next), and no page uses 9
    return Number.isFinite(n) ? n : CFG.bookmarkDefault;
  }
  function setBookmark(n) {
    if (!(n > getBookmark())) return;                    // never lower it
    try { localStorage.setItem(BOOKMARK_KEY, String(n)); } catch (e) { /* storage blocked */ }
  }
  // State carried over from the previous build, at launch, before any program runs. That build's
  // bookmark defaulted to 2 and its section 1 never stored one (<set-bookmark page=2> was a no-op
  // against that default), so a visitor holding its token and no stored bookmark had been through
  // the intro and section 1: store the 2 they were shown, or they'd come back to this build's
  // default of 1 with section 2 locked again. This build writes its tokens as '2', so its own
  // visitors never match.
  function carryOverState() {
    try {
      if (localStorage.getItem(TOKEN_KEY) === OLD_TOKEN_VALUE && localStorage.getItem(BOOKMARK_KEY) === null) setBookmark(2);
    } catch (e) { /* storage blocked */ }
  }
  // A link with bmpage=y (or y1,y2,…), against the bookmark x now: 'open' when x is one of them
  // (bright: the next section), 'locked' when x is below them all (no link), otherwise 'done'
  // (light green, not bold).
  function bookmarkState(ys) {
    const x = getBookmark();
    return ys.includes(x) ? 'open' : x < Math.min(...ys) ? 'locked' : 'done';
  }

  // stop() and run() bump `gen`; a program from an older generation bails out at its next wait.
  let gen = 0, running = false, next = 0;
  let inStartup = true;         // <in-startup>: until the startup sequence ends, or launch goes straight to <landing>;
                                // <delete-token> sets it again
  let noDisplayDelay = false;   // one-shot: next program skips delays and <replace> (BACK sets it)
  let navStack = [];            // pages to go back to ({ i: program index, back: its BACK label }); empty = on the startup sequence
  let pageIndex = -1;           // the program on screen
  let pageBack = '';            // and its BACK label ('' on the base page)
  const ABORT = Symbol('abort');
  const CATCH_UP_MS = 250;      // typing more than this far behind schedule restarts the schedule

  // Resolves after `ms` of visible time: the countdown pauses while the tab is hidden, so the
  // console stops with the rain and picks up where it left off.
  let waitCount = 0;            // waits started so far; lets <goto> tell a waiting program from a spinning one
  function wait(ms, g) {
    waitCount++;
    return new Promise((resolve, reject) => {
      let left = ms, t0 = 0, timer = 0;
      const arm = () => { t0 = performance.now(); timer = setTimeout(done, left); };
      const onVisibility = () => {
        if (document.hidden) { clearTimeout(timer); left -= performance.now() - t0; }
        else arm();
      };
      const done = () => {
        document.removeEventListener('visibilitychange', onVisibility);
        if (g === gen) resolve(); else reject(ABORT);
      };
      document.addEventListener('visibilitychange', onVisibility);
      if (!document.hidden) arm();
    });
  }

  // <wait-click>: resolves on the next click anywhere on the page, which isn't consumed (a link
  // under it still works), or rejects once the program is stopped. The click that started the
  // program doesn't count.
  let clickWake = null;
  function waitClick(g) {
    waitCount++;                  // a wait like any other: a <wait-click> page ending in <goto> isn't a spinning loop
    const armedAt = performance.now();
    return new Promise((resolve, reject) => {
      clickWake = e => {
        if (e && e.timeStamp <= armedAt) return;
        clickWake = null;
        if (g === gen) resolve(); else reject(ABORT);
      };
    });
  }
  window.addEventListener('click', e => { if (clickWake) clickWake(e); });   // bubble phase: after the canvas's own handler

  async function runProgram(i, g, back = '') {
    pageIndex = i;
    pageBack = back;
    const skip = noDisplayDelay;   // no pauses, no typing gaps, no <replace> effect: the text appears at once
    const prog = readProgram(expandConditionals(PROGRAMS[i]));
    const waitsAtStart = waitCount;
    let charMs = CFG.charMs;       // <slow-spew>/<normal-spew> switch it; every program starts normal
    let gray = false, high = false;   // inside <grey>, <high>
    const ops = parse(stamp(expandGosubs(prog.body, prog.label ? [prog.label] : [])), back);
    for (const [i, op] of ops.entries()) {
      if (skip && (op.delay !== undefined || op.waitClick || op.erase !== undefined || op.replaceOld)) continue;
      if (op.cls) {
        clearScreen();
      } else if (op.bottomRow !== undefined) {
        typeChar(ROW_MARK, { kind: 'row', delta: op.bottomRow, text: op.fit });   // a directive, not typed: no wait
      } else if (op.center !== undefined) {
        typeChar(CENTER_MARK, { kind: 'center', text: op.center });   // a directive: no wait
      } else if (op.video !== undefined) {
        typeChar(MEDIA_MARK, { kind: 'video', id: op.video, start: op.start, dur: op.dur, alt: op.alt });   // a directive: no wait
      } else if (op.images) {
        typeChar(MEDIA_MARK, { kind: 'image', srcs: op.images, alts: op.alts || [] });
        // Hold what follows until the images have loaded (or failed): a caption typed before then
        // would start on the bottom rows and jump up under them once their size is known.
        if (!skip) for (let t = 0; t < CFG.imageWaitMs && op.images.some(src => !imageAspects.has(src)); t += 50) await wait(50, g);
      } else if (op.row !== undefined) {
        typeChar(ROW_MARK, { kind: 'row', row: op.row });
      } else if (op.rain !== undefined) {
        if (window.MatrixRain) op.rain ? window.MatrixRain.startRain() : window.MatrixRain.stopRain();
      } else if (op.rainColor) {
        if (window.MatrixRain) window.MatrixRain.setRainColor(op.rainColor);
      } else if (op.waitClick) {
        await waitClick(g);
      } else if (op.makeToken) {
        makeToken();
      } else if (op.deleteToken) {
        deleteToken();
        inStartup = true;         // a first visit again, so the startup sequence is on again
      } else if (op.setBookmark !== undefined) {
        setBookmark(op.setBookmark);
      } else if (op.slow !== undefined) {
        charMs = op.slow ? CFG.slowCharMs : CFG.charMs;
      } else if (op.gray !== undefined) {
        gray = op.gray;
      } else if (op.high !== undefined) {
        high = op.high;
      } else if (op.delay !== undefined) {
        await wait(op.delay, g);
      } else if (op.erase !== undefined) {
        // Backspace one peck at a time: the first as the hold ends, then eraseMin–eraseMax ms apart.
        setTyping(true);
        for (let k = 0; k < op.erase; k++) {
          if (k > 0) await wait(CFG.eraseMinMs + Math.random() * (CFG.eraseMaxMs - CFG.eraseMinMs), g);
          else if (g !== gen) throw ABORT;
          deleteChar();
        }
        setTyping(false);
      } else {
        // One link object per occurrence, shared by its characters (hover highlights just this one).
        // A bmpage link past the bookmark is no link at all, just grey text.
        const bm = op.bmpage !== undefined ? bookmarkState(op.bmpage) : 'open';
        let attr = op.back ? { kind: 'back' }
          : bm === 'locked' ? null
          : op.link === 'back' ? { kind: 'back', inline: true }       // <prog ref=back>: < BACK, styled as a link
          : op.link === 'next' ? (pageIndex + 1 < PROGRAMS.length      // <prog ref=next>: the program after this one
            ? { kind: 'prog', index: pageIndex + 1, oneWay: op.oneWay, noStack: op.noStack } : { kind: 'broken', ref: 'next' })
          : op.link !== undefined ? { kind: taggedIndex(op.link) >= 0 ? 'prog' : 'broken', ref: op.link, oneWay: op.oneWay, noStack: op.noStack }
          : op.transcript !== undefined ? { kind: 'url', transcript: op.transcript }
          : op.href !== undefined ? { kind: 'url', href: op.href, download: op.download, newTab: op.newTab }
          : op.freak ? { kind: 'freak', ...op.freak, t0: Infinity, seedX: randomSeed(), seedY: randomSeed() } : null;
        if (attr && bm === 'done') attr.done = true;
        if ((gray || bm === 'locked') && !op.back) {      // < BACK after a <cls> stays green
          if (attr) attr.gray = true; else attr = GRAY;
        }
        const linkHigh = attr && (attr.kind === 'prog' || attr.kind === 'url' || attr.inline) && !gray && !attr.done;   // links are <high>, unless in <grey> or done
        if ((high || linkHigh) && !op.back) {
          if (attr) attr.high = true; else attr = HIGH;
        }
        if (skip) {
          for (const ch of op.text) typeChar(ch, attr);
          if (op.freak) attr.t0 = -Infinity;              // the final state: full freakout, faded away
          continue;
        }
        setTyping(true);                                  // steady while typing, heartbeat when idle
        // Type to a schedule, not a fixed sleep per character: timers always fire a little late,
        // and that lateness would add up. Sleep only when ahead; when behind, type straight away.
        let due = performance.now(), typed = 0;
        const ahead = wordAhead(ops, i + 1);              // where this op's last word goes on
        try {
          for (const ch of op.text) {                     // by code point; typed counts UTF-16 units for slicing
            due += charMs * (1 + CFG.jitter * (2 * Math.random() - 1));
            const now = performance.now();
            if (now - due > CATCH_UP_MS) due = now;       // after a stall (hidden tab), resume rather than burst
            if (due > now) await wait(due - now, g);
            else if (g !== gen) throw ABORT;
            typed += ch.length;
            pendingText = op.text.slice(typed) + ahead;   // layout()'s lookahead: what's still to come
            typeChar(ch, attr);
          }
        } finally {
          // Through any pause or style change before the next op, until it takes over. Unless a newer
          // program owns it by now (stop() cleared ours).
          if (g === gen) pendingText = ahead;
        }
        if (op.freak) { attr.t0 = performance.now(); dirty = true; }   // its hold starts once it's all there
        setTyping(false);
      }
    }
    if (skip) noDisplayDelay = false;                     // one-shot: only once the program is done
    if (prog.makeToken) makeToken();                    // <stop make-token>: only on a completed run
    if (prog.goto !== undefined) return scheduleGoto(prog.goto, g, waitCount === waitsAtStart);
    if (prog.stop) return 'stop';
  }

  // The text the ops from ops[j] on will type before the word in progress ends: up to the first
  // space or \n, through pauses and style changes (<delay>, <high>, links, …), and stopping at
  // anything that moves the write head (<cls>, row tags, <center>, embeds, <replace>'s backspacing).
  function wordAhead(ops, j) {
    let s = '';
    for (; j < ops.length; j++) {
      const op = ops[j];
      if (op.cls || op.erase !== undefined || op.bottomRow !== undefined || op.row !== undefined
          || op.center !== undefined || op.video !== undefined || op.images) break;
      if (op.text === undefined) continue;
      const end = op.text.search(/[ \n]/);
      if (end >= 0) return s + op.text.slice(0, end);
      s += op.text;
    }
    return s;
  }

  // <goto ref="label"> at the end of a completed program: jump like a one-way link (stack cleared,
  // the target becomes the base page). Deferred so the finishing loop exits first, and dropped if
  // anything else started meanwhile. A broken ref stops like <stop>. A cycle of programs that
  // finish without waiting at all is cut off after GOTO_SPIN_LIMIT jumps.
  const GOTO_SPIN_LIMIT = 32;
  let gotoSpins = 0;
  function scheduleGoto(label, g, finishedWithoutWaiting) {
    const i = taggedIndex(label);
    if (i < 0) return 'stop';
    gotoSpins = finishedWithoutWaiting ? gotoSpins + 1 : 0;
    if (gotoSpins > GOTO_SPIN_LIMIT) {
      console.warn(`console: <goto> loop without any waits stopped at "${label}"`);
      gotoSpins = 0;
      return 'stop';
    }
    setTimeout(() => { if (gen === g) run(i); }, 0);
    return 'goto';
  }

  const randomSeed = () => Math.floor(Math.random() * 0x40000000);

  // The one place to change program order (e.g. random cycling later). -1 = no more programs.
  function nextProgram() {
    return next < PROGRAMS.length ? next++ : -1;
  }

  // Runs the remaining programs once, stopping early after a program that ends with <stop>; the
  // console stays as the last program left it.
  async function loop(g) {
    try {
      let r;
      for (let i; (i = nextProgram()) >= 0;) {
        r = await runProgram(i, g);
        if (r === 'goto' || r === 'stop') break;          // 'stop': a broken goto, or the program's <stop>
      }
      if (r !== 'goto') inStartup = false;                // the startup sequence is over (<goto> carries it on)
      if (g === gen) running = false;                     // a goto may already have started a newer loop
    } catch (e) {
      if (e !== ABORT) throw e;
    }
  }

  function start() {
    if (running) return;
    running = true;
    loop(++gen);
  }

  function stop() {
    running = false;
    gen++;
    if (clickWake) clickWake();   // a program waiting on <wait-click> is done for too
    pendingText = '';             // the program typing it is done for; it only notices at its next wait
    dirty = true;
    setTyping(false);
  }

  // Run program n now, then the ones after it.
  function run(n) {
    navStack = [];
    stop();
    next = n;
    start();
  }

  // ---- Pages ---------------------------------------------------------------------------------

  // A linked page runs on its own: it doesn't carry on into the programs after it. `back` is the
  // label of its BACK link.
  const BACK_LABEL = '< BACK', MENU_LABEL = '< MENU';
  function showPage(i, back) {
    stop();
    running = true;
    const g = ++gen;
    runProgram(i, g, back).then(() => { if (g === gen) running = false; }, e => { if (e !== ABORT) throw e; });
  }

  // A one-way link has no < BACK: it clears the stack and makes the program the base page, as run() does.
  // A no-stack link replaces the current page instead of stacking on it, so BACK skips that page;
  // replacing the base page makes the target the new base page, which is just a one-way link.
  // A page reached by a no-stack link labels its BACK "< MENU" (it skips the pages in between).
  function navigate(label, opts) { goTo(taggedIndex(label), opts); }
  function goTo(i, { oneWay = false, noStack = false } = {}) {
    if (i < 0) return;                                    // broken link: no-op
    if (oneWay || (noStack && !navStack.length)) { run(i); return; }
    if (!noStack) navStack.push({ i: pageIndex, back: pageBack });
    showPage(i, noStack ? MENU_LABEL : BACK_LABEL);
  }

  // Re-render the previous page instantly. Back on the startup sequence's page, the sequence then
  // carries on after it, unless that program ends with <stop>.
  function back() {
    if (!navStack.length) return;
    const { i, back: label } = navStack.pop();
    noDisplayDelay = true;
    if (navStack.length) showPage(i, label);
    else { stop(); next = i; start(); }
  }

  let hoverLink = null;

  function setHover(link) {
    if (link === hoverLink) return;
    if ((link && link.kind === 'back') || (hoverLink && hoverLink.kind === 'back')) dirty = true;   // underline on hover
    hoverLink = link;
    canvas.style.cursor = link && link.kind !== 'broken' ? 'pointer' : '';
    canvas.title = link && link.kind === 'url' ? link.transcript ?? link.href : '';     // native tooltip shows the URL (or file name)
  }

  // The text a <a transcript="…"> link downloads, and that tools/build-text.js publishes as
  // transcript.txt and as the hidden text copy in index.html: Markdown-flavoured plain text that a
  // person, a screen reader or an AI summarizer can take in at one go. In order:
  //   # the welcome screen's first line (the site's name and tagline);
  //   the program tagged transcript_head (what this text is; tools/build-text.js also uses its
  //   first paragraph as the page's description tag);
  //   ## the program tagged execsum, then the one tagged transcript_terms;
  //   ## each section the welcome screen links to, in menu order, except that any whose link text
  //   says "optional" goes last; ### each of its screens that opens with a wholly highlighted line.
  // Screens render for a returning visitor (have-token true, in-startup false; the bookmark
  // doesn't matter, as a gated link is still its text) without touching the real state. A section
  // runs from its first program through PROGRAMS until a screen links to welcome, has no
  // <prog ref=next>, or the next program starts another section. A side page (a screen's plain
  // link to a tag, as in <prog ref="tag">: the reader comes BACK from it) follows the paragraph
  // that links to it. Anything from a <bottom-row> on (the footer) is left out; so are nav links
  // (next, back, welcome) labelled CONTINUE, BACK, MENU or MAIN MENU (NAV_LABEL): one worded as
  // part of a sentence ("You take the RED PILL and…") keeps its text. <high> text comes out
  // **bold**, an <image-embed> as [Picture: its alt], a <video-embed> as [Video: its alt and
  // YouTube URL], an <a href> as its text plus the URL.
  // Nothing here may touch the page: tools/build-text.js runs these functions in Node.
  const TRANSCRIPT_STATE = { 'have-token': true, 'in-startup': false };
  const NAV_LABEL = /^\s*(?:CONTINUE|BACK|MENU|MAIN MENU)\s*$/i;

  // → { screens: ['…', …] (one per clear), links: [{ label, text, stacks }] (prog refs;
  //   stacks: a plain link, the kind the reader comes BACK from), hasNext }
  function screenTranscript(i) {
    const prog = readProgram(expandConditionals(PROGRAMS[i], TRANSCRIPT_STATE));
    const body = stamp(expandGosubs(prog.body, prog.label ? [prog.label] : [], TRANSCRIPT_STATE))
      .replace(/<\/center>(?!\n)/g, '</center>\n');      // back-to-back captions on their own lines
    const screens = [''], links = [];
    let hasNext = false, footer = false, high = false, held = '';   // held: the text of the open <high>
    const emit = s => { screens[screens.length - 1] += s; };
    const put = s => { if (high) held += s; else emit(s); };
    // A highlighted run in bold: the markers tight against its words, never across a line break.
    const bold = s => s.split(/(\n+)/).map(seg => seg.trim() ? seg.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3') : seg).join('');
    const setHigh = on => { if (on === high) return; if (!on) { emit(bold(held)); held = ''; } high = on; };
    for (const op of parse(body).slice(1)) {             // parse's leading clear is the screen itself
      if (op.cls) { setHigh(false); screens.push(''); footer = false; }
      else if (op.row !== undefined) footer = false;
      else if (op.bottomRow !== undefined) { setHigh(false); footer = true; }
      else if (footer) continue;
      else if (op.high !== undefined) setHigh(op.high);
      else if (op.images) put(`\n[Picture${op.alts && op.alts.length ? ': ' + op.alts.join(' ') : ''}]\n`);
      else if (op.video !== undefined) put(`\n[Video: ${op.alt ? op.alt + ' ' : ''}https://www.youtube.com/watch?v=${op.video}${op.start ? `&t=${op.start}s` : ''}]\n`);
      else if (op.link !== undefined) {
        if (op.link === 'next') hasNext = true;
        else if (op.link !== 'back') links.push({ label: op.link, text: op.text, stacks: !op.oneWay && !op.noStack });
        if (!['next', 'back', 'welcome'].includes(op.link) || !NAV_LABEL.test(op.text)) put(op.text);
      }
      else if (op.href !== undefined) put(`${op.text} (${op.href})`);
      else if (op.text !== undefined && !op.replaceOld) put(op.text);
    }
    setHigh(false);
    const tidy = s => s.replace(/\u00A0/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    return { screens: screens.map(tidy).filter(Boolean), links, hasNext };
  }

  // A screen that opens with a wholly highlighted line gets it as a heading of that level (a
  // parenthesis after it on that line, such as a read time, is dropped).
  function transcriptTitled(screen, level) {
    const m = /^\*\*([^\n*]+)\*\*(?: \([^)\n]*\))?\n\n/.exec(screen);
    return m ? `${'#'.repeat(level)} ${m[1]}\n\n${screen.slice(m[0].length)}` : screen;
  }

  function transcriptText() {
    const page = tag => { const i = taggedIndex(tag); return i < 0 ? [] : screenTranscript(i).screens; };
    const welcome = screenTranscript(taggedIndex('welcome'));
    const menu = welcome.links.map(l => ({ text: l.text, i: taggedIndex(l.label) })).filter(l => l.i >= 0);
    const starts = menu.map(l => l.i);
    const optional = l => /\boptional\b/i.test(l.text);
    const same = (a, b) => a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');
    // A side page (a screen's plain link to a tag that isn't a menu section: the reader comes BACK
    // from it) goes right after the paragraph that links to it.
    const withSidePages = s => {
      const screens = s.screens.slice();
      for (const x of s.links) {
        const j = x.stacks && screens.length ? taggedIndex(x.label) : -1;
        const side = j < 0 || starts.includes(j) ? [] : screenTranscript(j).screens;
        if (!side.length) continue;
        const words = x.text.replace(/\u00A0/g, ' ').trim(), found = screens.findIndex(t => t.includes(words));
        const n = found < 0 ? screens.length - 1 : found, t = screens[n];
        const end = found < 0 ? -1 : t.indexOf('\n\n', t.indexOf(words));
        screens[n] = end < 0 ? [t, ...side].join('\n\n') : [t.slice(0, end), ...side, t.slice(end + 2)].join('\n\n');
      }
      return screens;
    };
    const parts = [`# ${(welcome.screens[0] || '').split('\n')[0]}`, ...page('transcript_head'),
      ...page('execsum').map(s => transcriptTitled(s, 2)), ...page('transcript_terms').map(s => transcriptTitled(s, 2))];
    for (const l of [...menu.filter(l => !optional(l)), ...menu.filter(optional)]) {
      parts.push(`## ${l.text}`);
      let first = true;
      for (let i = l.i; i < PROGRAMS.length; i++) {
        const s = screenTranscript(i);
        for (const screen of withSidePages(s)) {
          const t = transcriptTitled(screen, 3), m = /^### ([^\n]+)\n\n/.exec(t);
          parts.push(first && m && same(m[1], l.text) ? t.slice(m[0].length) : t);   // not the section's title twice
          first = false;
        }
        if (s.links.some(x => x.label === 'welcome') || !s.hasNext || starts.includes(i + 1)) break;
      }
    }
    return parts.filter(Boolean).join('\n\n') + '\n';
  }

  // Save a blob as a file through a temporary anchor: a blob URL is same-origin, so the browser
  // honours the download name (from file:// too).
  function saveBlob(blob, name) {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
  }

  // Follow an <a> link through a real, temporary anchor, so the browser applies its own URL
  // resolution and download rules. Called from the visitor's click, which counts as user
  // activation for new tabs and downloads. A transcript link saves transcriptText(). The browser
  // ignores download on a cross-origin URL (and just opens it), so such a link is fetched and
  // saved as a blob instead; if the fetch fails (no CORS, offline, file://) the link opens.
  function followUrl(link, newTab) {
    if (link.transcript !== undefined) {
      saveBlob(new Blob([transcriptText()], { type: 'text/plain;charset=utf-8' }), link.transcript);
      return;
    }
    let url;
    try { url = new URL(link.href, document.baseURI); } catch (e) { return; }
    if (url.protocol === 'javascript:' || url.protocol === 'vbscript:') return;
    if (link.download !== undefined && url.origin !== location.origin) {
      const name = link.download || decodeURIComponent(url.pathname.split('/').pop()) || 'download';
      fetch(url)
        .then(res => { if (!res.ok) throw new Error(res.status); return res.blob(); })
        .then(blob => saveBlob(blob, name))
        .catch(() => followUrl({ href: link.href }, false));
      return;
    }
    const a = document.createElement('a');
    a.href = link.href;
    if (link.download !== undefined) a.download = link.download;
    else if (newTab || link.newTab) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function linkAt(e) {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const hit = linkRects.find(l => x >= l.x && x < l.x + l.w && y >= l.top && y < l.top + l.h);
    return hit ? hit.attr : null;
  }

  canvas.addEventListener('pointermove', e => setHover(linkAt(e)));
  canvas.addEventListener('pointerleave', () => setHover(null));
  canvas.addEventListener('click', e => {
    const link = linkAt(e);
    if (link && link.kind === 'prog') goTo(link.index ?? taggedIndex(link.ref), { oneWay: link.oneWay, noStack: link.noStack });
    else if (link && link.kind === 'back') back();
    else if (link && link.kind === 'url') followUrl(link, e.ctrlKey || e.metaKey);
  });
  canvas.addEventListener('auxclick', e => {                // middle-click: a web link in a new tab
    const link = e.button === 1 ? linkAt(e) : null;
    if (link && link.kind === 'url') followUrl(link, true);
  });

  // Full-screen toggle (index.html #size-toggle): the panel fills the window or goes back to its
  // normal size. A class change fires no window resize, so lay out at once.
  const sizeToggle = document.getElementById('size-toggle');
  sizeToggle.addEventListener('click', () => {
    const full = panel.classList.toggle('full');
    sizeToggle.setAttribute('aria-pressed', String(full));
    sizeToggle.setAttribute('aria-label', full ? 'Normal size' : 'Full screen');
    resize();
  });

  // Re-measure and redraw, e.g. after changing CFG.
  function refresh() {
    fontPx = 0;
    resize();
  }

  // ---- Start-up ------------------------------------------------------------------------------

  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); contextLost = true; });
  canvas.addEventListener('webglcontextrestored', () => { initGL(); contextLost = false; dirty = true; });
  try {
    if (!initGL()) ctx2d = canvas.getContext('2d');
  } catch (e) {
    console.warn('console: WebGL unavailable, using 2D glow', e);
    gl = null;
    ctx2d = canvas.getContext('2d');
  }

  window.addEventListener('resize', scheduleResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleResize);
  // Canvas text needs the faces loaded (bold: <high>).
  Promise.all([document.fonts.load("16px 'Courier Prime'"), document.fonts.load("bold 16px 'Courier Prime'")]).then(refresh);

  window.MatrixConsole = {
    start, stop, run, refresh, navigate, back, makeToken, hasToken, deleteToken, getBookmark, setBookmark, transcriptText, programs: PROGRAMS, CFG,
    get navDepth() { return navStack.length; },
    get inStartup() { return inStartup; },
    get noDisplayDelay() { return noDisplayDelay; },
    set noDisplayDelay(on) { noDisplayDelay = Boolean(on); },
  };

  resize();
  requestAnimationFrame(frame);

  // Launch: a returning visitor (flag set, exactly one <landing> program) starts on the landing
  // program. Otherwise the flag is cleared and the sequence starts at the program tagged start
  // (program 0 if there's none). (Rain starts only from a program's <start-rain>.)
  carryOverState();
  const landings = PROGRAMS.filter(p => readProgram(p).landing);
  if (landings.length !== 1) deleteToken();
  if (hasToken()) { next = PROGRAMS.indexOf(landings[0]); inStartup = false; }
  else {
    next = taggedIndex('start');
    if (next < 0) { console.warn('console: no program tagged start; starting at program 0'); next = 0; }
  }
  start();
})();
