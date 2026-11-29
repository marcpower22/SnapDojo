/*
  SnapDojo Logo mode (jslogo-style) for Snap!
  -------------------------------------------
  Loaded by embed.html after snap-terminal.js. Provides window.SnapLogo:

    toLogo(ide)          blocks of the current sprite  ->  Logo source text
    execute(ide, src)    Logo source  ->  Snap! blocks, then run them on the turtle
                         (TO ... END defines real Snap! custom blocks)
    toBlocks(ide, src)   Logo source  ->  blocks dropped into the scripting area
    highlight(code)      HTML syntax highlighting for the Logo code view

  Logo is compiled to Snap! block XML, so whatever is typed runs with exactly the
  same semantics as the blocks the student drags.
*/
(function () {
  'use strict';
  if (window.SnapDojoMode !== 'logo') return;

  const { ident, choice } = window.SnapDojoShared;
  const CAT = 'Logo';

  // ==================================================================
  // blocks -> Logo text
  // ==================================================================
  const IND = '  ';
  const isNum = s => /^-?\d+(\.\d+)?$/.test(String(s).trim());

  function logoName(def) {
    const spec = def.abstractBlockSpec ? def.abstractBlockSpec() : String(def);
    const words = spec.split(/\s+/).filter(w => w && w !== '_' && !/^[%$]/.test(w));
    return (words.join('.').toLowerCase().replace(/[^\p{L}\p{N}._?]+/gu, '') || 'proc');
  }
  const varName = n => ident(n).toLowerCase() === ident(n) ? ident(n) : ident(n);

  // does this expression need parentheses when used as an infix operand?
  function topLevelSpace(s) {
    let depth = 0;
    for (const c of s) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ' ' && depth === 0) return true;
    }
    return false;
  }
  const operand = s => (topLevelSpace(s) ? `(${s})` : s);

  function word(v) {
    const s = String(v);
    if (s === '') return '"||';
    if (isNum(s)) return s.trim();
    if (/^[^\s\[\]()]+$/.test(s)) return '"' + s;
    return '[' + s + ']';
  }

  function lexpr(input) {
    if (!input) return '[]';
    if (input instanceof BlockMorph) return lrep(input);
    if (input instanceof MultiArgMorph) return input.inputs().map(lexpr).join(' ');
    if (input instanceof TemplateSlotMorph) return '"' + varName(input.evaluate());
    if (input instanceof BooleanSlotMorph) {
      const v = input.evaluate();
      return v === true ? '"true' : v === false ? '"false' : '"false';
    }
    if (typeof input.nestedBlock === 'function' && !(input instanceof InputSlotMorph)) {
      const nb = input.nestedBlock();
      if (!nb) return '[]';
      return nb instanceof ReporterBlockMorph ? '[' + lrep(nb) + ']' : '[' + lstmts(nb, '').map(s => s.trim()).join(' ') + ']';
    }
    if (input instanceof ArgMorph) {
      const v = input.evaluate();
      if (Array.isArray(v)) return word(v[0]);
      if (v instanceof Color) return `[${Math.round(v.r)} ${Math.round(v.g)} ${Math.round(v.b)}]`;
      if (v === '' || v === null || v === undefined) return input.isNumeric ? '0' : '"||';
      return word(v);
    }
    return '[]';
  }
  const largs = input => (input instanceof MultiArgMorph ? input.inputs().map(lexpr) : [lexpr(input)]);
  function prefix(name, list) {
    // variadic Logo calls need parentheses when they don't take the default 2 inputs
    return list.length === 2 ? `${name} ${list.join(' ')}` : `(${name} ${list.join(' ')})`;
  }

  const INFIX = { reportVariadicSum: '+', reportVariadicProduct: '*', reportVariadicEquals: '=',
    reportVariadicNotEquals: '<>', reportVariadicLessThan: '<', reportVariadicLessThanOrEquals: '<=',
    reportVariadicGreaterThan: '>', reportVariadicGreaterThanOrEquals: '>=' };
  const MONADIC = { sqrt: 'SQRT', abs: 'ABS', floor: 'INT', ceiling: 'CEILING', sin: 'SIN', cos: 'COS', tan: 'TAN',
    asin: 'ARCSIN', acos: 'ARCCOS', atan: 'ARCTAN', ln: 'LN', log: 'LOG10', 'e^': 'EXP', sign: 'SIGN' };

  function customCall(b, inputs) {
    const name = b.definition ? logoName(b.definition) : logoName(b.blockSpec);
    return inputs.length ? `${name} ${inputs.map(i => lexpr(i)).join(' ')}` : name;
  }

  function lrep(b) {
    const sel = b.selector, inp = b.inputs(), e = i => lexpr(inp[i]);
    if (b.isCustomBlock) return customCall(b, inp);
    if (INFIX[sel]) {
      const xs = largs(inp[0]);
      if (xs.length === 1) return sel === 'reportVariadicSum' ? `(SUM ${xs[0]})` : xs[0];
      return xs.map(operand).join(` ${INFIX[sel]} `);
    }
    switch (sel) {
      case 'reportGetVar': return ':' + varName(b.blockSpec);
      case 'reportDifference': return `${operand(e(0))} - ${operand(e(1))}`;
      case 'reportQuotient': return `${operand(e(0))} / ${operand(e(1))}`;
      case 'reportPower': return `POWER ${e(0)} ${e(1)}`;
      case 'reportModulus': return `MODULO ${e(0)} ${e(1)}`;
      case 'reportRound': return `ROUND ${e(0)}`;
      case 'reportMonadic': {
        const fn = choice(inp[0]).value;
        if (fn === 'neg') return `MINUS ${e(1)}`;
        if (fn === '10^') return `POWER 10 ${e(1)}`;
        if (fn === '2^') return `POWER 2 ${e(1)}`;
        if (fn === 'id') return e(1);
        return `${MONADIC[fn] || String(fn).toUpperCase()} ${e(1)}`;
      }
      case 'reportRandom': {
        const a = e(0), z = e(1);
        if (a === '0' && isNum(z)) return `RANDOM ${Number(z) + 1}`;
        if (a === '1') return `1 + RANDOM ${operand(z)}`;
        return `(RANDOM ${a} ${z})`;
      }
      case 'reportVariadicMin': return prefix('MIN', largs(inp[0]));
      case 'reportVariadicMax': return prefix('MAX', largs(inp[0]));
      case 'reportVariadicAnd': return prefix('AND', largs(inp[0]));
      case 'reportVariadicOr': return prefix('OR', largs(inp[0]));
      case 'reportNot': return `NOT ${e(0)}`;
      case 'reportBoolean': case 'reportFalse': return e(0);
      case 'reportJoinWords': return prefix('WORD', largs(inp[0]));
      case 'reportLetter': {
        const c = choice(inp[0]);
        if (c.special && c.value === 'last') return `LAST ${e(1)}`;
        if (c.special && c.value === 'random') return `PICK ${e(1)}`;
        return `ITEM ${e(0)} ${e(1)}`;
      }
      case 'reportStringSize': return `COUNT ${e(0)}`;
      case 'reportTextAttribute': return `COUNT ${e(1)}`;
      case 'reportUnicode': return `ASCII ${e(0)}`;
      case 'reportUnicodeAsLetter': return `CHAR ${e(0)}`;
      case 'reportIfElse': return `IFELSE ${e(0)} [${e(1)}] [${e(2)}]`;
      case 'reportNewList': {
        const xs = largs(inp[0]);
        const simple = inp[0] instanceof MultiArgMorph && inp[0].inputs().every(i => !(i instanceof BlockMorph));
        return simple ? `[${xs.map(x => x.replace(/^"/, '')).join(' ')}]` : prefix('LIST', xs);
      }
      case 'reportCONS': return `FPUT ${e(0)} ${e(1)}`;
      case 'reportCDR': return `BUTFIRST ${e(0)}`;
      case 'reportListItem': {
        const c = choice(inp[0]);
        if (c.special && c.value === 'last') return `LAST ${e(1)}`;
        if (c.special && c.value === 'random') return `PICK ${e(1)}`;
        return `ITEM ${e(0)} ${e(1)}`;
      }
      case 'reportListLength': return `COUNT ${e(0)}`;
      case 'reportListAttribute': {
        const a = choice(inp[0]).value;
        return a === 'length' ? `COUNT ${e(1)}` : a === 'reverse' ? `REVERSE ${e(1)}` : `${String(a).toUpperCase()} ${e(1)}`;
      }
      case 'reportListContainsItem': return `MEMBERP ${e(1)} ${e(0)}`;
      case 'reportListIsEmpty': return `EMPTYP ${e(0)}`;
      case 'reportNumbers': return `ISEQ ${e(0)} ${e(1)}`;
      case 'reportMap': case 'reportAtomicMap': return `MAP ${e(0)} ${e(1)}`;
      case 'reportKeep': case 'reportAtomicKeep': return `FILTER ${e(0)} ${e(1)}`;
      case 'reportCombine': case 'reportAtomicCombine': return `REDUCE ${e(1)} ${e(0)}`;
      case 'reifyReporter': case 'reifyPredicate': case 'reifyScript': {
        const [slot, params] = inp;
        const ps = params instanceof MultiArgMorph ? params.inputs().map(p => varName(p.evaluate())) : [];
        const nb = slot && slot.nestedBlock ? slot.nestedBlock() : null;
        const bodyText = !nb ? '' : nb instanceof ReporterBlockMorph ? lrep(nb) : lstmts(nb, '').map(s => s.trim()).join(' ');
        return ps.length ? `[[${ps.join(' ')}] ${bodyText}]` : `[${bodyText}]`;
      }
      case 'xPosition': return 'XCOR';
      case 'yPosition': return 'YCOR';
      case 'direction': return 'HEADING';
      case 'getPosition': return 'POS';
      case 'getPenDown': return 'PENDOWNP';
      case 'reportShown': return 'SHOWNP';
      case 'reportMouseX': return 'FIRST MOUSEPOS';
      case 'reportMouseY': return 'LAST MOUSEPOS';
      case 'reportMouseDown': return 'BUTTONP';
      case 'reportKeyPressed': return 'KEYP';
      case 'termInput': return e(0) === '"||' ? 'READWORD' : `(READWORD ${e(0)})`;
      case 'getLastAnswer': case 'reportLastAnswer': return ':answer';
      case 'getTimer': case 'reportTimer': return 'TIMER';
    }
    const spec = SpriteMorph.prototype.blocks[sel] ? SpriteMorph.prototype.blocks[sel].spec : sel;
    return `${spec.split(' ').filter(w => !/^[%$]/.test(w)).join('.').toUpperCase()} ${inp.map(lexpr).join(' ')}`.trim();
  }

  // [ ... ] block: one line when short, indented otherwise
  function bracket(lines, ind) {
    if (!lines.length) return '[]';
    const flat = lines.map(l => l.trim());
    if (flat.every(l => !l.includes('\n')) && flat.join(' ').length <= 48 && !flat.some(l => l.startsWith(';'))) {
      return `[${flat.join(' ')}]`;
    }
    return `[\n${lines.join('\n')}\n${ind}]`;
  }
  function lbody(slot, ind) {
    const nb = slot && slot.nestedBlock ? slot.nestedBlock() : null;
    return bracket(nb ? lstmts(nb, ind + IND) : [], ind);
  }
  function lstmts(block, ind) {
    const lines = [];
    for (let b = block; b; b = b.nextBlock ? b.nextBlock() : null) lines.push(...lstmt(b, ind));
    return lines;
  }

  function lstmt(b, ind) {
    const sel = b.selector, inp = b.inputs(), e = i => lexpr(inp[i]);
    const L = s => [ind + s];
    if (b.isCustomBlock) return L(customCall(b, inp));
    switch (sel) {
      case 'forward': return isNum(e(0)) && Number(e(0)) < 0 ? L(`BK ${-Number(e(0))}`) : L(`FD ${e(0)}`);
      case 'turn': return L(`RT ${e(0)}`);
      case 'turnLeft': return L(`LT ${e(0)}`);
      case 'setHeading': return L(`SETH ${e(0)}`);
      case 'gotoXY': return L(`SETXY ${e(0)} ${e(1)}`);
      case 'setXPosition': return L(`SETX ${e(0)}`);
      case 'setYPosition': return L(`SETY ${e(0)}`);
      case 'changeXPosition': return L(`SETX XCOR + ${operand(e(0))}`);
      case 'changeYPosition': return L(`SETY YCOR + ${operand(e(0))}`);
      case 'down': return L('PD');
      case 'up': return L('PU');
      case 'clear': return L('CLEAN');
      case 'logoClearScreen': return L('CS');
      case 'logoHome': return L('HOME');
      case 'setSize': return L(`SETPENSIZE ${e(0)}`);
      case 'changeSize': return L(`SETPENSIZE PENSIZE + ${operand(e(0))}`);
      case 'setColor': return L(`SETPENCOLOR ${e(0)}`);
      case 'floodFill': return L('FILL');
      case 'write': return L(`LABEL ${e(0)}`);
      case 'show': return L('ST');
      case 'hide': return L('HT');
      case 'termPrint': { const xs = largs(inp[0]); return L(xs.length === 1 ? `PRINT ${xs[0]}` : `(PRINT ${xs.join(' ')})`); }
      case 'termWrite': return L(`TYPE ${e(0)}`);
      case 'termClear': return L('CT');
      case 'doRepeat': return L(`REPEAT ${e(0)} ${lbody(inp[1], ind)}`);
      case 'doForever': return L(`FOREVER ${lbody(inp[0], ind)}`);
      case 'doUntil': return L(`UNTIL ${e(0)} ${lbody(inp[1], ind)}`);
      case 'doWaitUntil': return L(`UNTIL ${e(0)} []`);
      case 'doIf': {
        const rest = inp[2] instanceof MultiArgMorph ? inp[2].inputs() : [];
        if (!rest.length) return L(`IF ${e(0)} ${lbody(inp[1], ind)}`);
        // if / else if / else  ->  nested IFELSE
        const build = (cond, then, i) => {
          if (i >= rest.length) return `IF ${cond} ${then}`;
          const c2 = lexpr(rest[i]), b2 = lbody(rest[i + 1], ind);
          const elsePart = c2 === '"true' ? b2 : `[${build(c2, b2, i + 2)}]`;
          return `IFELSE ${cond} ${then} ${elsePart}`;
        };
        return L(build(e(0), lbody(inp[1], ind), 0));
      }
      case 'doIfElse': return L(`IFELSE ${e(0)} ${lbody(inp[1], ind)} ${lbody(inp[2], ind)}`);
      case 'doFor': return L(`FOR [${varName(inp[0].evaluate())} ${e(1)} ${e(2)}] ${lbody(inp[3], ind)}`);
      case 'doForEach': return L(`FOREACH ${e(1)} [[${varName(inp[0].evaluate())}] ${lbody(inp[2], ind).replace(/^\[|\]$/g, '')}]`);
      case 'doWarp': return lstmts(inp[0].nestedBlock ? inp[0].nestedBlock() : null, ind);
      case 'doWait': return L(`WAIT ${isNum(e(0)) ? Math.round(Number(e(0)) * 60) : `${operand(e(0))} * 60`}`);
      case 'doSetVar': return L(`MAKE "${varName(choice(inp[0]).value)} ${e(1)}`);
      case 'doChangeVar': {
        const n = varName(choice(inp[0]).value), v = e(1);
        return L(isNum(v) && Number(v) < 0 ? `MAKE "${n} :${n} - ${-Number(v)}` : `MAKE "${n} :${n} + ${operand(v)}`);
      }
      case 'doDeclareVariables': return L(`LOCAL [${inp[0].inputs().map(s => varName(s.evaluate())).join(' ')}]`);
      case 'doReport': return L(`OUTPUT ${e(0)}`);
      case 'doStopThis': return L(['all', 'all scenes'].includes(choice(inp[0]).value) ? 'STOPALL' : 'STOP');
      case 'doAsk': return L(`MAKE "answer (READWORD ${e(0)})`);
      case 'doRun': return L(`RUN ${e(0)}`);
      case 'doBroadcast': case 'doBroadcastAndWait': return L(`; broadcast ${e(0)} (no Logo equivalent)`);
    }
    if (b instanceof ReporterBlockMorph) return L(`SHOW ${lrep(b)}`);
    const spec = SpriteMorph.prototype.blocks[sel] ? SpriteMorph.prototype.blocks[sel].spec : sel;
    return L(`; "${spec.replace(/[%$]\w+/g, '_')}" has no Logo equivalent`);
  }

  function hatProc(b, n) {
    switch (b.selector) {
      case 'receiveGo': return ['; runs when the green flag is clicked', 'TO main'];
      case 'receiveKey': return [`; runs when the ${choice(b.inputs()[0]).value} key is pressed`, `TO key.${n}`];
      case 'receiveMessage': return [`; runs on message ${choice(b.inputs()[0]).value}`, `TO message.${n}`];
    }
    return ['; event script', `TO script.${n}`];
  }

  function toLogo(ide) {
    const out = ['; Logo version of your blocks (read-only).', '; Type Logo in the box below to run it or turn it into blocks.', ''];
    const defs = [...(ide.stage.globalBlocks || []), ...(ide.currentSprite.customBlocks || [])];
    defs.forEach(def => {
      try {
        const params = def.inputNames().map(p => ':' + varName(p)).join(' ');
        out.push(`TO ${logoName(def)}${params ? ' ' + params : ''}`);
        const top = def.body && def.body.expression;
        if (top instanceof ReporterBlockMorph) out.push(IND + 'OUTPUT ' + lrep(top));
        else if (top instanceof BlockMorph) out.push(...lstmts(top, IND));
        out.push('END', '');
      } catch (_) { /* skip */ }
    });
    const tops = ide.currentSprite.scripts.children
      .filter(m => m instanceof BlockMorph || m instanceof CommentMorph)
      .sort((a, b) => a.top() - b.top() || a.left() - b.left());
    let n = 0;
    tops.forEach(top => {
      if (top instanceof CommentMorph) {
        if (!top.block) out.push(...top.contents.text.split('\n').map(l => '; ' + l), '');
        return;
      }
      n++;
      if (top instanceof HatBlockMorph) {
        const next = top.nextBlock();
        out.push(...hatProc(top, n), ...(next ? lstmts(next, IND) : []), 'END', '');
      } else if (top instanceof ReporterBlockMorph) {
        out.push('SHOW ' + lrep(top), '');
      } else {
        out.push(...lstmts(top, ''), '');
      }
    });
    if (n === 0 && !defs.length) out.push('; Nothing here yet — try dragging "repeat", "move" and "turn" blocks!');
    return out.join('\n');
  }

  // ==================================================================
  // Logo text -> Snap! block XML
  // ==================================================================
  class LogoError extends Error {}
  const fail = msg => { throw new LogoError(msg); };
  const xesc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

  // ---------- tokenizer: brackets become nested {type:'list'} tokens ----------
  function tokenize(src) {
    const root = [], stack = [root];
    const push = t => stack[stack.length - 1].push(t);
    const DELIM = /[\s\[\]()+\-*/=<>;]/;
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      const spaceBefore = i === 0 || /\s|[\[(]/.test(src[i - 1]);
      if (c === ';') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      if (c === '[') { const l = { type: 'list', items: [] }; push(l); stack.push(l.items); i++; continue; }
      if (c === ']') { if (stack.length === 1) fail('Unexpected ]'); stack.pop(); i++; continue; }
      if (c === '(' || c === ')') { push({ type: c }); i++; continue; }
      if (c === '"') {
        let j = i + 1;
        while (j < src.length && !/[\s\[\]()]/.test(src[j])) j++;
        let v = src.slice(i + 1, j);
        if (v === '||') v = '';
        push({ type: 'quoted', v }); i = j; continue;
      }
      if (c === ':') {
        let j = i + 1;
        while (j < src.length && !DELIM.test(src[j])) j++;
        if (j === i + 1) fail('A variable name is missing after ":"');
        push({ type: 'var', v: src.slice(i + 1, j) }); i = j; continue;
      }
      const prev = stack[stack.length - 1][stack[stack.length - 1].length - 1];
      const prevIsValue = prev && ['num', 'var', 'quoted', 'list', ')'].includes(prev.type) ||
        (prev && prev.type === 'word');
      if (c === '-' && /[\d.]/.test(src[i + 1] || '') && (!prevIsValue || (spaceBefore && !/\s/.test(src[i + 1])))) {
        let j = i + 1;
        while (j < src.length && /[\d.]/.test(src[j])) j++;
        push({ type: 'num', v: Number(src.slice(i, j)) }); i = j; continue;
      }
      if ('+-*/=<>'.includes(c)) {
        const two = src.slice(i, i + 2);
        if (two === '<=' || two === '>=' || two === '<>') { push({ type: 'op', v: two }); i += 2; continue; }
        push({ type: 'op', v: c }); i++; continue;
      }
      let j = i;
      while (j < src.length && !DELIM.test(src[j])) j++;
      const w = src.slice(i, j);
      if (/^(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(w)) push({ type: 'num', v: Number(w) });
      else push({ type: 'word', v: w });
      i = j;
    }
    if (stack.length > 1) fail('Missing ] — every [ needs a matching ]');
    return root;
  }

  // ---------- XML helpers ----------
  const lit = v => `<l>${xesc(v)}</l>`;
  const blk = (sel, ...args) => `<block s="${sel}">${args.join('')}</block>`;
  const lst = items => `<list>${items.join('')}</list>`;
  const opt = o => `<l><option>${xesc(o)}</option></l>`;
  const isLitNum = x => /^<l>-?[\d.]+<\/l>$/.test(x);
  const litVal = x => Number(x.replace(/<\/?l>/g, ''));
  const negate = x => (isLitNum(x) ? lit(-litVal(x)) : blk('reportDifference', lit(0), x));

  const LOGO_COLORS = [[0, 0, 0], [0, 0, 255], [0, 160, 0], [0, 200, 200], [230, 0, 0], [200, 0, 200], [240, 220, 0], [255, 255, 255],
    [150, 90, 40], [210, 180, 140], [34, 120, 34], [127, 255, 212], [250, 128, 114], [128, 0, 128], [255, 165, 0], [128, 128, 128]];
  const NAMED = { black: 0, blue: 1, green: 2, cyan: 3, red: 4, magenta: 5, yellow: 6, white: 7, brown: 8, tan: 9,
    forest: 10, aqua: 11, salmon: 12, purple: 13, orange: 14, grey: 15, gray: 15 };
  const colorXML = ([r, g, b]) => `<color>${r},${g},${b},1</color>`;

  // ---------- primitive tables ----------
  // command: [arity, (args, ctx) => xml]
  const CMDS = {
    fd: [1, a => blk('forward', a[0])], forward: [1, a => blk('forward', a[0])],
    bk: [1, a => blk('forward', negate(a[0]))], back: [1, a => blk('forward', negate(a[0]))],
    rt: [1, a => blk('turn', a[0])], right: [1, a => blk('turn', a[0])],
    lt: [1, a => blk('turnLeft', a[0])], left: [1, a => blk('turnLeft', a[0])],
    seth: [1, a => blk('setHeading', a[0])], setheading: [1, a => blk('setHeading', a[0])],
    setxy: [2, a => blk('gotoXY', a[0], a[1])],
    setpos: [1, a => blk('gotoXY', blk('reportListItem', lit(1), a[0]), blk('reportListItem', lit(2), a[0]))],
    setx: [1, a => blk('setXPosition', a[0])], sety: [1, a => blk('setYPosition', a[0])],
    home: [0, () => blk('logoHome')], cs: [0, () => blk('logoClearScreen')], clearscreen: [0, () => blk('logoClearScreen')],
    clean: [0, () => blk('clear')],
    pu: [0, () => blk('up')], penup: [0, () => blk('up')], pd: [0, () => blk('down')], pendown: [0, () => blk('down')],
    ht: [0, () => blk('hide')], hideturtle: [0, () => blk('hide')], st: [0, () => blk('show')], showturtle: [0, () => blk('show')],
    setpensize: [1, a => blk('setSize', a[0])], setwidth: [1, a => blk('setSize', a[0])], setpw: [1, a => blk('setSize', a[0])],
    fill: [0, () => blk('floodFill')],
    label: [1, a => blk('write', a[0], lit(14))],
    print: [1, a => blk('termPrint', lst(a))], pr: [1, a => blk('termPrint', lst(a))], show: [1, a => blk('termPrint', lst(a))],
    type: [1, a => blk('termWrite', a.length === 1 ? a[0] : blk('reportJoinWords', lst(a)))],
    ct: [0, () => blk('termClear')], cleartext: [0, () => blk('termClear')],
    wait: [1, a => blk('doWait', isLitNum(a[0]) ? lit(litVal(a[0]) / 60) : blk('reportQuotient', a[0], lit(60)))],
    output: [1, a => blk('doReport', a[0])], op: [1, a => blk('doReport', a[0])],
    stop: [0, (a, ctx) => blk('doStopThis', opt(ctx.inProc ? 'this block' : 'this script'))],
    stopall: [0, () => blk('doStopThis', opt('all'))],
  };
  const R = (sel, ...pre) => a => blk(sel, ...pre, ...a);
  const typeSwitch = (x, listXML, textXML) => blk('reportIfElse', blk('reportIsA', x, opt('list')), listXML, textXML);
  // reporter: [arity, (args) => xml]
  const REPS = {
    sum: [2, a => blk('reportVariadicSum', lst(a))], product: [2, a => blk('reportVariadicProduct', lst(a))],
    difference: [2, R('reportDifference')], quotient: [2, R('reportQuotient')],
    remainder: [2, R('reportModulus')], modulo: [2, R('reportModulus')], power: [2, R('reportPower')],
    minus: [1, a => negate(a[0])],
    sqrt: [1, a => blk('reportMonadic', opt('sqrt'), a[0])], abs: [1, a => blk('reportMonadic', opt('abs'), a[0])],
    int: [1, a => blk('reportMonadic', opt('floor'), a[0])], round: [1, R('reportRound')],
    sin: [1, a => blk('reportMonadic', opt('sin'), a[0])], cos: [1, a => blk('reportMonadic', opt('cos'), a[0])],
    tan: [1, a => blk('reportMonadic', opt('tan'), a[0])], arctan: [1, a => blk('reportMonadic', opt('atan'), a[0])],
    ln: [1, a => blk('reportMonadic', opt('ln'), a[0])], log10: [1, a => blk('reportMonadic', opt('log'), a[0])],
    exp: [1, a => blk('reportMonadic', opt('e^'), a[0])],
    random: [1, a => (a.length === 2 ? blk('reportRandom', a[0], a[1])
      : blk('reportRandom', lit(0), isLitNum(a[0]) ? lit(litVal(a[0]) - 1) : blk('reportDifference', a[0], lit(1))))],
    min: [2, a => blk('reportVariadicMin', lst(a))], max: [2, a => blk('reportVariadicMax', lst(a))],
    xcor: [0, () => blk('xPosition')], ycor: [0, () => blk('yPosition')], heading: [0, () => blk('direction')],
    pos: [0, () => blk('getPosition')], pendownp: [0, () => blk('getPenDown')], shownp: [0, () => blk('reportShown')],
    and: [2, a => blk('reportVariadicAnd', lst(a))], or: [2, a => blk('reportVariadicOr', lst(a))], not: [1, R('reportNot')],
    word: [2, a => blk('reportJoinWords', lst(a))], list: [2, a => blk('reportNewList', lst(a))],
    sentence: [2, a => blk('reportConcatenatedLists', lst(a))], se: [2, a => blk('reportConcatenatedLists', lst(a))],
    item: [2, a => typeSwitch(a[1], blk('reportListItem', a[0], a[1]), blk('reportLetter', a[0], a[1]))],
    count: [1, a => typeSwitch(a[0], blk('reportListAttribute', opt('length'), a[0]), blk('reportStringSize', a[0]))],
    first: [1, a => typeSwitch(a[0], blk('reportListItem', lit(1), a[0]), blk('reportLetter', lit(1), a[0]))],
    last: [1, a => blk('reportListItem', opt('last'), a[0])],
    butfirst: [1, R('reportCDR')], bf: [1, R('reportCDR')],
    fput: [2, a => blk('reportCONS', a[0], a[1])],
    lput: [2, a => blk('reportConcatenatedLists', lst([a[1], blk('reportNewList', lst([a[0]]))]))],
    memberp: [2, a => blk('reportListContainsItem', a[1], a[0])], emptyp: [1, R('reportListIsEmpty')],
    iseq: [2, R('reportNumbers')], pick: [1, a => blk('reportListItem', opt('random'), a[0])],
    readword: [0, a => blk('termInput', a[0] || lit(''))], rw: [0, a => blk('termInput', a[0] || lit(''))],
    ascii: [1, R('reportUnicode')], char: [1, R('reportUnicodeAsLetter')],
    true: [0, () => blk('reportBoolean', '<l><bool>true</bool></l>')],
    false: [0, () => blk('reportBoolean', '<l><bool>false</bool></l>')],
  };
  const INFIX_OPS = {
    '+': (a, b) => blk('reportVariadicSum', lst([a, b])), '-': (a, b) => blk('reportDifference', a, b),
    '*': (a, b) => blk('reportVariadicProduct', lst([a, b])), '/': (a, b) => blk('reportQuotient', a, b),
    '=': (a, b) => blk('reportVariadicEquals', lst([a, b])), '<>': (a, b) => blk('reportVariadicNotEquals', lst([a, b])),
    '<': (a, b) => blk('reportVariadicLessThan', lst([a, b])), '>': (a, b) => blk('reportVariadicGreaterThan', lst([a, b])),
    '<=': (a, b) => blk('reportVariadicLessThanOrEquals', lst([a, b])), '>=': (a, b) => blk('reportVariadicGreaterThanOrEquals', lst([a, b])),
  };
  const UNSUPPORTED = { repcount: 'REPCOUNT isn\'t available — use FOR [i 1 n] [...] instead',
    define: 'Use TO … END to define procedures', bye: 'BYE is not needed here 🙂' };

  // user procedures: existing custom blocks + TO definitions in this source
  function userProcs(ide) {
    const map = new Map();
    const defs = [...(ide.stage.globalBlocks || []), ...(ide.currentSprite.customBlocks || [])];
    defs.forEach(def => {
      try {
        map.set(logoName(def), { arity: def.inputNames().length, spec: def.blockSpec(), reporter: def.type !== 'command' });
      } catch (_) { /* ignore */ }
    });
    return map;
  }

  class Parser {
    constructor(tokens, ctx) { this.t = tokens; this.i = 0; this.ctx = ctx; }
    peek() { return this.t[this.i]; }
    next() { return this.t[this.i++]; }
    done() { return this.i >= this.t.length; }

    statements() {
      const out = [];
      while (!this.done()) out.push(this.statement());
      return out;
    }

    statement() {
      const t = this.peek();
      if (t.type === '(') {
        // (PRINT a b c) style variadic command
        const save = this.i;
        this.next();
        const w = this.peek();
        if (w && w.type === 'word' && (CMDS[w.v.toLowerCase()] || this.ctx.procs.get(w.v.toLowerCase())?.reporter === false)) {
          this.next();
          const args = [];
          while (this.peek() && this.peek().type !== ')') args.push(this.expr());
          if (!this.peek()) fail('Missing )');
          this.next();
          return this.callCommand(w.v, args);
        }
        this.i = save;
        const val = this.expr();
        fail(`You don't say what to do with ${this.describe(val)}`);
      }
      if (t.type !== 'word') {
        this.expr();
        fail(`You don't say what to do with ${t.type === 'list' ? 'a list [...]' : this.tokText(t)}`);
      }
      const name = t.v.toLowerCase();
      if (name === 'to') fail('TO can only be used at the start of a line (not inside another instruction)');
      if (name === 'end') fail('END without a matching TO');
      this.next();
      const special = this.special(name);
      if (special !== undefined) return special;
      const cmd = CMDS[name];
      const proc = this.ctx.procs.get(name);
      if (cmd) return this.callCommand(name, this.args(cmd[0]));
      if (proc && !proc.reporter) return this.callCommand(name, this.args(proc.arity));
      if (REPS[name] || (proc && proc.reporter)) fail(`You don't say what to do with ${name.toUpperCase()}`);
      if (UNSUPPORTED[name]) fail(UNSUPPORTED[name]);
      fail(`I don't know how to ${t.v}`);
    }

    callCommand(nameRaw, args) {
      const name = nameRaw.toLowerCase();
      const cmd = CMDS[name];
      if (cmd) {
        if (cmd[0] > args.length) fail(`Not enough inputs to ${name.toUpperCase()}`);
        return cmd[1](args, this.ctx);
      }
      const proc = this.ctx.procs.get(name);
      if (proc) {
        if (proc.arity !== args.length) fail(`${name} needs ${proc.arity} input${proc.arity === 1 ? '' : 's'}`);
        return `<custom-block s="${xesc(proc.spec)}">${args.join('')}</custom-block>`;
      }
      fail(`I don't know how to ${nameRaw}`);
    }

    args(n) {
      const out = [];
      for (let k = 0; k < n; k++) {
        if (this.done() || this.peek().type === ')') fail(`Not enough inputs`);
        out.push(this.expr());
      }
      return out;
    }

    listTok(what) {
      const t = this.next();
      if (!t || t.type !== 'list') fail(`${what} needs a [list of instructions]`);
      return t;
    }
    body(tok) { return `<script>${new Parser(tok.items, this.ctx).statements().join('')}</script>`; }

    quotedName(what) {
      const t = this.next();
      if (!t || t.type !== 'quoted') fail(`${what} needs a quoted name, like "size`);
      return t.v;
    }

    // control structures and other forms that need raw tokens
    special(name) {
      switch (name) {
        case 'repeat': { const n = this.expr(); return blk('doRepeat', n, this.body(this.listTok('REPEAT'))); }
        case 'forever': return blk('doForever', this.body(this.listTok('FOREVER')));
        case 'if': {
          const c = this.expr(), then = this.body(this.listTok('IF'));
          if (this.peek() && this.peek().type === 'list') return blk('doIfElse', c, then, this.body(this.next()));
          return blk('doIf', c, then, '<list></list>');
        }
        case 'ifelse': { const c = this.expr(); const a = this.body(this.listTok('IFELSE')); return blk('doIfElse', c, a, this.body(this.listTok('IFELSE'))); }
        case 'until': { const c = this.expr(); return blk('doUntil', c, this.body(this.listTok('UNTIL'))); }
        case 'while': { const c = this.expr(); return blk('doUntil', blk('reportNot', c), this.body(this.listTok('WHILE'))); }
        case 'for': {
          const ctl = this.listTok('FOR');
          const p = new Parser(ctl.items, this.ctx);
          const v = p.next();
          if (!v || v.type !== 'word') fail('FOR needs a variable name, like FOR [i 1 10] [...]');
          const from = p.expr(), to = p.expr();
          if (!p.done()) {
            const step = p.expr();
            if (step !== lit(1)) fail('FOR with a step other than 1 is not supported');
          }
          return blk('doFor', lit(v.v), from, to, this.body(this.listTok('FOR')));
        }
        case 'make': {
          const n = this.quotedName('MAKE');
          this.ctx.made.add(n);
          return blk('doSetVar', lit(n), this.expr());
        }
        case 'localmake': {
          const n = this.quotedName('LOCALMAKE');
          this.ctx.locals.add(n);
          return blk('doDeclareVariables', lst([lit(n)])) + blk('doSetVar', lit(n), this.expr());
        }
        case 'local': {
          const t = this.next();
          const names = t && t.type === 'quoted' ? [t.v] : t && t.type === 'list' ? t.items.map(x => String(x.v)) : fail('LOCAL needs "name or [names]');
          names.forEach(n => this.ctx.locals.add(n));
          return blk('doDeclareVariables', lst(names.map(lit)));
        }
        case 'setpc': case 'setpencolor': case 'setcolor': {
          const t = this.peek();
          let rgb = null;
          if (t && t.type === 'num') { this.next(); rgb = LOGO_COLORS[((Math.round(t.v) % 16) + 16) % 16]; }
          else if (t && t.type === 'quoted' && NAMED[t.v.toLowerCase()] !== undefined) { this.next(); rgb = LOGO_COLORS[NAMED[t.v.toLowerCase()]]; }
          else if (t && t.type === 'list' && t.items.length === 3 && t.items.every(x => x.type === 'num')) {
            this.next();
            rgb = t.items.map(x => Math.max(0, Math.min(255, Math.round(x.v))));
          }
          if (!rgb) fail('SETPENCOLOR needs a number 0–15, a color name like "red, or [r g b]');
          return blk('setColor', colorXML(rgb));
        }
        case 'run': return new Parser(this.listTok('RUN').items, this.ctx).statements().join('');
      }
      return undefined;
    }

    // ---------- expressions ----------
    expr() { return this.compare(); }
    compare() {
      let left = this.additive();
      while (this.peek() && this.peek().type === 'op' && ['=', '<', '>', '<=', '>=', '<>'].includes(this.peek().v)) {
        const op = this.next().v;
        left = INFIX_OPS[op](left, this.additive());
      }
      return left;
    }
    additive() {
      let left = this.multiplicative();
      while (this.peek() && this.peek().type === 'op' && (this.peek().v === '+' || this.peek().v === '-')) {
        const op = this.next().v;
        left = INFIX_OPS[op](left, this.multiplicative());
      }
      return left;
    }
    multiplicative() {
      let left = this.unary();
      while (this.peek() && this.peek().type === 'op' && (this.peek().v === '*' || this.peek().v === '/')) {
        const op = this.next().v;
        left = INFIX_OPS[op](left, this.unary());
      }
      return left;
    }
    unary() {
      const t = this.peek();
      if (t && t.type === 'op' && t.v === '-') { this.next(); return negate(this.unary()); }
      return this.primary();
    }
    primary() {
      const t = this.next();
      if (!t) fail('Not enough inputs');
      switch (t.type) {
        case 'num': return lit(t.v);
        case 'quoted': return lit(t.v);
        case 'var': return `<block var="${xesc(t.v)}"/>`;
        case 'list': return this.dataList(t);
        case '(': {
          const w = this.peek();
          if (w && w.type === 'word' && (REPS[w.v.toLowerCase()] || this.ctx.procs.has(w.v.toLowerCase()))) {
            // (SUM 1 2 3) / (RANDOM 1 6) / (WORD "a "b "c)
            this.next();
            const args = [];
            while (this.peek() && this.peek().type !== ')') args.push(this.expr());
            if (!this.peek()) fail('Missing )');
            this.next();
            return this.callReporter(w.v, args, true);
          }
          const v = this.expr();
          if (!this.peek() || this.peek().type !== ')') fail('Missing )');
          this.next();
          return v;
        }
        case 'word': {
          const name = t.v.toLowerCase();
          if (REPS[name]) return this.callReporter(name, this.args(REPS[name][0]));
          const proc = this.ctx.procs.get(name);
          if (proc && proc.reporter) return this.callReporter(name, this.args(proc.arity));
          if (proc || CMDS[name] || ['repeat', 'if', 'ifelse', 'forever', 'make', 'for'].includes(name)) fail(`${t.v} doesn't output a value`);
          if (UNSUPPORTED[name]) fail(UNSUPPORTED[name]);
          fail(`I don't know how to ${t.v}`);
        }
      }
      fail(`Unexpected ${this.tokText(t)}`);
    }
    callReporter(nameRaw, args, variadic) {
      const name = nameRaw.toLowerCase();
      if (REPS[name]) {
        if (!variadic && REPS[name][0] > args.length) fail(`Not enough inputs to ${name.toUpperCase()}`);
        return REPS[name][1](args);
      }
      const proc = this.ctx.procs.get(name);
      if (proc.arity !== args.length) fail(`${name} needs ${proc.arity} input${proc.arity === 1 ? '' : 's'}`);
      return `<custom-block s="${xesc(proc.spec)}">${args.join('')}</custom-block>`;
    }
    dataList(t) {
      const item = x => (x.type === 'list' ? this.dataList(x) : lit(x.type === 'quoted' ? '"' + x.v : x.type === 'var' ? ':' + x.v : x.type === '(' || x.type === ')' ? x.type : x.v));
      return blk('reportNewList', lst(t.items.map(item)));
    }
    tokText(t) { return t.type === 'list' ? '[...]' : t.type === 'var' ? ':' + t.v : t.type === 'quoted' ? '"' + t.v : String(t.v ?? t.type); }
    describe() { return 'that value'; }
  }

  // split top-level tokens into TO … END definitions and plain instructions
  function compile(ide, src) {
    const tokens = tokenize(src);
    const procs = userProcs(ide);
    const chunks = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type === 'word' && t.v.toLowerCase() === 'to') {
        const nameTok = tokens[i + 1];
        if (!nameTok || nameTok.type !== 'word') fail('TO needs a procedure name, like TO square :size');
        const name = nameTok.v.toLowerCase();
        if (CMDS[name] || REPS[name] || ['repeat', 'if', 'ifelse', 'to', 'end', 'make', 'for'].includes(name)) fail(`${nameTok.v} is already a Logo word — pick another name`);
        let j = i + 2;
        const params = [];
        while (j < tokens.length && tokens[j].type === 'var') params.push(tokens[j++].v);
        const start = j;
        while (j < tokens.length && !(tokens[j].type === 'word' && tokens[j].v.toLowerCase() === 'end')) j++;
        if (j >= tokens.length) fail(`TO ${nameTok.v} is missing its END`);
        const bodyToks = tokens.slice(start, j);
        const flat = toks => toks.flatMap(x => (x.type === 'list' ? flat(x.items) : [x]));
        const reporter = flat(bodyToks).some(x => x.type === 'word' && ['output', 'op'].includes(x.v.toLowerCase()));
        const spec = [name, ...params.map(() => '%s')].join(' ');
        procs.set(name, { arity: params.length, spec, reporter });
        chunks.push({ kind: 'to', name, params, bodyToks, reporter });
        i = j;
      } else {
        const last = chunks[chunks.length - 1];
        if (last && last.kind === 'run') last.toks.push(t); else chunks.push({ kind: 'run', toks: [t] });
      }
    }
    const made = new Set(), locals = new Set();
    const defs = [], stmts = [];
    chunks.forEach(ch => {
      if (ch.kind === 'to') {
        const ctx = { procs, made: new Set(), locals: new Set(ch.params), inProc: true };
        const body = new Parser(ch.bodyToks, ctx).statements().join('');
        ctx.made.forEach(n => { if (!ctx.locals.has(n)) made.add(n); });
        const s = [ch.name, ...ch.params.map(p => `%'${p}'`)].join(' ');
        defs.push(`<block-definition s="${xesc(s)}" type="${ch.reporter ? 'reporter' : 'command'}" category="${CAT}">` +
          `<header></header><code></code><translations></translations><inputs>${ch.params.map(() => '<input type="%s"></input>').join('')}</inputs>` +
          `<script>${body}</script></block-definition>`);
      } else {
        const ctx = { procs, made: new Set(), locals, inProc: false };
        stmts.push(...new Parser(ch.toks, ctx).statements());
        ctx.made.forEach(n => made.add(n));
      }
    });
    return { defs, stmts, made, names: chunks.filter(c => c.kind === 'to').map(c => c.name) };
  }

  // ---------- applying compiled code to the IDE ----------
  function ensureGlobals(ide, names) {
    const sprite = ide.currentSprite;
    let added = false;
    names.forEach(n => {
      const exists = ide.globalVariables.vars[n] || (sprite.variables && sprite.variables.vars[n]);
      if (!exists) { ide.globalVariables.addVar(n, 0); added = true; }
    });
    if (added) { ide.flushBlocksCache('variables'); ide.refreshPalette(); }
  }

  function importDefs(ide, prog) {
    if (!prog.defs.length) return;
    ide.rawOpenBlocksString(`<blocks app="SnapDojo Logo" version="2">${prog.defs.join('')}</blocks>`, 'Logo', true);
    ide.flushPaletteCache();
    ide.refreshEmptyCategories();
    ide.refreshPalette();
  }

  function scriptToBlock(ide, stmts) {
    const ser = ide.serializer;
    const sprite = ide.currentSprite;
    // resolve custom blocks against the live stage (the serializer may still
    // hold the scene of an earlier project load)
    const prevScene = ser.scene;
    ser.scene = { stage: ide.stage, targetStage: ide.stage };
    let block;
    try {
      block = ser.loadScript(ser.parse(`<script>${stmts.join('')}</script>`), sprite);
    } finally {
      ser.scene = prevScene;
    }
    if (!block) fail('Nothing to run');
    return block;
  }

  function markChanged(ide) {
    if (typeof ide.recordUnsavedChanges === 'function') ide.recordUnsavedChanges();
  }

  function execute(ide, src) {
    const prog = compile(ide, src);
    ensureGlobals(ide, prog.made);
    importDefs(ide, prog);
    if (prog.defs.length) markChanged(ide);
    if (prog.stmts.length) {
      const block = scriptToBlock(ide, prog.stmts);
      ide.stage.threads.startProcess(block, ide.currentSprite);
    }
    return prog.names.length ? `${prog.names.join(', ')} defined (find ${prog.names.length > 1 ? 'them' : 'it'} in the Logo blocks)` : '';
  }

  function toBlocks(ide, src) {
    const prog = compile(ide, src);
    ensureGlobals(ide, prog.made);
    importDefs(ide, prog);
    if (prog.stmts.length) {
      const block = scriptToBlock(ide, prog.stmts);
      const scripts = ide.currentSprite.scripts;
      const bottom = scripts.children.filter(m => m instanceof BlockMorph || m instanceof CommentMorph)
        .reduce((y, m) => Math.max(y, m.fullBounds ? m.fullBounds().bottom() : m.bottom()), scripts.top() + 10);
      scripts.add(block);
      block.setPosition(new Point(scripts.left() + 20, bottom + 20));
      scripts.adjustBounds();
      block.scrollIntoView?.();
    }
    markChanged(ide);
    const parts = [];
    if (prog.names.length) parts.push(`defined ${prog.names.join(', ')}`);
    if (prog.stmts.length) parts.push('added the script to your blocks');
    return parts.length ? parts.join(' and ') + ' ✔' : '';
  }

  // ---------- highlighting ----------
  const KEYWORDS = /^(TO|END|REPEAT|FOREVER|IF|IFELSE|UNTIL|WHILE|FOR|FOREACH|MAKE|LOCAL|LOCALMAKE|OUTPUT|STOP|STOPALL|RUN)$/i;
  const TURTLE = /^(FD|BK|RT|LT|SETH|SETXY|SETX|SETY|HOME|CS|CLEAN|PU|PD|HT|ST|SETPENSIZE|SETPENCOLOR|FILL|LABEL|PRINT|TYPE|SHOW|CT|WAIT)$/i;
  function highlight(code) {
    const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    return code.split('\n').map(line => {
      const ci = line.indexOf(';');
      const main = ci >= 0 ? line.slice(0, ci) : line, comment = ci >= 0 ? line.slice(ci) : '';
      const html = main.replace(/("[^\s\[\]()]*)|(:[^\s\[\]()+\-*/=<>]+)|(-?\b\d+(?:\.\d+)?\b)|([A-Za-z][\w.?]*)|([^"\w:]+)/g,
        (m, q, v, n, w, other) => {
          if (q) return `<span class="str">${esc(q)}</span>`;
          if (v) return `<span class="dec">${esc(v)}</span>`;
          if (n) return `<span class="num">${esc(n)}</span>`;
          if (w) return KEYWORDS.test(w) ? `<span class="kw">${esc(w)}</span>` : TURTLE.test(w) ? `<span class="fn">${esc(w)}</span>` : esc(w);
          return esc(other || m);
        });
      return html + (comment ? `<span class="com">${esc(comment)}</span>` : '');
    }).join('\n');
  }

  window.SnapLogo = { toLogo, execute, toBlocks, highlight, compile, tokenize };
})();
