/*
  SnapDojo terminal mode for Snap!
  ---------------------------------
  Loaded by embed.html after Snap!'s sources and before the IDE is created.

  * Always registers the "Terminal" primitives (print, write, input, clear) so
    terminal projects load in any mode. Outside terminal mode `print` falls back
    to a speech bubble.
  * In terminal mode (embed.html?mode=terminal) it hides the stage, sprite corral
    and game-engine blocks (motion, looks, sound, pen, clones…), overlays a text
    console where the stage used to be, routes "ask and wait" to the console and
    shows a live, read-only Python-style translation of the scripts.
*/
(function () {
  'use strict';

  const MODE = (m => (['terminal', 'logo'].includes(m) ? m : 'game'))(new URLSearchParams(location.search).get('mode'));
  const CAT = MODE === 'logo' ? 'Logo' : 'Terminal';
  const CAT_COLOR = MODE === 'logo' ? new Color(46, 116, 190) : new Color(154, 47, 204);
  const MODE_CATS = ['Terminal', 'Logo'];

  // ------------------------------------------------------------------
  // primitives
  // ------------------------------------------------------------------
  const PRIMS = {
    termPrint: { type: 'command', category: CAT, spec: 'print %mult%s', defaults: [['Hello, world!']] },
    termWrite: { type: 'command', category: CAT, spec: 'write %s', defaults: ['Hello '] },
    termInput: { type: 'reporter', category: CAT, spec: 'input %s', defaults: ['What is your name? '] },
    termClear: { type: 'command', category: CAT, spec: MODE === 'logo' ? 'clear text' : 'clear terminal' },
    logoHome: { type: 'command', category: CAT, spec: 'home' },
    logoClearScreen: { type: 'command', category: CAT, spec: 'clear screen' },
  };
  const PALETTE = MODE === 'logo'
    ? ['logoHome', 'logoClearScreen', '-', 'termPrint', 'termWrite', 'termInput', 'termClear']
    : ['termPrint', 'termWrite', '-', 'termInput', 'doAsk', 'getLastAnswer', '-', 'termClear'];

  const origPrimitiveBlocks = SpriteMorph.prototype.primitiveBlocks;
  SpriteMorph.prototype.primitiveBlocks = function () {
    const blocks = origPrimitiveBlocks.call(this);
    for (const [sel, info] of Object.entries(PRIMS)) blocks[sel] = Object.assign({}, info);
    return blocks;
  };
  if (SpriteMorph.prototype.blocks) { // only populated once the IDE initializes
    for (const [sel, info] of Object.entries(PRIMS)) SpriteMorph.prototype.blocks[sel] = Object.assign({}, info);
  }

  // palette for the Terminal category
  [SpriteMorph, StageMorph].forEach(Klass => {
    const orig = Klass.prototype.blockTemplates;
    Klass.prototype.blockTemplates = function (category = 'motion', all = false) {
      if (category !== CAT) return orig.call(this, category, all);
      return PALETTE.map(sel => {
        if (sel === '-') return '-';
        if (StageMorph.prototype.hiddenPrimitives[sel] && !all) return null;
        const b = SpriteMorph.prototype.blockForSelector(sel, true);
        b.isDraggable = false;
        b.isTemplate = true;
        return b;
      }).filter(Boolean);
    };
  });

  // value -> text, Python flavoured
  function toText(v, nested) {
    if (v instanceof List) return '[' + v.itemsArray().map(x => toText(x, true)).join(', ') + ']';
    if (v === true) return 'True';
    if (v === false) return 'False';
    if (v === null || v === undefined) return nested ? 'None' : '';
    if (typeof v === 'string') return nested ? JSON.stringify(v) : v;
    if (typeof v === 'number') return String(v);
    if (v instanceof Context) return '<function>';
    if (v instanceof SpriteMorph || v instanceof StageMorph) return `<${v.name || 'object'}>`;
    if (v instanceof Costume) return '<costume>';
    if (v instanceof Sound) return '<sound>';
    return String(v);
  }

  function fallbackSay(proc, text) {
    const rcvr = proc.blockReceiver();
    if (rcvr && rcvr.bubble) rcvr.bubble(text);
  }

  // Logo prints lists without their outer brackets: PRINT [a [b c]] -> a [b c]
  function logoText(v, nested) {
    if (v instanceof List) {
      const inner = v.itemsArray().map(x => logoText(x, true)).join(' ');
      return nested ? `[${inner}]` : inner;
    }
    if (v === true) return 'true';
    if (v === false) return 'false';
    return toText(v);
  }

  Process.prototype.termPrint = function (values) {
    const fmt = MODE === 'logo' ? v => logoText(v) : v => toText(v);
    const text = (values instanceof List ? values.itemsArray() : [values]).map(fmt).join(' ');
    if (Term.active) Term.write(text + '\n'); else fallbackSay(this, text);
  };
  Process.prototype.termWrite = function (value) {
    if (Term.active) Term.write(toText(value)); else fallbackSay(this, toText(value));
  };
  Process.prototype.termClear = function () { if (Term.active) Term.clear(); };

  // Logo turtle helpers: HOME = centre, pointing up; CS = home + erase drawing
  Process.prototype.logoHome = function () {
    const rcvr = this.blockReceiver();
    if (!(rcvr instanceof SpriteMorph)) return;
    rcvr.gotoXY(0, 0);
    rcvr.setHeading(0);
  };
  Process.prototype.logoClearScreen = function () {
    const rcvr = this.blockReceiver();
    if (!(rcvr instanceof SpriteMorph)) return;
    const down = rcvr.isDown;
    rcvr.isDown = false;
    rcvr.gotoXY(0, 0);
    rcvr.setHeading(0);
    rcvr.isDown = down;
    rcvr.parentThatIsA(StageMorph).clearPenTrails();
  };

  // asynchronous line input, same yielding pattern Snap! uses for "url"
  function awaitLine(proc, prompt) {
    if (!proc.termRequest) {
      proc.termRequest = Term.requestInput(prompt, proc);
    } else if (proc.termRequest.done) {
      const value = proc.termRequest.value;
      proc.termRequest = null;
      return { value };
    }
    proc.pushContext('doYield');
    proc.pushContext();
    return null;
  }

  Process.prototype.termInput = function (prompt) {
    if (!Term.active) {
      // outside terminal mode behave like "ask and wait" + "answer"
      throw new Error('"input" only works in terminal or Logo mode — use "ask and wait" instead');
    }
    const r = awaitLine(this, toText(prompt));
    return r ? r.value : undefined;
  };

  const origAsk = Process.prototype.doAsk;
  Process.prototype.doAsk = function (data) {
    if (!Term.active || MODE !== 'terminal') return origAsk.call(this, data);
    if (this.readyToTerminate) return;
    const stage = this.homeContext.receiver.parentThatIsA(StageMorph);
    const prompt = data instanceof List ? data.itemsArray().map(x => toText(x)).join(' / ') + ' ' : toText(data);
    const r = awaitLine(this, prompt && !/\s$/.test(prompt) ? prompt + ' ' : prompt);
    if (r) { stage.lastAnswer = r.value; return null; }
  };

  // errors are echoed to the terminal (like a traceback)
  const origThrow = Process.prototype.throwError;
  Process.prototype.throwError = function (error, element) {
    if (Term.active) {
      const where = this.topBlock && this.topBlock.selector ? describeBlock(this.topBlock) : '';
      Term.write(`Error: ${localize(error.message).replace(/\s*\n\s*/g, ' ')}${where ? `  (in script “${where}”)` : ''}\n`, 'err');
    }
    return origThrow.call(this, error, element);
  };
  Process.prototype.handleError = Process.prototype.throwError;

  function describeBlock(block) {
    try {
      return (block.abstractBlockSpec ? block.abstractBlockSpec() : block.selector)
        .replace(/\$greenflag/g, '⚑').replace(/\$\w+/g, '').replace(/%\w+/g, '…').replace(/\s+/g, ' ').trim();
    }
    catch (_) { return block.selector; }
  }

  // ------------------------------------------------------------------
  // which blocks are hidden in terminal mode
  // ------------------------------------------------------------------
  const KEEP_SENSING = new Set(['doAsk', 'reportLastAnswer', 'getLastAnswer', 'doResetTimer', 'reportTimer', 'getTimer',
    'reportDate', 'reportStackSize', 'reportFrameCount', 'reportYieldCount', 'reportThreadCount', 'reportURL',
    'doSetGlobalFlag', 'reportGlobalFlag']);
  const HIDE_OTHER = new Set(['receiveKey', 'receiveInteraction', 'doTellTo', 'reportAskFor', 'receiveOnClone',
    'createClone', 'newClone', 'removeClone', 'doSwitchToScene', 'receiveUserEdit', 'receiveSlotEvent', 'doSetSlot',
    'doShowVar', 'doHideVar', 'doDeleteAttr', 'doShowTable', 'doPauseAll', 'receiveConditionEvent']);
  const LOGO_KEEP = new Set([
    // motion
    'forward', 'turn', 'turnLeft', 'setHeading', 'gotoXY', 'setXPosition', 'setYPosition', 'changeXPosition',
    'changeYPosition', 'xPosition', 'yPosition', 'direction', 'getPosition',
    // pen
    'clear', 'down', 'up', 'getPenDown', 'setColor', 'setPenColorDimension', 'changePenColorDimension',
    'getPenAttribute', 'setSize', 'changeSize', 'floodFill', 'write',
    // looks
    'show', 'hide', 'reportShown',
    // sensing (on top of KEEP_SENSING)
    'reportMouseX', 'reportMouseY', 'reportMouseDown', 'reportKeyPressed',
  ]);
  function hiddenSelectorsFor(mode) {
    return Object.keys(SpriteMorph.prototype.blocks).filter(sel => {
      const info = SpriteMorph.prototype.blocks[sel];
      if (!info || PRIMS[sel]) return false;
      if (mode === 'logo') {
        if (LOGO_KEEP.has(sel)) return false;
        if (['motion', 'looks', 'sound', 'pen'].includes(info.category)) return true;
        if (info.category === 'sensing') return !KEEP_SENSING.has(sel);
        return HIDE_OTHER.has(sel) && sel !== 'receiveKey' && sel !== 'doShowVar' && sel !== 'doHideVar';
      }
      if (['motion', 'looks', 'sound', 'pen'].includes(info.category)) return true;
      if (info.category === 'sensing') return !KEEP_SENSING.has(sel);
      return HIDE_OTHER.has(sel);
    });
  }
  const terminalHiddenSelectors = () => hiddenSelectorsFor(MODE);
  const allModeHiddenSelectors = () => [...new Set([...hiddenSelectorsFor('terminal'), ...hiddenSelectorsFor('logo')])];

  // ------------------------------------------------------------------
  // terminal UI
  // ------------------------------------------------------------------
  // SnapDojo look (tokens from styles.css): white toolbar with chunky buttons and pill tabs,
  // a deep plum "screen" for program output and code, light cards for tests.
  const CSS = `
  #sd-term { --ink: #24132e; --muted: #675a6e; --line: #e4d9ea; --tint: #f2f2f2; --ground: #f2f2f2; --brand: #c04bf2;
    --brand-ink: #6d1a93; --good: #70f63f; --good-ink: #2b7a12; --bad: #d53f88; --bad-ink: #a82567; --warn: #7fbcf9;
    --screen: #24132e; --screen-2: #331d40; --screen-line: #4a2d5a; --screen-ink: #ffffff; --screen-muted: #7fbcf9;
    --accent: #c04bf2; --accent-ink: #8a24b8;
    --mono: ui-monospace, "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace;
    position: absolute; display: flex; flex-direction: column; background: var(--screen); color: var(--screen-ink);
    font: 14px/1.5 var(--mono); overflow: hidden; z-index: 5; }
  #sd-term button { font: 800 13px "Cabin", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; border: 0; border-radius: 10px; padding: 6px 10px;
    cursor: pointer; white-space: nowrap; background: var(--accent); color: var(--ink); box-shadow: 0 3px 0 var(--accent-ink);
    transition: transform .05s, filter .15s; }
  #sd-term button:hover { filter: brightness(1.06); }
  #sd-term button:active { transform: translateY(2px); box-shadow: 0 1px 0 var(--accent-ink); }
  #sd-term button:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
  #sd-term button:disabled { opacity: .5; cursor: default; transform: none; }
  #sd-term button.run { background: var(--good); color: var(--ink); box-shadow: 0 3px 0 var(--screen); }
  #sd-term button.stop { background: var(--bad); color: white; box-shadow: 0 3px 0 var(--bad-ink); }
  #sd-term button.ghost { background: white; color: var(--ink); box-shadow: inset 0 0 0 2px var(--line); }
  #sd-term button.ghost:hover { background: #faf5fd; filter: none; }
  #sd-term button.ghost:active { transform: translateY(1px); }
  #sd-term .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 8px 10px; background: white;
    border-bottom: 1px solid var(--line); color: var(--ink); font-family: "Cabin", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  #sd-term .bar .grow { flex: 1; }
  #sd-term .seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 12px; background: var(--tint); }
  #sd-term .seg button { background: transparent; color: var(--muted); box-shadow: none; padding: 5px 9px; border-radius: 9px; }
  #sd-term .seg button:hover { color: var(--ink); filter: none; }
  #sd-term .seg button:active { transform: none; }
  #sd-term .seg button.on { background: white; color: var(--ink); box-shadow: 0 1px 3px rgba(36, 19, 46, .12); }
  #sd-term .bar button.turbo.on { background: var(--warn); color: var(--ink); box-shadow: 0 3px 0 #6b5a12; }
  #sd-term .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--line); margin: 0 2px; flex: none; }
  #sd-term .dot.running { background: var(--good); box-shadow: 0 0 0 4px rgba(192, 75, 242, .18); }
  #sd-term .pane { flex: 1; overflow: auto; padding: 12px 14px; white-space: pre-wrap; word-break: break-word; }
  #sd-term .out span.err { color: #ff8fc0; }
  #sd-term .out span.sys { color: var(--screen-muted); font-style: italic; }
  #sd-term .out span.echo { color: #fff2c1; }
  #sd-term .inline-input { display: inline; background: transparent; border: 0; outline: 0; color: #fff2c1; font: inherit;
    width: 60%; min-width: 120px; padding: 0; caret-color: #70f63f; }
  #sd-term .code { color: var(--screen-ink); tab-size: 4; }
  #sd-term .code .kw { color: #fff2c1; font-weight: 700; } #sd-term .code .str { color: #70f63f; } #sd-term .code .num { color: #fff2c1; }
  #sd-term .code .com { color: var(--screen-muted); font-style: italic; } #sd-term .code .fn { color: #e6c4f7; } #sd-term .code .dec { color: #fff2c1; }
  #sd-term .hint { color: var(--screen-muted); }
  #sd-term .cmd { display: flex; gap: 8px; align-items: flex-end; padding: 8px 10px; border-top: 1px solid var(--line); background: white; }
  #sd-term .cmd .q { color: var(--brand); font: 900 16px var(--mono); padding-bottom: 7px; }
  #sd-term .cmd textarea { flex: 1; resize: none; background: white; color: var(--ink); border: 2px solid var(--line); border-radius: 10px;
    font: 14px/1.4 var(--mono); padding: 5px 9px; height: 2.4em; max-height: 10em; outline: none; overflow: auto; }
  #sd-term .cmd textarea:focus { border-color: var(--brand); }
  #sd-term .tests { white-space: normal; background: var(--ground); color: var(--ink); font: 14px/1.45 "Cabin", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  #sd-term .tests-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
  #sd-term .tests .summary { font-weight: 900; }
  #sd-term .tests .summary.all { color: var(--good-ink); } #sd-term .tests .summary.some { color: #6b5a12; }
  #sd-term .tests .note { color: var(--muted); font-size: 13px; margin: 0 0 12px; }
  #sd-term .tests .note code { font-family: var(--mono); font-size: 12.5px; }
  #sd-term .tcase { background: white; border: 2px solid transparent; border-radius: 14px; margin-bottom: 10px; overflow: hidden;
    box-shadow: 0 2px 0 rgba(36, 19, 46, .06), 0 8px 24px rgba(36, 19, 46, .06); }
  #sd-term .tcase.pass { border-color: var(--good); } #sd-term .tcase.fail { border-color: var(--bad); }
  #sd-term .tcase .th { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
  #sd-term .tcase .th b { flex: 1; font-weight: 900; }
  #sd-term .tcase .th button { padding: 3px 9px; font-size: 12px; border-radius: 8px; }
  #sd-term .badge { font-size: 12px; font-weight: 800; padding: 2px 9px; border-radius: 99px; background: var(--tint); color: var(--muted); }
  #sd-term .badge.pass { background: var(--good); color: var(--ink); } #sd-term .badge.fail { background: var(--bad); color: white; }
  #sd-term .badge.hidden { background: transparent; color: var(--muted); box-shadow: inset 0 0 0 1.5px var(--line); }
  #sd-term .tcase .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; padding: 0 10px 10px; }
  #sd-term .tcase .col { min-width: 0; }
  #sd-term .tcase .col h5 { margin: 0 0 4px; font-size: 12px; font-weight: 800; color: var(--muted); }
  #sd-term .tcase pre { margin: 0; padding: 7px 9px; border-radius: 10px; background: var(--ground); color: var(--ink);
    font: 12.5px/1.45 var(--mono); white-space: pre-wrap; word-break: break-word; }
  #sd-term .tcase pre .bad { background: rgba(213, 63, 136, .25); border-radius: 3px; }
  #sd-term .tcase pre.empty { color: var(--muted); font-style: italic; }
  #sd-term .tcase .terr { color: var(--bad-ink); padding: 8px 10px; background: #fbe8f1; font: 12.5px/1.45 var(--mono); white-space: pre-wrap; }
  #sd-term .tcase > .hint { padding: 0 10px 10px; color: var(--muted); font-size: 13px; }
  #sd-term .tcase pre .hint { color: var(--muted); font-style: italic; }
  #sd-term .tcase > .hint code { font-family: var(--mono); background: var(--ground); padding: 1px 5px; border-radius: 5px; color: var(--ink); }
  `;

  const Term = {
    active: false, ide: null, root: null, out: null, codePane: null,
    queue: [], current: null, wasRunning: false, startedAt: 0, lines: 0, lastCode: '',

    attach(ide) {
      this.ide = ide;
      this.active = true;
      const style = document.createElement('style');
      style.textContent = CSS;
      document.head.appendChild(style);
      const root = document.createElement('div');
      root.id = 'sd-term';
      const logo = MODE === 'logo';
      root.innerHTML = `
        <div class="bar">
          <button class="run" data-act="run" title="Run (same as the green flag)">▶ Run</button>
          <button class="stop" data-act="stop" title="Stop everything">■ Stop</button>
          <button class="ghost" data-act="clear" title="Clear text">Clear</button>
          <span class="dot" title="running?"></span>
          ${logo ? '<button class="ghost turbo" data-act="turbo" title="Turbo: draw as fast as possible">⚡ Turbo</button>' : ''}
          <span class="grow"></span>
          <span class="seg" role="tablist">
            <button data-tab="out" class="on">${logo ? 'Output' : 'Terminal'}</button>
            <button data-tab="code">${logo ? 'Logo code' : 'Code'}</button>
            <button data-tab="tests" hidden>🧪 Tests</button>
          </span>
        </div>
        <div class="pane out" data-pane="out"></div>
        <div class="pane code" data-pane="code" hidden></div>
        <div class="pane tests" data-pane="tests" hidden></div>
        ${logo ? `<div class="cmd"><span class="q">?</span>
          <textarea spellcheck="false" rows="1" title="Enter = run · Shift+Enter = new line · ↑/↓ = history" placeholder="REPEAT 4 [FD 100 RT 90]"></textarea>
          <button class="run" data-act="exec" title="Run this Logo code">Run</button>
          <button class="ghost" data-act="toblocks" title="Turn this Logo code into blocks in the scripting area">→ Blocks</button></div>` : ''}`;
      document.body.appendChild(root);
      if (logo) this.setupCommandLine(root);
      this.root = root;
      this.out = root.querySelector('.out');
      this.codePane = root.querySelector('.code');
      this.dot = root.querySelector('.dot');
      this.testsPane = root.querySelector('.tests');
      root.querySelector('[data-act=run]').onclick = () => { this.ide.runScripts(); };
      root.querySelector('[data-act=stop]').onclick = () => { this.ide.stopAllScripts(); this.cancelInput(); };
      root.querySelector('[data-act=clear]').onclick = () => this.clear();
      root.querySelectorAll('[data-tab]').forEach(btn => btn.onclick = () => this.showTab(btn.dataset.tab));
      // keep Snap!'s keyboard handling from stealing keys typed into the terminal
      root.addEventListener('keydown', e => e.stopPropagation());
      root.addEventListener('mousedown', e => e.stopPropagation());
      this.writeWelcome();
      setInterval(() => this.tick(), 120);
      this.place();
    },

    writeWelcome() {
      if (MODE === 'logo') {
        this.write('AulaHack Logo — drive the turtle with blocks, or type Logo below.\n', 'sys');
        this.write('Try:  REPEAT 4 [FD 100 RT 90]    or    TO square :size … END\n\n', 'sys');
        return;
      }
      this.write('AulaHack terminal — build with blocks, run like real code.\n', 'sys');
      this.write('Use the blocks in the “Terminal” category, then press ▶ Run.\n\n', 'sys');
    },

    // jslogo-style command line (Logo mode)
    setupCommandLine(root) {
      const ta = root.querySelector('.cmd textarea');
      const history = [];
      let hIdx = 0;
      const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 160) + 'px'; };
      const run = toBlocks => {
        const src = ta.value;
        if (!src.trim()) return;
        if (history[history.length - 1] !== src) history.push(src);
        hIdx = history.length;
        this.showTab('out');
        this.write('? ' + src.replace(/\n/g, '\n  ') + '\n', 'echo');
        try {
          const msg = toBlocks ? window.SnapLogo.toBlocks(this.ide, src) : window.SnapLogo.execute(this.ide, src);
          if (msg) this.write(msg + '\n', 'sys');
          ta.value = '';
          grow();
        } catch (e) {
          this.write((e && e.message ? e.message : String(e)) + '\n', 'err');
        }
      };
      ta.addEventListener('input', grow);
      ta.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(false); }
        else if (e.key === 'ArrowUp' && !ta.value.includes('\n') && history.length) {
          e.preventDefault(); hIdx = Math.max(0, hIdx - 1); ta.value = history[hIdx]; grow();
        } else if (e.key === 'ArrowDown' && !ta.value.includes('\n') && history.length) {
          e.preventDefault(); hIdx = Math.min(history.length, hIdx + 1); ta.value = history[hIdx] || ''; grow();
        }
      });
      root.querySelector('[data-act=exec]').onclick = () => run(false);
      root.querySelector('[data-act=toblocks]').onclick = () => run(true);
      const turbo = root.querySelector('[data-act=turbo]');
      turbo.onclick = () => { this.ide.toggleFastTracking(); turbo.classList.toggle('on', !!this.ide.stage.isFastTracked); };
    },

    showTab(tab) {
      this.root.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
      this.root.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== tab; });
      if (tab === 'code') { this.lastCode = ''; this.refreshCode(); }
    },

    place() {
      const ide = this.ide, r = this.rect;
      if (!this.root || !r) return;
      Object.assign(this.root.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    },

    write(text, cls) {
      if (this.testRun) { // running a test: capture instead of showing
        if (cls === 'err') this.testRun.error += text;
        else if (!cls) this.testRun.output += text;
        return;
      }
      if (!this.out) return;
      const atBottom = this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 40;
      const span = document.createElement('span');
      if (cls) span.className = cls;
      span.textContent = text;
      const anchor = this.inputEl ? this.inputEl : null;
      if (anchor && anchor.parentNode === this.out) this.out.insertBefore(span, this.promptSpan || anchor);
      else this.out.appendChild(span);
      this.lines += (text.match(/\n/g) || []).length;
      while (this.lines > 3000 && this.out.firstChild && this.out.firstChild !== this.promptSpan && this.out.firstChild !== this.inputEl) {
        this.lines -= (this.out.firstChild.textContent.match(/\n/g) || []).length;
        this.out.removeChild(this.out.firstChild);
      }
      if (atBottom) this.out.scrollTop = this.out.scrollHeight;
    },

    clear() {
      const keep = this.inputEl;
      this.out.textContent = '';
      this.lines = 0;
      if (keep) { this.out.appendChild(this.promptSpan); this.out.appendChild(keep); keep.focus(); }
    },

    requestInput(prompt, proc) {
      const run = this.testRun;
      if (run) { // tests feed their input lines; prompts are not part of the output
        if (run.inputs.length) return { done: true, value: run.inputs.shift(), prompt, proc };
        if (!run.error) run.error = 'Your program asked for more input than this test gives.\n';
        run.stop = true;
        return { done: false, value: '', prompt, proc };
      }
      const req = { done: false, value: '', prompt, proc };
      this.queue.push(req);
      if (!this.current) this.nextInput();
      return req;
    },

    nextInput() {
      this.current = this.queue.shift() || null;
      if (!this.current) return;
      this.showTab('out');
      this.promptSpan = document.createElement('span');
      this.promptSpan.textContent = this.current.prompt;
      const input = document.createElement('input');
      input.className = 'inline-input';
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.onkeydown = e => {
        e.stopPropagation();
        if (e.key !== 'Enter') return;
        const req = this.current, value = input.value;
        this.removeInputUI();
        this.write(req.prompt);
        this.write(value + '\n', 'echo');
        req.value = value;
        req.done = true;
        this.current = null;
        this.nextInput();
      };
      this.inputEl = input;
      this.out.appendChild(this.promptSpan);
      this.out.appendChild(input);
      this.out.scrollTop = this.out.scrollHeight;
      setTimeout(() => input.focus(), 0);
    },

    removeInputUI() {
      if (this.inputEl) this.inputEl.remove();
      if (this.promptSpan) this.promptSpan.remove();
      this.inputEl = this.promptSpan = null;
    },

    cancelInput() {
      this.removeInputUI();
      this.queue = [];
      this.current = null;
    },

    isRunning() {
      try { return this.ide.stage.threads.processes.some(p => !p.isDead && !p.readyToTerminate && p.topBlock && p.topBlock.world()); }
      catch (_) { return false; }
    },

    tick() {
      const ide = this.ide;
      if (this.testRun) { this.wasRunning = false; this.dot.classList.add('running'); return; }
      const running = this.isRunning();
      if (running && !this.wasRunning) {
        this.startedAt = Date.now();
      }
      if (!running && this.wasRunning && MODE === 'terminal') {
        const secs = ((Date.now() - this.startedAt) / 1000).toFixed(2);
        this.write(`\n[program finished in ${secs}s]\n`, 'sys');
      }
      // drop prompts whose process is gone (stopped or finished)
      if (this.current && (this.current.proc.isDead || this.current.proc.readyToTerminate ||
          !ide.stage.threads.processes.includes(this.current.proc))) {
        this.removeInputUI();
        this.current = null;
        this.queue = this.queue.filter(r => ide.stage.threads.processes.includes(r.proc));
        this.nextInput();
      }
      this.wasRunning = running;
      this.dot.classList.toggle('running', running);
      if (!this.codePane.hidden) this.refreshCode();
    },

    refreshCode() {
      let code;
      const logo = MODE === 'logo' && window.SnapLogo;
      try { code = logo ? window.SnapLogo.toLogo(this.ide) : scriptsToPython(this.ide); }
      catch (e) { code = (logo ? '; ' : '# ') + 'could not translate: ' + e.message; }
      if (code === this.lastCode) return;
      this.lastCode = code;
      this.codePane.innerHTML = logo ? window.SnapLogo.highlight(code) : highlight(code);
    },

    // ---------------- tests ----------------
    // tests: [{id, input, expected?, public}] — `expected` is missing for private tests a student can't see.
    // check(results) -> Promise<[{id, pass}]>, results: [{id, output, error}]
    // teacher: true shows every test in full.
    tests: [], testState: {}, testCheck: null, testTeacher: false, testsBusy: false,

    setTests(tests, check, teacher) {
      this.tests = Array.isArray(tests) ? tests : [];
      this.testCheck = check || null;
      this.testTeacher = !!teacher;
      this.testState = {};
      const tab = this.root.querySelector('[data-tab=tests]');
      tab.hidden = !this.tests.length;
      if (!this.tests.length && !this.testsPane.hidden) this.showTab('out');
      this.renderTests();
    },

    async runOneTest(input, timeout = 10000) {
      const ide = this.ide, sleep = ms => new Promise(r => setTimeout(r, ms));
      ide.scene.stop(); this.cancelInput();
      await sleep(40);
      const lines = String(input || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
      const run = this.testRun = { inputs: lines === '' ? [] : lines.split('\n'), output: '', error: '', stop: false };
      const turbo = !ide.stage.isFastTracked;
      if (turbo) ide.startFastTracking();
      try {
        ide.runScripts();
        const t0 = Date.now();
        await sleep(60);
        while (!run.stop && this.isRunning()) {
          if (Date.now() - t0 > timeout) { run.error += `Time limit: still running after ${timeout / 1000} s (an endless loop?)\n`; break; }
          await sleep(25);
        }
        ide.scene.stop();
        await sleep(30);
      } finally {
        this.testRun = null;
        if (turbo) ide.stopFastTracking();
      }
      return { output: run.output, error: run.error.trim() };
    },

    async runTests(ids) {
      if (this.testsBusy || !this.tests.length) return;
      this.testsBusy = true;
      const list = this.tests.filter(t => !ids || ids.includes(t.id));
      list.forEach(t => { this.testState[t.id] = { status: 'running' }; });
      this.showTab('tests'); this.renderTests();
      const results = [];
      try {
        for (const t of list) {
          const r = await this.runOneTest(t.input);
          results.push({ id: t.id, output: r.output, error: r.error });
          this.testState[t.id] = { status: 'checking', output: r.output, error: r.error };
          this.renderTests();
        }
        const verdicts = await (this.testCheck ? this.testCheck(results) : Promise.resolve(results.map(r => {
          const t = this.tests.find(x => x.id === r.id);
          return { id: r.id, pass: !r.error && 'expected' in t && normOut(r.output) === normOut(t.expected) };
        })));
        verdicts.forEach(v => { const st = this.testState[v.id]; if (st) st.status = v.pass ? 'pass' : 'fail'; });
      } catch (e) {
        list.forEach(t => { const st = this.testState[t.id]; if (st && st.status !== 'pass' && st.status !== 'fail') { st.status = 'fail'; st.error = (st.error ? st.error + '\n' : '') + 'Could not check: ' + e.message; } });
      } finally {
        this.testsBusy = false;
        this.renderTests();
      }
    },

    renderTests() {
      const pane = this.testsPane;
      if (!pane) return;
      const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
      const block = (title, text, cls = '') => `<div class="col"><h5>${title}</h5>${text === '' || text == null
        ? '<pre class="empty">(nothing)</pre>' : `<pre class="${cls}">${text}</pre>`}</div>`;
      const done = this.tests.filter(t => ['pass', 'fail'].includes(this.testState[t.id]?.status));
      const passed = done.filter(t => this.testState[t.id].status === 'pass').length;
      const hiddenCount = this.tests.filter(t => !t.public).length;
      let n = 0, h = 0;
      pane.innerHTML = `
        <div class="tests-head">
          <button class="run" data-act="runtests" ${this.testsBusy ? 'disabled' : ''}>${this.testsBusy ? '⏳ Running…' : '▶ Run all tests'}</button>
          ${done.length ? `<span class="summary ${passed === this.tests.length ? 'all' : passed ? 'some' : ''}">${passed}/${this.tests.length} passed${passed === this.tests.length ? ' 🎉' : ''}</span>` : ''}
        </div>
        <p class="note">Each test runs your program (like ▶ Run) and types the test's input into <code>input</code> / <code>ask</code> blocks.
          Your output is everything you <b>print</b> or <b>write</b> (input prompts don't count; spaces at the end of a line are ignored).
          ${hiddenCount && !this.testTeacher ? ` ${hiddenCount} hidden test${hiddenCount > 1 ? 's' : ''} only tell${hiddenCount > 1 ? '' : 's'} you whether you passed.` : ''}</p>
        ${this.tests.map(t => {
          const st = this.testState[t.id] || {};
          const open = t.public || this.testTeacher;
          const label = t.public ? `Test ${++n}` : `🔒 Hidden test ${++h}`;
          const badge = { running: '⏳ running', checking: '⏳ checking', pass: '✅ passed', fail: '❌ failed' }[st.status] || 'not run';
          let yours = st.output == null ? null : esc(st.output);
          let hint = '';
          if (open && st.status === 'fail' && st.output != null && 'expected' in t && !st.error) {
            const a = normOut(st.output).split('\n'), b = normOut(t.expected).split('\n');
            let i = 0; while (i < Math.max(a.length, b.length) && a[i] === b[i]) i++;
            hint = `<div class="hint">First difference on line ${i + 1}: expected <code>${esc(b[i] ?? '(no more lines)')}</code>, got <code>${esc(a[i] ?? '(no more lines)')}</code></div>`;
            yours = normOut(st.output).split('\n').map((l, k) => k === i ? `<span class="bad">${esc(l) || ' '}</span>` : esc(l)).join('\n');
          }
          return `<div class="tcase ${st.status === 'pass' ? 'pass' : st.status === 'fail' ? 'fail' : ''}">
            <div class="th"><b>${label}</b>${!t.public && this.testTeacher ? '<span class="badge hidden">hidden from students</span>' : ''}
              <span class="badge ${st.status || ''}">${badge}</span>
              <button class="ghost" data-runtest="${t.id}" ${this.testsBusy ? 'disabled' : ''} title="Run only this test">▶</button></div>
            <div class="cols">
              ${open ? block('Input', esc(t.input)) : ''}
              ${open ? block('Expected output', esc(t.expected ?? '')) : ''}
              ${block('Your output', yours === null ? '<span class="hint">run the test to see it</span>' : yours)}
            </div>
            ${st.error ? `<div class="terr">${esc(st.error)}</div>` : ''}${hint}
          </div>`;
        }).join('')}`;
      pane.querySelector('[data-act=runtests]').onclick = () => this.runTests();
      pane.querySelectorAll('[data-runtest]').forEach(b => b.onclick = () => this.runTests([Number(b.dataset.runtest)]));
    },

    // readable Python-style view of the scripts (stored with each test run for the teacher)
    codeText() {
      try { return MODE === 'terminal' ? scriptsToPython(this.ide) : null; } catch (_) { return null; }
    },

    // canvas snapshot of the terminal, used as the project thumbnail
    thumbnail(w = 320, h = 240) {
      if (MODE !== 'terminal') return null; // other modes use the stage picture
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#24132e'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, 22);
      ['#d53f88', '#7fbcf9', '#70f63f'].forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.arc(12 + i * 14, 11, 4, 0, 7); g.fill(); });
      g.font = '12px ui-monospace, Menlo, Consolas, monospace';
      const text = (this.out ? this.out.textContent : '').split('\n').filter(l => !/^AulaHack terminal|^Use the blocks/.test(l));
      const lines = [];
      text.forEach(l => { for (let i = 0; i < Math.max(1, l.length); i += 44) lines.push(l.slice(i, i + 44)); });
      const shown = lines.slice(-14);
      shown.forEach((l, i) => {
        g.fillStyle = /^\[program/.test(l) ? '#7fbcf9' : /Error/.test(l) ? '#ff8fc0' : '#ffffff';
        g.fillText(l, 10, 40 + i * 14.5);
      });
      if (!shown.join('').trim()) { g.fillStyle = '#70f63f'; g.fillText('$ _', 10, 40); }
      return c.toDataURL('image/png');
    },
  };
  // outputs match when equal line by line, ignoring trailing spaces and trailing blank lines (same rule as the server)
  function normOut(s) {
    return String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
  }
  window.SnapTerminal = Term;
  window.SnapDojoShared = { toText, ident, snake, choice };

  // ------------------------------------------------------------------
  // IDE integration
  // ------------------------------------------------------------------
  const TERM_MIN = 320, TERM_MAX = 620;

  const origFixLayout = IDE_Morph.prototype.fixLayout;
  IDE_Morph.prototype.fixLayout = function (situation) {
    origFixLayout.call(this, situation);
    if (!Term.active || !this.spriteEditor) return;
    Term.root.hidden = !!this.isAppMode;
    if (this.isAppMode) return;
    const pad = this.padding || 5, border = 1;
    if (MODE === 'logo') {
      // Logo panel sits under the turtle stage, where the sprite corral was
      const top = this.stage.bottom() + pad;
      Term.rect = { x: this.stage.left(), y: top, w: this.right() - border - this.stage.left(), h: Math.max(80, this.bottom() - border - top) };
      Term.place();
      return;
    }
    const termW = Math.round(Math.max(TERM_MIN, Math.min(TERM_MAX, this.width() * 0.36)));
    const editorRight = this.right() - border - pad - termW;
    if (this.spriteEditor.isVisible) {
      this.spriteEditor.setWidth(Math.max(200, editorRight - this.spriteEditor.left()));
    }
    Term.rect = {
      x: this.spriteEditor.right() + pad,
      y: this.spriteEditor.top(),
      w: this.right() - border - this.spriteEditor.right() - pad,
      h: this.spriteEditor.height(),
    };
    Term.place();
  };

  function categoryInUse(name) {
    const ide = Term.ide;
    const defs = ide ? [...(ide.stage.globalBlocks || []), ...ide.stage.children.concat(ide.stage).flatMap(s => s.customBlocks || [])] : [];
    return defs.some(d => d.category === name);
  }

  function applyTerminalMode(ide) {
    const cats = SpriteMorph.prototype.customCategories;
    MODE_CATS.forEach(c => { if (c !== CAT && cats.has(c) && !categoryInUse(c)) cats.delete(c); });
    if (!cats.has(CAT)) cats.set(CAT, CAT_COLOR);
    allModeHiddenSelectors().forEach(sel => { delete StageMorph.prototype.hiddenPrimitives[sel]; });
    terminalHiddenSelectors().forEach(sel => { StageMorph.prototype.hiddenPrimitives[sel] = true; });
    ide.scene.hiddenPrimitives = StageMorph.prototype.hiddenPrimitives;
    ide.scene.unifiedPalette = false;
    if (MODE === 'terminal') {
      ide.hideSpritePanes(true);
    } else {
      // Logo: keep the stage as the turtle canvas, drop sprite-editing panes
      if (ide.scene.hideSprites) ide.hideSpritePanes(false);
      ide.config.noSpriteEdits = true;
      ide.applyPaneHidingConfigurations();
      // Snap! doesn't save the pen state, so every Logo session starts pen-down
      ide.stage.children.forEach(m => { if (m instanceof SpriteMorph) m.isDown = true; });
      const turtle = ide.currentSprite;
      const blank = turtle instanceof SpriteMorph && !turtle.scripts.children.some(m => m instanceof BlockMorph) &&
        turtle.xPosition() === 0 && turtle.yPosition() === 0 && turtle.direction() === 90;
      if (blank) turtle.setHeading(0); // Logo turtles start facing up
    }
    ide.currentCategory = CAT;
    ide.createCategories();
    ide.createPaletteHandle();
    ide.categories.fixLayout();
    ide.fixLayout();
    ide.flushBlocksCache();
    ide.refreshEmptyCategories();
    ide.categories.refresh();
    ide.currentSprite.palette(CAT);
    ide.refreshPalette(true);
  }

  // a terminal/Logo project opened in game mode gets the full Snap! back
  function undoTerminalMode(ide) {
    if (!MODE_CATS.some(c => SpriteMorph.prototype.customCategories.has(c))) return;
    allModeHiddenSelectors().forEach(sel => { delete StageMorph.prototype.hiddenPrimitives[sel]; });
    if (ide.scene.hideSprites) ide.hideSpritePanes(false);
    ide.flushBlocksCache();
    ide.refreshEmptyCategories();
    ide.refreshPalette(true);
  }

  const origSwitch = IDE_Morph.prototype.switchToScene;
  IDE_Morph.prototype.switchToScene = function () {
    const result = origSwitch.apply(this, arguments);
    if (MODE !== 'game') applyTerminalMode(this); else undoTerminalMode(this);
    return result;
  };

  // a brand-new Logo project: turtle at home, facing up, pen down
  const origNewProject = IDE_Morph.prototype.newProject;
  IDE_Morph.prototype.newProject = function () {
    const result = origNewProject.apply(this, arguments);
    if (MODE === 'logo' && this.currentSprite instanceof SpriteMorph) {
      this.currentSprite.setHeading(0);
      this.currentSprite.isDown = true;
    }
    return result;
  };

  // app mode would show an empty stage; keep the editor visible instead
  const origToggleApp = IDE_Morph.prototype.toggleAppMode;
  IDE_Morph.prototype.toggleAppMode = function (appMode) {
    if (MODE === 'terminal') return origToggleApp.call(this, false);
    return origToggleApp.call(this, appMode);
  };

  window.SnapDojoMode = MODE;
  window.SnapDojoSetupTerminal = function (ide) {
    if (MODE === 'game') return;
    Term.attach(ide);
    applyTerminalMode(ide);
  };

  // ------------------------------------------------------------------
  // blocks -> Python-style text
  // ------------------------------------------------------------------
  const IND = '    ';
  const KW = new Set(['False', 'None', 'True', 'and', 'as', 'def', 'del', 'elif', 'else', 'for', 'from', 'if', 'import',
    'in', 'is', 'lambda', 'not', 'or', 'pass', 'return', 'while', 'with', 'global', 'print', 'input', 'list', 'len']);

  function ident(name) {
    let s = String(name).trim().replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '') || 'var';
    if (/^\d/.test(s)) s = '_' + s;
    return KW.has(s) ? s + '_' : s;
  }
  function snake(spec) {
    const words = String(spec).split(/\s+/).filter(w => w && !/^[%$]/.test(w));
    return ident(words.join('_').toLowerCase()) || 'block';
  }
  function bare(s) {
    if (!s.startsWith('(') || !s.endsWith(')')) return s;
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') { depth--; if (depth === 0 && i < s.length - 1) return s; }
    }
    return s.slice(1, -1);
  }
  const isNumLit = s => /^-?\d+(\.\d+)?$/.test(s);
  function minus1(e) { return isNumLit(e) ? String(Number(e) - 1) : `${e} - 1`; }
  function plus1(e) { return isNumLit(e) ? String(Number(e) + 1) : `${e} + 1`; }
  const lit = v => JSON.stringify(String(v));

  function choice(slot) {
    // dropdown values: special options come back as ['option']
    let v = slot && slot.evaluate ? slot.evaluate() : slot;
    if (Array.isArray(v)) return { special: true, value: String(v[0]) };
    return { special: false, value: v };
  }

  function expr(input) {
    if (!input) return 'None';
    if (input instanceof BlockMorph) return reporter(input);
    if (input instanceof MultiArgMorph) return input.inputs().map(expr).join(', ');
    if (input instanceof TemplateSlotMorph) return ident(input.evaluate());
    if (input instanceof BooleanSlotMorph) {
      const v = input.evaluate();
      return v === true ? 'True' : v === false ? 'False' : 'None';
    }
    if (typeof input.nestedBlock === 'function' && !(input instanceof InputSlotMorph)) {
      const nb = input.nestedBlock();
      return nb ? (nb instanceof ReporterBlockMorph ? reporter(nb) : inlineStmts(nb)) : 'None';
    }
    if (input instanceof ArgMorph) {
      let v = input.evaluate();
      if (Array.isArray(v)) return lit(v[0]);
      if (v instanceof List) return '[' + v.itemsArray().map(x => lit(x)).join(', ') + ']';
      if (typeof v === 'number') return String(v);
      if (v === '' || v === null || v === undefined) return input.isNumeric ? '0' : '""';
      if (typeof v === 'string') return (input.isNumeric || isNumLit(v)) && isNumLit(v.trim()) ? v.trim() : lit(v);
      if (v instanceof Color) return `rgb(${v.r}, ${v.g}, ${v.b})`;
      return lit(v);
    }
    return 'None';
  }

  // flatten the slots of a variadic input into a list of expressions
  function args(input) {
    if (input instanceof MultiArgMorph) return input.inputs().map(expr);
    return [expr(input)];
  }

  const INFIX = {
    reportVariadicSum: '+', reportVariadicProduct: '*', reportVariadicEquals: '==', reportVariadicNotEquals: '!=',
    reportVariadicLessThan: '<', reportVariadicLessThanOrEquals: '<=', reportVariadicGreaterThan: '>',
    reportVariadicGreaterThanOrEquals: '>=', reportVariadicAnd: 'and', reportVariadicOr: 'or', reportVariadicIsIdentical: 'is',
  };
  const BINARY = { reportDifference: '-', reportQuotient: '/', reportPower: '**', reportModulus: '%' };
  const MONADIC = { sqrt: 'sqrt', abs: 'abs', floor: 'floor', ceiling: 'ceil', sin: 'sin', cos: 'cos', tan: 'tan',
    asin: 'asin', acos: 'acos', atan: 'atan', ln: 'log', log: 'log10', lg: 'log2', 'e^': 'exp', sign: 'sign' };

  function ringLambda(block) {
    const [slot, params] = block.inputs();
    const ps = params instanceof MultiArgMorph ? params.inputs().map(p => ident(p.evaluate())).join(', ') : '';
    const nb = slot && slot.nestedBlock ? slot.nestedBlock() : null;
    let body = 'None';
    if (nb) body = nb instanceof ReporterBlockMorph ? bare(reporter(nb)) : inlineStmts(nb);
    return `(lambda${ps ? ' ' + ps : ''}: ${body})`;
  }

  function customCall(block, inputs) {
    const spec = block.definition ? block.definition.abstractBlockSpec() : block.blockSpec;
    return `${snake(spec.replace(/%'[^']*'|%\S+/g, ''))}(${inputs.map(i => bare(expr(i))).join(', ')})`;
  }

  function reporter(b) {
    const sel = b.selector, inp = b.inputs();
    const e = i => expr(inp[i]);
    if (b.isCustomBlock) return customCall(b, inp);
    if (INFIX[sel]) {
      const xs = args(inp[0]);
      if (sel === 'reportVariadicSum' && xs.length === 1) return `sum(${bare(xs[0])})`;
      if (sel === 'reportVariadicProduct' && xs.length === 1) return `prod(${bare(xs[0])})`;
      return `(${xs.join(` ${INFIX[sel]} `)})`;
    }
    if (BINARY[sel]) return `(${e(0)} ${BINARY[sel]} ${e(1)})`;
    switch (sel) {
      case 'reportGetVar': return ident(b.blockSpec);
      case 'reportNot': return `(not ${e(0)})`;
      case 'reportRound': return `round(${bare(e(0))})`;
      case 'reportMonadic': {
        const fn = choice(inp[0]).value, x = bare(e(1));
        if (fn === 'neg') return `(-${e(1)})`;
        if (fn === '10^') return `(10 ** ${e(1)})`;
        if (fn === '2^') return `(2 ** ${e(1)})`;
        if (fn === 'id') return e(1);
        return `${MONADIC[fn] || snake(fn)}(${x})`;
      }
      case 'reportRandom': return `randint(${bare(e(0))}, ${bare(e(1))})`;
      case 'reportVariadicMin': return `min(${args(inp[0]).map(bare).join(', ')})`;
      case 'reportVariadicMax': return `max(${args(inp[0]).map(bare).join(', ')})`;
      case 'reportAtan2': return `atan2(${bare(e(0))}, ${bare(e(1))})`;
      case 'reportBoolean': case 'reportFalse': return e(0);
      case 'reportJoinWords': {
        const parts = inp[0] instanceof MultiArgMorph ? inp[0].inputs() : [inp[0]];
        const plain = parts.every(p => !(p instanceof BlockMorph));
        if (plain) return lit(parts.map(p => p.evaluate()).join(''));
        let f = '';
        parts.forEach(p => {
          if (p instanceof BlockMorph) f += `{${bare(expr(p))}}`;
          else f += String(p.evaluate()).replace(/[{}]/g, m => m + m).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        });
        return `f"${f}"`;
      }
      case 'reportLetter': {
        const c = choice(inp[0]);
        if (c.special && c.value === 'last') return `${e(1)}[-1]`;
        if (c.special && c.value === 'random') return `choice(${bare(e(1))})`;
        return `${e(1)}[${minus1(bare(e(0)))}]`;
      }
      case 'reportStringSize': return `len(${bare(e(0))})`;
      case 'reportTextAttribute': return choice(inp[0]).value === 'length' ? `len(${bare(e(1))})` : `${snake(choice(inp[0]).value)}(${bare(e(1))})`;
      case 'reportUnicode': return `ord(${bare(e(0))})`;
      case 'reportUnicodeAsLetter': return `chr(${bare(e(0))})`;
      case 'reportTextSplit': {
        const by = choice(inp[1]), s = e(0);
        if (by.special) {
          if (by.value === 'letter') return `list(${bare(s)})`;
          if (by.value === 'word' || by.value === 'whitespace') return `${s}.split()`;
          if (by.value === 'line') return `${s}.splitlines()`;
          if (by.value === 'csv') return `csv_parse(${bare(s)})`;
          if (by.value === 'json') return `json.loads(${bare(s)})`;
          return `${s}.split(${lit(by.value)})`;
        }
        return `${s}.split(${expr(inp[1])})`;
      }
      case 'reportIsA': {
        const t = choice(inp[1]).value, x = bare(e(0));
        const map = { number: `isinstance(${x}, (int, float))`, text: `isinstance(${x}, str)`, Boolean: `isinstance(${x}, bool)`,
          list: `isinstance(${x}, list)`, command: `callable(${x})`, reporter: `callable(${x})`, predicate: `callable(${x})` };
        return map[t] || `is_a(${x}, ${lit(t)})`;
      }
      case 'reportTypeOf': return `type(${bare(e(0))})`;
      case 'reportIfElse': return `(${bare(e(1))} if ${bare(e(0))} else ${bare(e(2))})`;
      case 'reportNewList': return `[${args(inp[0]).map(bare).join(', ')}]`;
      case 'reportCONS': return `([${bare(e(0))}] + ${e(1)})`;
      case 'reportCDR': return `${e(0)}[1:]`;
      case 'reportListItem': {
        const c = choice(inp[0]);
        if (c.special && c.value === 'last') return `${e(1)}[-1]`;
        if (c.special && c.value === 'random') return `choice(${bare(e(1))})`;
        return `${e(1)}[${minus1(bare(e(0)))}]`;
      }
      case 'reportListLength': return `len(${bare(e(0))})`;
      case 'reportListAttribute': {
        const a = choice(inp[0]).value, l = bare(e(1));
        const map = { length: `len(${l})`, reverse: `${e(1)}[::-1]`, sorted: `sorted(${l})`, shuffled: `shuffled(${l})`,
          distribution: `Counter(${l})`, rank: `rank(${l})`, dimensions: `shape(${l})`, flatten: `flatten(${l})` };
        return map[a] || `${snake(a)}(${l})`;
      }
      case 'reportListContainsItem': return `(${e(1)} in ${e(0)})`;
      case 'reportListIsEmpty': return `(len(${bare(e(0))}) == 0)`;
      case 'reportListIndex': return `index_of(${bare(e(1))}, ${bare(e(0))})`;
      case 'reportNumbers': return `list(range(${bare(e(0))}, ${plus1(bare(e(1)))}))`;
      case 'reportConcatenatedLists': return `(${args(inp[0]).join(' + ')})`;
      case 'reportMap': case 'reportAtomicMap': return `list(map(${bare(e(0))}, ${bare(e(1))}))`;
      case 'reportKeep': case 'reportAtomicKeep': return `list(filter(${bare(e(0))}, ${bare(e(1))}))`;
      case 'reportFindFirst': case 'reportAtomicFindFirst': return `next(filter(${bare(e(0))}, ${bare(e(1))}), "")`;
      case 'reportCombine': case 'reportAtomicCombine': return `reduce(${bare(e(1))}, ${bare(e(0))})`;
      case 'evaluate': return `${e(0)}(${args(inp[1]).map(bare).join(', ')})`;
      case 'reifyReporter': case 'reifyPredicate': case 'reifyScript': return ringLambda(b);
      case 'reportLastAnswer': case 'getLastAnswer': return 'answer';
      case 'reportTimer': case 'getTimer': return 'timer()';
      case 'reportDate': return `now(${lit(choice(inp[0]).value)})`;
      case 'reportURL': return `fetch(${bare(e(0))})`;
      case 'termInput': return `input(${bare(e(0))})`;
    }
    const spec = SpriteMorph.prototype.blocks[sel] ? SpriteMorph.prototype.blocks[sel].spec : sel;
    return `${snake(spec)}(${inp.map(i => bare(expr(i))).join(', ')})`;
  }

  function body(slot, ind) {
    const nb = slot && slot.nestedBlock ? slot.nestedBlock() : null;
    const lines = nb ? stmts(nb, ind) : [];
    return lines.length ? lines : [ind + 'pass'];
  }

  function stmts(block, ind) {
    const lines = [];
    for (let b = block; b; b = b.nextBlock ? b.nextBlock() : null) lines.push(...stmt(b, ind));
    return lines;
  }

  function inlineStmts(block) {
    const parts = stmts(block, '').map(s => s.trim());
    return parts.length === 1 ? parts[0] : `do(${parts.join('; ')})`;
  }

  function stmt(b, ind) {
    const sel = b.selector, inp = b.inputs();
    const e = i => bare(expr(inp[i]));
    const L = s => [ind + s];
    if (b.isCustomBlock) return L(customCall(b, inp));
    switch (sel) {
      case 'doSetVar': return L(`${ident(choice(inp[0]).value)} = ${e(1)}`);
      case 'doChangeVar': {
        const v = e(1), name = ident(choice(inp[0]).value);
        return isNumLit(v) && Number(v) < 0 ? L(`${name} -= ${-Number(v)}`) : L(`${name} += ${v}`);
      }
      case 'doDeclareVariables': {
        const names = inp[0].inputs().map(s => ident(s.evaluate()));
        return L(`${names.join(' = ')} = 0`);
      }
      case 'doIf': {
        const out = [ind + `if ${e(0)}:`, ...body(inp[1], ind + IND)];
        const rest = inp[2] instanceof MultiArgMorph ? inp[2].inputs() : [];
        for (let i = 0; i + 1 < rest.length; i += 2) {
          const cond = bare(expr(rest[i]));
          out.push(ind + (cond === 'True' ? 'else:' : `elif ${cond}:`), ...body(rest[i + 1], ind + IND));
        }
        return out;
      }
      case 'doIfElse': return [ind + `if ${e(0)}:`, ...body(inp[1], ind + IND), ind + 'else:', ...body(inp[2], ind + IND)];
      case 'doForever': return [ind + 'while True:', ...body(inp[0], ind + IND)];
      case 'doRepeat': return [ind + `for _ in range(${e(0)}):`, ...body(inp[1], ind + IND)];
      case 'doUntil': return [ind + `while not ${expr(inp[0]).startsWith('(') ? expr(inp[0]) : e(0)}:`, ...body(inp[1], ind + IND)];
      case 'doFor': return [ind + `for ${ident(inp[0].evaluate())} in range(${e(1)}, ${plus1(e(2))}):`, ...body(inp[3], ind + IND)];
      case 'doForEach': return [ind + `for ${ident(inp[0].evaluate())} in ${e(1)}:`, ...body(inp[2], ind + IND)];
      case 'doWarp': return [ind + 'with warp():', ...body(inp[0], ind + IND)];
      case 'doWait': return L(`sleep(${e(0)})`);
      case 'doWaitUntil': return [ind + `while not ${expr(inp[0])}:`, ind + IND + 'sleep(0)'];
      case 'doReport': return L(`return ${e(0)}`);
      case 'doStopThis': {
        const c = choice(inp[0]).value;
        if (c === 'all' || c === 'all scenes') return L('exit()');
        if (c === 'this script' || c === 'this block') return L('return');
        return L(`stop(${lit(c)})`);
      }
      case 'doBroadcast': return L(`broadcast(${e(0)})`);
      case 'doBroadcastAndWait': return L(`broadcast_and_wait(${e(0)})`);
      case 'doRun': return L(`${expr(inp[0])}(${args(inp[1]).map(bare).join(', ')})`);
      case 'fork': return L(`launch(${e(0)}${inp[1] && inp[1].inputs().length ? ', ' + args(inp[1]).map(bare).join(', ') : ''})`);
      case 'doAddToList': return L(`${expr(inp[1])}.append(${e(0)})`);
      case 'doDeleteFromList': {
        const c = choice(inp[0]), l = expr(inp[1]);
        if (c.special && c.value === 'all') return L(`${l}.clear()`);
        if (c.special && c.value === 'last') return L(`${l}.pop()`);
        return L(`del ${l}[${minus1(e(0))}]`);
      }
      case 'doInsertInList': {
        const c = choice(inp[1]), l = expr(inp[2]);
        if (c.special && c.value === 'last') return L(`${l}.append(${e(0)})`);
        if (c.special && c.value === 'random') return L(`${l}.insert(randint(0, len(${bare(l)})), ${e(0)})`);
        return L(`${l}.insert(${minus1(e(1))}, ${e(0)})`);
      }
      case 'doReplaceInList': {
        const c = choice(inp[0]), l = expr(inp[1]);
        if (c.special && c.value === 'last') return L(`${l}[-1] = ${e(2)}`);
        return L(`${l}[${minus1(e(0))}] = ${e(2)}`);
      }
      case 'doAsk': return L(`answer = input(${e(0)})`);
      case 'doResetTimer': return L('reset_timer()');
      case 'termPrint': return L(`print(${args(inp[0]).map(bare).join(', ')})`);
      case 'termWrite': return L(`print(${e(0)}, end="")`);
      case 'termClear': return L('clear()');
    }
    if (b instanceof ReporterBlockMorph) return L(bare(reporter(b)));
    const spec = SpriteMorph.prototype.blocks[sel] ? SpriteMorph.prototype.blocks[sel].spec : sel;
    return L(`${snake(spec)}(${inp.filter(i => !(i instanceof CSlotMorph)).map(i => bare(expr(i))).join(', ')})`);
  }

  function hatHeader(b, n) {
    const inp = b.inputs();
    switch (b.selector) {
      case 'receiveGo': return ['@when_flag_clicked', 'def main():'];
      case 'receiveMessage': {
        const m = choice(inp[0]).value;
        if (m === 'any message') return ['@when_i_receive_any()', `def on_any_message(${inp[1] ? ident(inp[1].evaluate() || 'message') : 'message'}):`];
        return [`@when_i_receive(${lit(m)})`, `def on_${ident(String(m).toLowerCase())}():`];
      }
      case 'receiveCondition': return [`@when(lambda: ${bare(expr(inp[0]))})`, `def when_${n}():`];
      case 'receiveKey': return [`@when_key_pressed(${lit(choice(inp[0]).value)})`, `def on_key_${n}():`];
    }
    return [`@${snake(SpriteMorph.prototype.blocks[b.selector]?.spec || b.selector)}`, `def script_${n}():`];
  }

  function scriptsToPython(ide) {
    const out = ['# Python-style view of your blocks (read-only).', '# Change the blocks and this code updates.', ''];
    const defs = [...(ide.stage.globalBlocks || []), ...(ide.currentSprite.customBlocks || [])];
    defs.forEach(def => {
      try {
        const name = snake(def.abstractBlockSpec().replace(/%'[^']*'|%\S+/g, ''));
        const params = def.inputNames().map(ident).join(', ');
        const top = def.body && def.body.expression;
        out.push(`def ${name}(${params}):`);
        if (top instanceof ReporterBlockMorph) out.push(IND + 'return ' + bare(reporter(top)));
        else out.push(...(top instanceof BlockMorph ? stmts(top, IND) : [IND + 'pass']));
        out.push('');
      } catch (_) { /* skip broken definitions */ }
    });
    const tops = ide.currentSprite.scripts.children
      .filter(m => m instanceof BlockMorph || m instanceof CommentMorph)
      .sort((a, b) => a.top() - b.top() || a.left() - b.left());
    let n = 0;
    tops.forEach(top => {
      if (top instanceof CommentMorph) {
        if (!top.block) out.push(...top.contents.text.split('\n').map(l => '# ' + l), '');
        return;
      }
      n++;
      if (top instanceof HatBlockMorph) {
        const next = top.nextBlock();
        out.push(...hatHeader(top, n), ...(next ? stmts(next, IND) : [IND + 'pass']), '');
      } else if (top instanceof ReporterBlockMorph) {
        out.push(`# loose reporter`, bare(reporter(top)), '');
      } else {
        out.push('# loose script (click it to run)', ...stmts(top, ''), '');
      }
    });
    if (n === 0 && defs.length === 0) out.push('# Nothing here yet — drag a “when ⚑ clicked” block and a “print” block!');
    return out.join('\n');
  }

  function highlight(code) {
    const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    return code.split('\n').map(line => {
      if (/^\s*#/.test(line)) return `<span class="com">${esc(line)}</span>`;
      if (/^\s*@/.test(line)) return `<span class="dec">${esc(line)}</span>`;
      return line.replace(/(f?"(?:[^"\\]|\\.)*")|\b(\d+(?:\.\d+)?)\b|\b(def|if|elif|else|while|for|in|not|and|or|is|return|pass|lambda|del|with|True|False|None)\b|\b([A-Za-z_]\w*)(?=\()|([^"\w]+|\w+)/g,
        (m, str, num, kw, fn, other) => {
          if (str) return `<span class="str">${esc(str)}</span>`;
          if (num) return `<span class="num">${esc(num)}</span>`;
          if (kw) return `<span class="kw">${esc(kw)}</span>`;
          if (fn) return `<span class="fn">${esc(fn)}</span>`;
          return esc(other || m);
        });
    }).join('\n');
  }
})();
