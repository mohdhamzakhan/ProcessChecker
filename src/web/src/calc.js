// A small, safe calculator (no eval). Same rules as the server.
const FUNCS = { round: [1, 2], floor: [1, 1], ceil: [1, 1], abs: [1, 1], min: [2, 10], max: [2, 10] };

export const roundHalfUp = (x, n) => {
    const p = 10 ** n;
    return (Math.sign(x) * Math.round(Math.abs(x) * p)) / p;
};

export function numberFrom(raw) {
    if (raw === null || raw === undefined || typeof raw === "boolean") return null;
    const t = String(raw).trim();
    return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

function tokenize(src) {
    if (src.length > 300) throw new Error("The formula is too long (300 characters)");
    const out = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (/\s/.test(c)) { i++; continue; }
        if (/[0-9.]/.test(c)) {
            const m = /^[0-9.]+/.exec(src.slice(i))[0];
            if (!/^(\d+(\.\d+)?|\.\d+)$/.test(m)) throw new Error(`"${m}" is not a valid number`);
            out.push({ t: "num", v: parseFloat(m), text: m }); i += m.length; continue;
        }
        if (/[A-Za-z_]/.test(c)) {
            const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i))[0];
            out.push({ t: "id", v: m, text: m }); i += m.length; continue;
        }
        if ("+-*/%(),".includes(c)) { out.push({ t: c, text: c }); i++; continue; }
        throw new Error(`The character "${c}" is not allowed`);
    }
    return out;
}

function arith(op, a, b) {
    switch (op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return b === 0 ? null : a / b;
        default: return b === 0 ? null : a % b;
    }
}

function callFn(name, v) {
    if (v.some((x) => x == null)) return null;
    switch (name) {
        case "round": return roundHalfUp(v[0], Math.min(8, Math.max(0, Math.trunc(v[1] ?? 0))));
        case "floor": return Math.floor(v[0]);
        case "ceil": return Math.ceil(v[0]);
        case "abs": return Math.abs(v[0]);
        case "min": return Math.min(...v);
        default: return Math.max(...v);
    }
}

function compile(src) {
    const toks = tokenize(src);
    const names = [];
    let p = 0;
    let depth = 0;
    const peek = () => toks[p];
    const next = () => toks[p++];

    function primary() {
        const t = next();
        if (!t) throw new Error("The formula ends too early");
        if (t.t === "num") return () => t.v;
        if (t.t === "(") {
            if (++depth > 40) throw new Error("Too many brackets");
            const e = expr();
            if (next()?.t !== ")") throw new Error('A closing bracket ")" is missing');
            depth--;
            return e;
        }
        if (t.t === "id") {
            if (peek()?.t === "(") {
                const name = t.v.toLowerCase();
                const lim = FUNCS[name];
                if (!lim) throw new Error(`Unknown function "${t.v}". Use round, floor, ceil, abs, min or max`);
                next();
                const args = [];
                if (peek()?.t !== ")") {
                    args.push(expr());
                    while (peek()?.t === ",") { next(); args.push(expr()); }
                }
                if (next()?.t !== ")") throw new Error(`A closing bracket ")" is missing after ${t.v}`);
                if (args.length < lim[0] || args.length > lim[1])
                    throw new Error(`${t.v} needs ${lim[0]}${lim[1] !== lim[0] ? ` to ${lim[1]}` : ""} value(s)`);
                return (lk) => callFn(name, args.map((a) => a(lk)));
            }
            names.push(t.v);
            return (lk) => lk(t.v);
        }
        throw new Error(`Something does not belong here: "${t.text}"`);
    }

    function unary() {
        if (peek()?.t === "-") { next(); const e = unary(); return (lk) => { const v = e(lk); return v == null ? null : -v; }; }
        if (peek()?.t === "+") { next(); return unary(); }
        return primary();
    }

    function bin(sub, ops) {
        let left = sub();
        while (peek() && ops.includes(peek().t)) {
            const op = next().t;
            const right = sub();
            const l = left;
            left = (lk) => { const a = l(lk); const b = right(lk); return a == null || b == null ? null : arith(op, a, b); };
        }
        return left;
    }

    function term() { return bin(unary, ["*", "/", "%"]); }
    function expr() { return bin(term, ["+", "-"]); }

    const run = expr();
    if (p < toks.length) throw new Error(`Something does not belong here: "${toks[p].text}"`);
    return { run, names };
}

/** "" when the formula is fine, otherwise the reason. */
export function validate(src) {
    if (!String(src || "").trim()) return "The formula is empty";
    try { compile(src); return ""; } catch (e) { return e.message; }
}

/** The names a formula uses, or null when the formula is not valid. */
export function identifiers(src) {
    try { return [...new Set(compile(src).names)]; } catch { return null; }
}

/** A number, or null when something is missing, the formula is not valid, or it divides by zero. */
export function evaluate(src, lookup) {
    try { const v = compile(src).run(lookup); return Number.isFinite(v) ? v : null; } catch { return null; }
}