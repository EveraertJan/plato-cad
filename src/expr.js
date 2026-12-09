// Tiny safe expression evaluator: numbers, + - * / ^ ( ), parameter names, a few functions.
const FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max, round: Math.round,
  floor: Math.floor, ceil: Math.ceil,
  sin: (d) => Math.sin((d * Math.PI) / 180), cos: (d) => Math.cos((d * Math.PI) / 180),
  tan: (d) => Math.tan((d * Math.PI) / 180),
};
const CONSTS = { pi: Math.PI };

function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      if (s[j] === 'e' || s[j] === 'E') { j++; if (s[j] === '-' || s[j] === '+') j++; while (/[0-9]/.test(s[j])) j++; }
      const v = Number(s.slice(i, j));
      if (!isFinite(v)) throw new Error(`Bad number "${s.slice(i, j)}"`);
      out.push({ t: 'n', v }); i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < s.length && /[A-Za-z_0-9]/.test(s[j])) j++;
      out.push({ t: 'id', v: s.slice(i, j) }); i = j; continue;
    }
    if ('+-*/^(),'.includes(c)) { out.push({ t: c }); i++; continue; }
    throw new Error(`Unexpected "${c}"`);
  }
  return out;
}

export function evaluate(src, scope = {}) {
  if (typeof src === 'number') return src;
  const str = String(src ?? '').trim();
  if (str === '') throw new Error('Empty value');
  const tk = tokenize(str);
  let p = 0;
  const peek = () => tk[p];
  const eat = (t) => { if (!tk[p] || tk[p].t !== t) throw new Error(`Expected "${t}"`); return tk[p++]; };
  function expr() { let v = term(); while (peek() && (peek().t === '+' || peek().t === '-')) { const o = tk[p++].t; const r = term(); v = o === '+' ? v + r : v - r; } return v; }
  function term() { let v = unary(); while (peek() && (peek().t === '*' || peek().t === '/')) { const o = tk[p++].t; const r = unary(); v = o === '*' ? v * r : v / r; } return v; }
  function unary() { if (peek() && peek().t === '-') { p++; return -unary(); } if (peek() && peek().t === '+') { p++; return unary(); } return pow(); }
  function pow() { const b = atom(); if (peek() && peek().t === '^') { p++; return b ** unary(); } return b; }
  function atom() {
    const t = peek();
    if (!t) throw new Error('Unexpected end');
    if (t.t === 'n') { p++; return t.v; }
    if (t.t === '(') { p++; const v = expr(); eat(')'); return v; }
    if (t.t === 'id') {
      p++;
      if (peek() && peek().t === '(') {
        const f = FUNCS[t.v.toLowerCase()];
        if (!f) throw new Error(`Unknown function "${t.v}"`);
        p++; const args = [];
        if (peek() && peek().t !== ')') { args.push(expr()); while (peek() && peek().t === ',') { p++; args.push(expr()); } }
        eat(')');
        return f(...args);
      }
      if (t.v in scope) return scope[t.v];
      if (t.v.toLowerCase() in CONSTS) return CONSTS[t.v.toLowerCase()];
      throw new Error(`Unknown parameter "${t.v}"`);
    }
    throw new Error(`Unexpected "${t.t}"`);
  }
  const v = expr();
  if (p !== tk.length) throw new Error('Unexpected text after value');
  if (!isFinite(v)) throw new Error('Result is not a number');
  return v;
}

// Evaluate the parameter list in order. Returns {scope, errors: {name: msg}}
export function evalParams(params) {
  const scope = {}, errors = {};
  for (const prm of params) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(prm.name)) { errors[prm.name] = 'Name: letters, digits, _ only'; continue; }
    try { scope[prm.name] = evaluate(prm.expr, scope); } catch (e) { errors[prm.name] = e.message; }
  }
  return { scope, errors };
}
