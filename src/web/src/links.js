import { evaluate, numberFrom } from "./calc"
const PLACE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const ARITH = /^([\w.\-]+?)\s*([+-])\s*(\d+)$/;

// case-insensitive lookup: Oracle returns ID, the template may say {{id}}
function lookup(data, name) {
    const key = Object.keys(data || {}).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key === undefined) return undefined;
    const v = data[key];
    if (v === null || v === undefined) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
}

// {{id}} -> the value; {{id+1}} keeps whole numbers exact; anything else is worked out as math
function resolve(data, token) {
    const direct = lookup(data, token);
    if (direct !== undefined) return direct;

    const m = ARITH.exec(token);
    if (m) {
        const base = lookup(data, m[1]);
        if (base !== undefined && /^-?\d+$/.test(base.trim())) {
            const n = BigInt(base.trim());
            const delta = BigInt(m[3]);
            return String(m[2] === "+" ? n + delta : n - delta);
        }
    }
    const v = evaluate(token, (name) => numberFrom(lookup(data, name)));
    return v === null ? undefined : String(Math.round(v * 1e6) / 1e6);
}

/** Fills a link template. Values are URL-encoded; empty or unknown ones are listed in `missing`. */
export function buildLink(template, data) {
    const missing = [];
    const url = (template || "").trim().replace(PLACE, (_, raw) => {
        const token = raw.trim();
        const v = resolve(data, token);
        if (v === undefined || v === "") {
            if (!missing.includes(token)) missing.push(token);
            return "";
        }
        return encodeURIComponent(v);
    });
    const valid = missing.length === 0 && /^https?:\/\/[^\s]+$/i.test(url);
    return { url, missing, valid };
}