// "show only if" rules, with the same meaning as on the server
const PLACE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export const toText = (v) =>
    v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "true" : "false") : Array.isArray(v) ? v.join(", ") : String(v);

const toNum = (s) => (/^-?\d+(\.\d+)?$/.test(String(s).trim()) ? Number(String(s).trim()) : null);
const items = (s) => String(s).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
const lower = (s) => String(s).toLowerCase();

function same(a, b) {
    const x = toNum(a), y = toNum(b);
    return x !== null && y !== null ? x === y : lower(a) === lower(b);
}

function compare(a, b) {
    const x = toNum(a), y = toNum(b);
    if (x !== null && y !== null) return x - y;
    const iso = /^\d{4}-\d{2}-\d{2}/;
    if (iso.test(a) && iso.test(b)) return Date.parse(a) - Date.parse(b);
    return lower(a) < lower(b) ? -1 : lower(a) > lower(b) ? 1 : 0;
}

function check(c, valueOf) {
    const actual = toText(valueOf((c.field || "").trim())).trim();
    const expected = String(c.value ?? "").replace(PLACE, (_, t) => toText(valueOf(t.trim()))).trim();
    switch (c.op) {
        case "empty": return actual === "";
        case "notempty": return actual !== "";
        case "eq": return same(actual, expected);
        case "ne": return !same(actual, expected);
        case "contains": return lower(actual).includes(lower(expected));
        case "notcontains": return !lower(actual).includes(lower(expected));
        case "in": return items(expected).some((x) => same(actual, x));
        case "notin": return !items(expected).some((x) => same(actual, x));
        case "has": return items(actual).some((x) => same(x, expected));
        case "nothas": return !items(actual).some((x) => same(x, expected));
        case "gt": return actual !== "" && expected !== "" && compare(actual, expected) > 0;
        case "gte": return actual !== "" && expected !== "" && compare(actual, expected) >= 0;
        case "lt": return actual !== "" && expected !== "" && compare(actual, expected) < 0;
        case "lte": return actual !== "" && expected !== "" && compare(actual, expected) <= 0;
        default: return false;
    }
}

export const hasRule = (r) => !!r && Array.isArray(r.conditions) && r.conditions.length > 0;

export function evalRule(rule, valueOf) {
    if (!hasRule(rule)) return true;
    const any = rule.match === "any";
    for (const c of rule.conditions) {
        const ok = check(c, valueOf);
        if (any && ok) return true;
        if (!any && !ok) return false;
    }
    return !any;
}

/** Works out which fields are hidden. `eff` = the values with every hidden field blanked. */
export function computeVisibility(fields, values, context) {
    const eff = { ...values };
    const hidden = new Set();
    const find = (obj, name) => Object.keys(obj || {}).find((k) => k.toLowerCase() === name.toLowerCase());

    const valueOf = (name) => {
        const k = find(eff, name);
        if (k !== undefined) return toText(eff[k]);
        const c = find(context, name);
        return c === undefined ? "" : toText(context[c]);
    };

    let sectionHidden = false;
    fields.forEach((f) => {
        if (f.type === "heading") { sectionHidden = hasRule(f.showIf) && !evalRule(f.showIf, valueOf); return; }
        if (sectionHidden || (hasRule(f.showIf) && !evalRule(f.showIf, valueOf))) {
            hidden.add(f.name);
            if (f.type === "checkbox") eff[f.name] = false;
            else if (f.type === "checklist") eff[f.name] = [];
            else if (f.type === "daterange") { eff[`${f.name}_from`] = ""; eff[`${f.name}_to`] = ""; }
            else if (f.type !== "calc") eff[f.name] = "";
            else if (f.type === "cascade") (f.levels || []).forEach((l) => { eff[l.name] = ""; });
        }
    });
    return { hidden, eff };
}