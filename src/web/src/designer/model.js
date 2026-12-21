import { identifiers, validate as validateFormula } from "../calc";
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const OPS = {
    eq: { label: "is equal to", short: "=", needsValue: true, not: "ne" },
    ne: { label: "is not equal to", short: "≠", needsValue: true, not: "eq" },
    gt: { label: "is greater than", short: ">", needsValue: true, not: "lte" },
    gte: { label: "is greater than or equal to", short: "≥", needsValue: true, not: "lt" },
    lt: { label: "is less than", short: "<", needsValue: true, not: "gte" },
    lte: { label: "is less than or equal to", short: "≤", needsValue: true, not: "gt" },
    contains: { label: "contains", short: "contains", needsValue: true, not: "notcontains" },
    notcontains: { label: "does not contain", short: "doesn't contain", needsValue: true, not: "contains" },
    in: { label: "is one of (comma separated)", short: "is one of", needsValue: true, not: "notin" },
    notin: { label: "is none of (comma separated)", short: "is none of", needsValue: true, not: "in" },
    empty: { label: "is empty", short: "is empty", needsValue: false, not: "notempty" },
    notempty: { label: "is not empty", short: "is filled in", needsValue: false, not: "empty" },
    has: { label: "includes the choice", short: "includes", needsValue: true, not: "nothas" },
    nothas: { label: "does not include the choice", short: "doesn't include", needsValue: true, not: "has" },
};

export const condSummary = (r) =>
    (r?.conditions || [])
        .map((c) => `${c.field || "?"} ${OPS[c.op]?.short || c.op}${OPS[c.op]?.needsValue ? ` ${c.value}` : ""}`)
        .join(r?.match === "any" ? " or " : " and ");

/** The else: not(all of A) = any of the opposites, not(any of A) = all of the opposites. */
export const invertConditions = (r) => ({
    match: r.match === "any" ? "all" : "any",
    conditions: r.conditions.map((c) => ({ ...c, uid: uid(), op: OPS[c.op]?.not || c.op })),
});

export const STEP_TYPES = {
    Form: { label: "Form", icon: "form", color: "#2563eb", hint: "Collect details from a person" },
    Approval: { label: "Approval", icon: "approval", color: "#059669", hint: "Email approvers and wait" },
    Dispatch: { label: "Send to supplier", icon: "send", color: "#7c3aed", hint: "Email the collected data" },
    Upload: { label: "Upload file", icon: "upload", color: "#d97706", hint: "Person uploads a confirmation" },
    DataFetch: { label: "Fetch data", icon: "database", color: "#0891b2", hint: "Read rows from a database" },
    Notify: { label: "Notify", icon: "bell", color: "#e11d48", hint: "Send an email notice" },
    Link: { label: "Document link", icon: "link", color: "#0d9488", hint: "Build a link to a file or page" },
    Decision: { label: "If / Else", icon: "branch", color: "#ea580c", hint: "Two paths: one when a condition is true, one when it is not" },
    End: { label: "End request", icon: "stop", color: "#64748b", hint: "Close the request here, so nothing stays open" },
    Parallel: { label: "Parallel", icon: "parallel", color: "#0ea5e9", hint: "Several paths at the same time. Continues when all are done" },
    Serial: { label: "Serial number", icon: "hash", color: "#0f766e", hint: "Take the next number of a running series, with a prefix and a suffix" },
};

export const STEP_ORDER = ["Form", "Upload", "Approval", "Decision", "Parallel", "End", "Serial", "Dispatch", "Notify", "DataFetch"];

export const STEP_GROUPS = [
    { label: "Collect", types: ["Form", "Upload"] },
    { label: "Decide", types: ["Approval", "Decision", "Parallel", "End"] },
    { label: "Communicate", types: ["Dispatch", "Notify"] },
    { label: "Data", types: ["DataFetch", "Serial"] },
];

export const CHOICE_TYPES = ["select", "radio", "checklist"];

export const FIELD_TYPES = {
    text: { label: "Text", icon: "type" },
    textarea: { label: "Text area", icon: "align" },
    number: { label: "Number", icon: "hash" },
    calc: { label: "Calculation", icon: "calculator" },
    date: { label: "Date", icon: "calendar" },
    daterange: { label: "Date range", icon: "calendar" },
    time: { label: "Time", icon: "clock" },
    select: { label: "Dropdown", icon: "dropdown" },
    cascade: { label: "Dependent dropdowns", icon: "branch" },
    radio: { label: "Radio buttons", icon: "radio" },
    checklist: { label: "Checkbox list", icon: "listcheck" },
    department: { label: "Department", icon: "users" },
    checkbox: { label: "Checkbox", icon: "checksq" },
    file: { label: "File upload", icon: "upload" },
    heading: { label: "Section title", icon: "menu" },
    lookup: { label: "List from database", icon: "database" },
};
export const FIELD_ORDER = ["text", "textarea", "number", "calc", "date", "daterange", "time",
    "select", "cascade", "lookup", "radio", "checklist", "department", "checkbox", "file", "heading"];
export const slugKey = (s) =>
    (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export const slugName = (s) =>
    (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
        .replace(/^(\d)/, "f_$1").slice(0, 60);

/* ---------- dependent dropdowns (the choices are typed in the designer) ---------- */
export const allNames = (fields) =>
    new Set((fields || []).flatMap((f) => [f.name, ...(f.levels || []).map((l) => l.name)])
        .map((x) => String(x || "").toLowerCase()));

export function cascadeDefaults(fields) {
    const taken = allNames(fields);
    const a = unique("level_1", taken, "_");
    taken.add(a);
    const b = unique("level_2", taken, "_");
    return {
        levels: [
            { name: a, label: "Level 1", nameAuto: true, column: "" },
            { name: b, label: "Level 2", nameAuto: true, column: "" },
        ],
        treeText: "Option A\n  Item A1\n  Item A2\nOption B\n  Item B1",
        sourceKind: "typed",
        src: { connection: "", schema: "", query: "" },
    };
}

/** Turns the typed choices into a tree. Two styles: indented lines, or one path per line (A > B > C, or tab-separated). */
export function parseTree(text, maxDepth) {
    const root = [];
    const errors = [];
    let count = 0;
    const stack = [{ indent: -1, kids: root, depth: -1 }];
    const find = (kids, name) => kids.find((k) => k.name.toLowerCase() === name.toLowerCase());
    const make = (kids, name, line) => {
        if (name.length > 100) { errors.push(`Line ${line}: "${name.slice(0, 30)}…" is longer than 100 characters.`); return null; }
        if (++count > 3000) {
            if (count === 3001) errors.push("There are more than 3000 choices. Use a list from a database for a list this big.");
            return null;
        }
        const node = { name, children: [] };
        kids.push(node);
        return node;
    };

    String(text || "").replace(/\r/g, "").split("\n").forEach((raw, i) => {
        const line = i + 1;
        if (!raw.trim()) return;

        // a whole path on one line, or a row pasted from a spreadsheet
        if (!/^\s/.test(raw) && (raw.includes("\t") || raw.includes(" > "))) {
            const parts = raw.split(raw.includes("\t") ? "\t" : ">").map((x) => x.trim()).filter(Boolean);
            if (parts.length > maxDepth) { errors.push(`Line ${line}: it has more levels than the ${maxDepth} you defined.`); return; }
            let kids = root;
            for (const p of parts) {
                let n = find(kids, p);
                if (!n) { n = make(kids, p, line); if (!n) return; }
                kids = n.children;
            }
            stack.length = 1;
            return;
        }

        const expanded = raw.replace(/\t/g, "    ");
        const indent = expanded.length - expanded.trimStart().length;
        const name = expanded.trim();
        while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
        const parent = stack[stack.length - 1];
        const depth = parent.depth + 1;
        if (depth >= maxDepth) { errors.push(`Line ${line}: "${name}" is deeper than the ${maxDepth} levels.`); return; }
        if (find(parent.kids, name)) { errors.push(`Line ${line}: "${name}" is listed twice under the same parent.`); return; }
        const node = make(parent.kids, name, line);
        if (!node) return;
        stack.push({ indent, kids: node.children, depth });
    });
    return { tree: root, errors, count };
}

export function treeToText(tree) {
    const walk = (nodes, d) => (nodes || []).map((n) => "  ".repeat(d) + n.name + "\n" + walk(n.children, d + 1)).join("");
    return walk(tree, 0).trimEnd();
}

export function countByLevel(tree, n) {
    const c = Array(n).fill(0);
    const walk = (nodes, d) => (nodes || []).forEach((x) => { if (d < n) c[d]++; walk(x.children, d + 1); });
    walk(tree, 0);
    return c;
}

/** Each level as a field for the show/hide rules, with the names found on that level. */
export function levelChoices(f) {
    const levels = f.levels || [];
    const { tree } = f.sourceKind === "db" ? { tree: [] } : parseTree(f.treeText, levels.length || 1);
    const sets = levels.map(() => []);
    const walk = (nodes, d) => (nodes || []).forEach((n) => {
        if (d < sets.length && !sets[d].includes(n.name)) sets[d].push(n.name);
        walk(n.children, d + 1);
    });
    walk(tree, 0);
    return levels.map((l, i) => ({
        name: l.name, label: `${f.label || f.name}: ${l.label || l.name}`, type: "select", group: "above", options: sets[i],
    }));
}
export function unique(base, taken, sep = "-") {
    let name = base, n = 2;
    while (taken.has(name)) name = `${base}${sep}${n++}`;
    return name;
}

export function newField(type, fields = []) {
    const meta = FIELD_TYPES[type];
    const taken = new Set(fields.map((f) => f.name));
    return {
        uid: uid(), type, label: meta.label, name: unique(slugName(meta.label), taken, "_"),
        nameAuto: true, required: type === "department",
        options: CHOICE_TYPES.includes(type) ? ["Option 1", "Option 2", "Option 3"] : [],
        width: "full", help: "", placeholder: "",
        formula: "", decimals: 2, prefix: "", suffix: "",
        showIf: { match: "all", conditions: [] },
        ...(type === "cascade" ? cascadeDefaults(fields) : { levels: [], treeText: "" }),
        lookup: { connection: "", schema: "", query: "", valueColumn: "", labelColumn: "", columns: "" },
        accept: "", maxFiles: 1, maxSizeMb: 20,
    };
}

export function newStep(type, steps) {
    const meta = STEP_TYPES[type];
    const same = steps.filter((s) => s.type === type).length;
    const name = same ? `${meta.label} ${same + 1}` : meta.label;
    const key = unique(slugKey(name) || "step", new Set(steps.map((s) => s.key)));
    const st = {
        uid: uid(), key, name, type, approvers: [], fields: [], allowUpload: false,
        sendTo: "", subject: "", body: "", url: "", linkLabel: "", connection: "", schema: "", query: "", columns: [], assignees: [],
        runIf: { match: "all", conditions: [] },
        branch: null,
        condition: { match: "all", conditions: type === "Decision" ? [{ uid: uid(), field: "", op: "gt", value: "" }] : [] },
        requireAll: false,
        byDept: false, deptRows: [],
        outcome: "Completed", reason: "",
        dueN: "", dueUnit: "days", remN: "", remUnit: "days",
        attachFiles: false, attachFrom: [],
        lanes: type === "Parallel" ? [{ id: "l1", name: "Path 1" }, { id: "l2", name: "Path 2" }] : [],
        escOn: false, escN: "", escUnit: "days", escAction: "forward", escTo: [], escMessage: "",
        emailStyle: "",
        buttonLabel: "",
        fiscalStart: 4,
        prefix: type === "Serial" ? "REQ-{yyyy}-" : "", suffix: "", digits: 5, startAt: 1, serialField: "serial", setTitle: false,
    };
    if (type === "Form") st.fields = [newField("text", [])];
    return st;
}

export const blankState = () => ({
    isNew: true, keyTouched: false, key: "new-process", name: "New process", description: "",
    trigger: { type: "Manual", connection: "", schema: "", query: "", keyColumn: "", everyMinutes: 5 },
    triggerColumns: [],
    steps: [],
    startMode: "all",
    startableBy: [],
    departments: [],
    deptField: "department",
    links: [],
    observers: [],
    requesters: [],
    notify: emptyNotify(),
});
export const isGroup = (t) => /^group:[A-Za-z0-9_.\- $]{1,64}(![^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+){0,200}$/.test(t);
export const isIdentity = (t) => isEmail(t) || isPlaceholder(t) || isGroup(t);

export const toHours = (n, unit) => {
    const v = Number(n);
    return Number.isFinite(v) && v > 0 ? Math.round(v * (unit === "days" ? 24 : 1)) : undefined;
};
export const fromHours = (h) =>
    !h ? { n: "", unit: "days" } : h % 24 === 0 ? { n: String(h / 24), unit: "days" } : { n: String(h), unit: "hours" };

const blankRule = () => ({ on: false, toRequester: true, toStarter: false, to: [], message: "" });
export const emptyNotify = () => ({ fileUploaded: blankRule(), requestEnded: blankRule() });

export function parseNotify(list) {
    const n = emptyNotify();
    (list || []).forEach((r) => {
        if (n[r.on]) n[r.on] = { on: true, toRequester: !!r.toRequester, toStarter: !!r.toStarter, to: r.to || [], message: r.message || "" };
    });
    return n;
}

export function buildNotifications(n) {
    return ["fileUploaded", "requestEnded"].filter((k) => n?.[k]?.on).map((k) => ({
        on: k, toRequester: !!n[k].toRequester, toStarter: !!n[k].toStarter,
        to: n[k].to, message: n[k].message?.trim() || undefined,
    }));
}
function fromDefinitionBase(def) {
    const t = def.trigger || {};
    return {
        isNew: false, keyTouched: true, key: def.key, name: def.name, description: def.description || "",
        trigger: {
            type: t.type === "DatabasePoll" ? "DatabasePoll" : "Manual",
            connection: t.connection || "", schema: t.schema || "", query: t.query || "",
            keyColumn: t.keyColumn || "", everyMinutes: t.everyMinutes || 5,
        },
        triggerColumns: [],
        steps: (def.steps || []).map((s) => ({
            uid: uid(), key: s.key, name: s.name, type: s.type,
            approvers: s.approvers || [], allowUpload: !!s.allowUpload,
            sendTo: s.sendTo || "", subject: s.subject || "", body: s.body || "",
            url: s.url || "", linkLabel: s.linkLabel || "",
            connection: s.connection || "", schema: s.schema || "", query: s.query || "", columns: [],
            assignees: s.assignees || [],
            observers: def.observers || [],
            requesters: def.requesters || [],
            outcome: s.outcome || "Completed", reason: s.reason || "",
            requireAll: !!s.requireAll,
            
            runIf: s.runIf
                ? {
                    match: s.runIf.match || "all",
                    conditions: (s.runIf.conditions || []).map((c) => ({ uid: uid(), field: c.field || "", op: c.op || "eq", value: c.value ?? "" }))
                }
                : { match: "all", conditions: [] },
            fields: (s.fields || []).map((f) => ({
                uid: uid(), name: f.name, label: f.label || f.name, type: f.type || "text",
                required: !!f.required, options: f.options || [], nameAuto: false,
                width: f.width || "full", help: f.help || "", placeholder: f.placeholder || "",
                formula: f.formula || "", decimals: f.decimals ?? 2, prefix: f.prefix || "", suffix: f.suffix || "",
                showIf: normCond(f.showIf),
                lookup: {
                    connection: f.lookup?.connection || "", schema: f.lookup?.schema || "", query: f.lookup?.query || "",
                    valueColumn: f.lookup?.valueColumn || "", labelColumn: f.lookup?.labelColumn || "",
                    columns: (f.lookup?.columns || []).join(", "),
                },
                levels: (f.levels || []).map((l, i) => ({
                    name: l.name, label: l.label || l.name, nameAuto: false, column: f.treeSource?.columns?.[i] || "",
                })),
                treeText: treeToText(f.tree || []),
                sourceKind: f.treeSource ? "db" : "typed",
                src: { connection: f.treeSource?.connection || "", schema: f.treeSource?.schema || "", query: f.treeSource?.query || "" },
                accept: f.accept || "", maxFiles: f.maxFiles ?? 1, maxSizeMb: f.maxSizeMb ?? 20,
            })),
        })),
        links: (def.links || []).map((l) => ({ uid: uid(), label: l.label || "", url: l.url || "" })),
    };
}

/** The JSON the engine understands. */
function toDefinitionBase(s) {
    const t = s.trigger;
    const trigger = t.type === "DatabasePoll"
        ? {
            type: "DatabasePoll", connection: t.connection, schema: t.schema || undefined, query: t.query,
            keyColumn: t.keyColumn || undefined, everyMinutes: Number(t.everyMinutes) || 5,
        }
        : { type: "Manual" };

    const steps = s.steps.map((st) => {
        const runIf = st.runIf?.conditions?.length
            ? {
                match: st.runIf.match,
                conditions: st.runIf.conditions.map((c) => ({
                    field: c.field.trim(), op: c.op, value: OPS[c.op]?.needsValue ? String(c.value ?? "") : undefined
                }))
            }
            : undefined;
        const base = { key: st.key, name: st.name.trim(), type: st.type, runIf };
        switch (st.type) {
            case "Approval":
                return { ...base, approvers: st.approvers };
            case "Form":
                return {
                    ...base, allowUpload: !!st.allowUpload,
                    assignees: st.assignees,
                    fields: st.fields.map((f) => {
                        const dept = f.type === "department";
                        const calc = f.type === "calc";
                        const rule = f.showIf?.conditions?.filter((c) => (c.field || "").trim());
                        return {
                            name: dept ? (s.deptField || "department").trim() : f.name,
                            label: f.label, type: dept ? "select" : f.type, required: calc || f.type === "heading" ? false : !!f.required,
                            options: dept ? (s.departments || []).map((x) => x.trim()).filter(Boolean)
                                : CHOICE_TYPES.includes(f.type) ? f.options.map((o) => o.trim()).filter(Boolean) : [],
                            width: f.width && f.width !== "full" ? f.width : undefined,
                            help: f.help?.trim() || undefined,
                            placeholder: f.placeholder?.trim() || undefined,
                            formula: calc ? (f.formula || "").trim() : undefined,
                            decimals: calc ? Number(f.decimals ?? 2) : undefined,
                            prefix: calc ? f.prefix?.trim() || undefined : undefined,
                            suffix: calc ? f.suffix?.trim() || undefined : undefined,
                            accept: f.type === "file" && f.accept ? f.accept : undefined,
                            maxFiles: f.type === "file" ? Number(f.maxFiles) || 1 : undefined,
                            maxSizeMb: f.type === "file" ? Number(f.maxSizeMb) || 20 : undefined,
                            showIf: rule?.length
                                ? {
                                    match: f.showIf.match === "any" ? "any" : "all",
                                    conditions: rule.map((c) => ({
                                        field: c.field.trim(), op: c.op, value: OPS[c.op]?.needsValue ? String(c.value ?? "") : undefined,
                                    })),
                                }
                                : undefined,
                            lookup: f.type === "lookup"
                                ? {
                                    connection: f.lookup?.connection || "",
                                    schema: f.lookup?.schema?.trim() || undefined,
                                    query: (f.lookup?.query || "").trim(),
                                    valueColumn: (f.lookup?.valueColumn || "").trim(),
                                    labelColumn: f.lookup?.labelColumn?.trim() || undefined,
                                    columns: (f.lookup?.columns || "").split(/[,;\s]+/).map((c) => c.trim()).filter(Boolean),
                                }
                                : undefined,
                            levels: f.type === "cascade"
                                ? (f.levels || []).map((l) => ({ name: l.name.trim(), label: (l.label || "").trim() || l.name }))
                                : undefined,
                            tree: f.type === "cascade" && f.sourceKind !== "db"
                                ? parseTree(f.treeText, (f.levels || []).length || 1).tree
                                : undefined,
                            treeSource: f.type === "cascade" && f.sourceKind === "db"
                                ? {
                                    connection: f.src?.connection || "",
                                    schema: f.src?.schema?.trim() || undefined,
                                    query: (f.src?.query || "").trim(),
                                    columns: (f.levels || []).map((l) => (l.column || "").trim()),
                                }
                                : undefined,
                        };
                    }),
                };
            case "Dispatch":
            case "Notify":
                return { ...base, sendTo: st.sendTo, subject: st.subject || undefined, body: st.body || undefined };
            case "DataFetch":
                return { ...base, connection: st.connection, schema: st.schema || undefined, query: st.query };
            case "Link":
                return { ...base, url: st.url.trim(), linkLabel: st.linkLabel || undefined };
            case "Upload":
                return { ...base, assignees: st.assignees };
            case "End":
                return { ...base, outcome: st.outcome, reason: st.reason || undefined };
            case "Approval":
                return { ...base, approvers: st.approvers, requireAll: st.requireAll ? true : undefined };
            default:
                return base;
        }
    });
    const links = (s.links || [])
        .filter((l) => l.url.trim())
        .map((l) => ({ label: l.label.trim() || "Open document", url: l.url.trim() }));
    return {
        key: s.key, name: s.name.trim(), description: s.description || undefined, trigger, steps, links,
        observers: s.observers || [], requesters: s.requesters || [],
    };
}

const normCond = (c) => ({
    match: c?.match === "any" ? "any" : "all",
    conditions: (c?.conditions || []).map((x) => ({ uid: uid(), field: x.field || "", op: x.op || "eq", value: x.value ?? "" })),
});

export function fromDefinition(def) {
    const base = fromDefinitionBase(def);
    const byKey = Object.fromEntries(base.steps.map((x) => [x.key, x.uid]));
    const deptName = (def.departmentField || "").trim().toLowerCase();
    const steps = base.steps.map((x, i) => {
        const raw = (def.steps || [])[i] || {};
        const b = raw.branch && byKey[raw.branch.of] ? { of: byKey[raw.branch.of], path: raw.branch.path || "then" } : null;
        const d = fromHours(raw.dueHours);
        const r = fromHours(raw.remindEveryHours);
        const e = raw.escalation;
        const ea = fromHours(e?.afterHours);
        return {
            ...x, branch: b, condition: normCond(raw.condition),
            dueN: d.n, dueUnit: d.unit, remN: r.n, remUnit: r.unit,
            escOn: !!e, escN: ea.n, escUnit: ea.unit, escAction: e?.action || "forward",
            escTo: e?.to || [], escMessage: e?.message || "",
            attachFiles: !!raw.attachFiles, attachFrom: raw.attachFrom || [],
            lanes: (raw.lanes || []).map((l) => ({ id: l.id, name: l.name })),
            byDept: (raw.byDepartment || []).length > 0,
            startMode: (def.startableBy || []).length ? "some" : "all", startableBy: def.startableBy || [],
            deptRows: (raw.byDepartment || []).map((r) => ({ department: r.department, approvers: r.approvers || [], skip: !!r.skip })),
            fields: (x.fields || []).map((f) =>
                deptName && f.type === "select" && f.name.toLowerCase() === deptName ? { ...f, type: "department", options: [] } : f),
            emailStyle: raw.emailStyle || "",
            buttonLabel: raw.buttonLabel || "",
            prefix: raw.prefix || "", suffix: raw.suffix || "", digits: raw.digits ?? 5, startAt: raw.startAt ?? 1,
            serialField: raw.serialField || "serial", setTitle: !!raw.setTitle,
            fiscalStart: raw.fiscalStartMonth ?? 4,
        };
    });
    return { ...base, steps, notify: parseNotify(def.notifications), departments: def.departments || [], deptField: def.departmentField || "department" };
}

export function toDefinition(s) {
    const def = toDefinitionBase(s);
    const keyOf = Object.fromEntries(s.steps.map((x) => [x.uid, x.key]));
    def.steps = def.steps.map((out, i) => {
        const st = s.steps[i];
        const extra = {};
        if (st.type === "Decision")
            extra.condition = {
                match: st.condition?.match === "any" ? "any" : "all",
                conditions: (st.condition?.conditions || []).map((c) => ({
                    field: c.field.trim(), op: c.op, value: OPS[c.op]?.needsValue ? String(c.value ?? "") : undefined,
                })),
            };
        if (st.branch && keyOf[st.branch.of]) extra.branch = { of: keyOf[st.branch.of], path: st.branch.path };
        if (["Form", "Upload", "Approval"].includes(st.type)) {
            extra.dueHours = toHours(st.dueN, st.dueUnit);
            extra.remindEveryHours = toHours(st.remN, st.remUnit);
            if (st.escOn && extra.dueHours) {
                extra.escalation = {
                    afterHours: toHours(st.escN, st.escUnit) ?? 0,
                    action: st.escAction,
                    to: st.escAction === "reject" ? [] : st.escTo,
                    message: st.escMessage?.trim() || undefined,
                };
            }
        }
        if ((st.type === "Dispatch" || st.type === "Notify") && st.attachFiles) {
            extra.attachFiles = true;
            extra.attachFrom = st.attachFrom || [];
        }
        if (st.type === "Parallel") extra.lanes = (st.lanes || []).map((l) => ({ id: l.id, name: (l.name || "").trim() }));
        if (st.type === "Dispatch" || st.type === "Notify") {
            extra.emailStyle = st.emailStyle || undefined;
            extra.buttonLabel = st.buttonLabel?.trim() || undefined;
        }
        if (st.type === "Approval" && st.byDept) {
            const depts = (s.departments || []).map((x) => x.trim()).filter(Boolean);
            extra.departmentField = (s.deptField || "department").trim();
            extra.byDepartment = depts.flatMap((d) => {
                const r = (st.deptRows || []).find((x) => x.department.toLowerCase() === d.toLowerCase());
                return r && (r.skip || r.approvers.length)
                    ? [{ department: d, approvers: r.skip ? [] : r.approvers, skip: !!r.skip }] : [];
            });
        }
        if (st.type === "Serial") {
            extra.prefix = st.prefix || undefined;
            extra.suffix = st.suffix || undefined;
            extra.digits = Number(st.digits) || 5;
            extra.startAt = Number(st.startAt) >= 0 ? Number(st.startAt) : 1;
            extra.serialField = (st.serialField || "serial").trim();
            extra.setTitle = st.setTitle ? true : undefined;
            extra.fiscalStartMonth = Number(st.fiscalStart) || 4;
        }
        return { ...out, ...extra };
    });
    def.notifications = buildNotifications(s.notify);
    if (s.startMode === "some" && (s.startableBy || []).length) def.startableBy = s.startableBy;
    const depts = (s.departments || []).map((x) => x.trim()).filter(Boolean);
    if (depts.length) { def.departments = depts; def.departmentField = (s.deptField || "department").trim(); }
    return def;
}

const pad2 = (n) => String(n).padStart(2, "0");

export function fiscalYear(when, startMonth) {
    const sm = Math.min(12, Math.max(1, Number(startMonth) || 4));
    const from = when.getMonth() + 1 >= sm ? when.getFullYear() : when.getFullYear() - 1;
    return [from, sm === 1 ? from : from + 1];
}

export function serialExample(st, number = 17, when = new Date()) {
    const [a, b] = fiscalYear(when, st.fiscalStart);
    const two = (y) => pad2(y % 100);
    const fill = (t) => (t || "")
        .replace(/\{yyyy\}/g, String(when.getFullYear())).replace(/\{yy\}/g, String(when.getFullYear()).slice(-2))
        .replace(/\{MM\}/g, pad2(when.getMonth() + 1)).replace(/\{dd\}/g, pad2(when.getDate()))
        .replace(/\{fy4\}/g, a === b ? String(a) : `${a}-${two(b)}`)
        .replace(/\{fy\}/g, a === b ? two(a) : `${two(a)}-${two(b)}`);
    return fill(st.prefix) + String(number).padStart(Math.min(12, Math.max(1, Number(st.digits) || 5)), "0") + fill(st.suffix);
}

export const restartsBy = (st) => {
    const t = `${st.prefix || ""}${st.suffix || ""}`;
    return /\{dd\}/.test(t) ? "every day" : /\{MM\}/.test(t) ? "every month"
        : /\{fy4?\}/.test(t) ? "every financial year" : /\{(yyyy|yy)\}/.test(t) ? "every year" : "";
};

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Values collected before step `index`: usable as {{name}} in later steps. */
export function availableFields(state, index) {
    const seen = new Map();
    const add = (name, label, source, type) => {
        if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), { name, label: label || name, source, type });
    };
    if (state.trigger.type === "DatabasePoll")
        state.triggerColumns.forEach((c) => add(c, c, "Trigger"));
    state.steps.slice(0, index).forEach((s) => {
        if (s.type === "Form") s.fields.forEach((f) => {
            if (f.type === "heading") return;
            if (f.type === "cascade") {
                (f.levels || []).forEach((l) => add(l.name, `${f.label}: ${l.label || l.name}`, s.name, "select"));
                add(f.name, f.label, s.name, "text");
                return;
            }
            if (f.type === "lookup") {
                add(f.name, f.label, s.name, f.type);
                (f.lookup?.columns || "").split(/[,;\s]+/).filter(Boolean)
                    .forEach((c) => add(`${f.name}_${c}`, `${f.label}: ${c}`, s.name));
                return;
            }
            if (s.type === "Serial") add((s.serialField || "serial").trim(), "Serial number", s.name, "text");
            if (f.type === "file") { add(f.name, f.label, s.name, "text"); return; }
            if (f.type === "daterange") {
                add(`${f.name}_from`, `${f.label} (from)`, s.name, "date");
                add(`${f.name}_to`, `${f.label} (to)`, s.name, "date");
                add(`${f.name}_days`, `${f.label} (days)`, s.name, "number");
            } else add(f.type === "department" ? (state.deptField || "department") : f.name, f.label, s.name, f.type);
        });
        if (s.type === "DataFetch") (s.columns || []).forEach((c) => add(c, c, s.name));
    });
    return [...seen.values()];
}

// ---------------------------------------------------------------- validation
const EMAIL = /^[^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+$/;
const PLACE = /^\{\{\s*[\w.\-]+\s*\}\}$/;
const KEY = /^[a-z0-9-]+$/;
const SCHEMA = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;

export const isEmail = (t) => EMAIL.test(t);
export const isPlaceholder = (t) => PLACE.test(t);
const recipients = (s) => (s || "").split(/[;,]/).map((x) => x.trim()).filter(Boolean);
const recipientOk = (t) => EMAIL.test(t) || t.includes("{{");

function showIfIssues(st, f, label, out) {
    const me = st.fields.indexOf(f);
    (f.showIf?.conditions || []).forEach((c, n) => {
        if (!(c.field || "").trim()) { out.push(`"${label}": show-condition ${n + 1} needs a field.`); return; }
        const at = st.fields.findIndex((x) => (x.name || "").toLowerCase() === c.field.trim().toLowerCase());
        if (at >= me && at >= 0) out.push(`"${label}": it depends on a field that comes after it. Move that field above.`);
        if (OPS[c.op]?.needsValue && !String(c.value ?? "").trim()) out.push(`"${label}": show-condition ${n + 1} needs a value.`);
    });
}

export function stepIssues(st, all, depts = []) {
    const out = [];
    if (!st.name.trim()) out.push("Give this step a name.");
    if (!KEY.test(st.key)) out.push("The step key may only contain a-z, 0-9 and '-'.");
    else if (all.filter((x) => x.key === st.key).length > 1) out.push("Another step has the same key.");
    const badWho = (st.assignees || []).filter((a) => !isIdentity(a));
    if (badWho.length) out.push(`Not an email or {{field}}: ${badWho.join(", ")}.`);
    (st.runIf?.conditions || []).forEach((c, n) => {
        if (!c.field.trim() || !/^[\w.\-]+$/.test(c.field.trim())) out.push(`Condition ${n + 1} needs a field name.`);
        if (OPS[c.op]?.needsValue && !String(c.value ?? "").trim()) out.push(`Condition ${n + 1} needs a value.`);
    });
    if (st.type === "Decision") {
        const cs = st.condition?.conditions || [];
        if (cs.length === 0) out.push("Add at least one condition.");
        cs.forEach((c, n) => {
            if (!c.field.trim() || !/^[\w.\-]+$/.test(c.field.trim())) out.push(`Condition ${n + 1} needs a field name.`);
            if (OPS[c.op]?.needsValue && !String(c.value ?? "").trim()) out.push(`Condition ${n + 1} needs a value.`);
        });
    }
    if (st.type === "Parallel") {
        const ls = st.lanes || [];
        if (ls.length < 2) out.push("A parallel step needs at least two paths.");
        if (ls.some((l) => !(l.name || "").trim())) out.push("Give every path a name.");
    }
    [["deadline", st.dueN], ["reminder", st.remN]].forEach(([label, v]) => {
        if (String(v ?? "").trim() !== "" && !(Number(v) > 0)) out.push(`The ${label} must be a number greater than 0.`);
    });
    if (st.escOn) {
        if (!(Number(st.dueN) > 0)) out.push("Escalation needs a deadline. Set “Due after” first.");
        if (String(st.escN ?? "").trim() !== "" && !(Number(st.escN) >= 0)) out.push("The escalation time must be a number.");
        if (st.escAction !== "reject" && (st.escTo || []).length === 0)
            out.push(st.escAction === "forward" ? "Choose who the task is forwarded to." : "Choose who to tell about the missed deadline.");
        if ((st.escTo || []).some((a) => !isIdentity(a))) out.push("The escalation people must be emails, groups or {{fields}}.");
    }
    switch (st.type) {
        case "Form": {
            if (st.fields.length === 0) out.push("Add at least one field.");
            const names = new Set();
            for (const f of st.fields) {
                const label = f.label || f.name || "A field";
                if (f.type === "heading") {
                    if (!(f.label || "").trim()) out.push("A section title needs some text.");
                    showIfIssues(st, f, f.label || "A section", out);
                    continue;
                }
                showIfIssues(st, f, label, out);
                if (f.type === "file") {
                    if (!(Number(f.maxFiles) >= 1 && Number(f.maxFiles) <= 10)) out.push(`"${label}": the number of files must be between 1 and 10.`);
                    if (!(Number(f.maxSizeMb) >= 1 && Number(f.maxSizeMb) <= 50)) out.push(`"${label}": the size limit must be between 1 and 50 MB.`);
                }
                if (f.type === "lookup") {
                    const l = f.lookup || {};
                    if (!l.connection) out.push(`"${label}": choose the data source.`);
                    if (!(l.query || "").trim()) out.push(`"${label}": write the query that gives the choices.`);
                    if (!(l.valueColumn || "").trim()) out.push(`"${label}": say which column holds the value.`);
                    const used = [...(l.query || "").replace(/'(?:[^']|'')*'/g, "''").matchAll(/(?<!:):([A-Za-z_]\w*)/g)].map((m) => m[1]);
                    const here = st.fields.indexOf(f);
                    [...new Set(used)].forEach((n) => {
                        const at = st.fields.findIndex((x) => (x.name || "").toLowerCase() === n.toLowerCase());
                        if (at >= here && at >= 0) out.push(`"${label}": its query uses :${n}, a field that comes after it (or itself). Move that field above.`);
                    });
                }
                if (f.type === "cascade") {
                    const lv = f.levels || [];
                    if (lv.length < 2 || lv.length > 5) out.push(`"${label}" needs 2 to 5 levels.`);
                    const taken = new Set(st.fields.filter((x) => x !== f)
                        .flatMap((x) => [x.name, ...(x.levels || []).map((l) => l.name)]).map((x) => String(x || "").toLowerCase()));
                    taken.add((f.name || "").toLowerCase());
                    lv.forEach((l) => {
                        if (!/^[A-Za-z_]\w*$/.test(l.name || "")) out.push(`"${label}": a level has an invalid name.`);
                        else if (taken.has(l.name.toLowerCase())) out.push(`"${label}": the name "${l.name}" is used by another field.`);
                        else taken.add(l.name.toLowerCase());
                        if (!(l.label || "").trim()) out.push(`"${label}": every level needs a label.`);
                    });
                    if (f.sourceKind === "db") {
                        if (!f.src?.connection) out.push(`"${label}": choose the data source.`);
                        if (!(f.src?.query || "").trim()) out.push(`"${label}": write the query that gives the choices.`);
                        lv.forEach((l) => {
                            if (!(l.column || "").trim()) out.push(`"${label}": say which column feeds "${l.label || l.name}".`);
                        });
                    } else {
                        const { tree, errors } = parseTree(f.treeText, lv.length || 1);
                        if (tree.length === 0) out.push(`"${label}": write the choices.`);
                        errors.slice(0, 3).forEach((e) => out.push(`"${label}": ${e}`));
                    }
                }
                if (f.type === "calc") {
                    const why = validateFormula(f.formula);
                    if (why) out.push(`"${label}": ${why}.`);
                    else if (Number(f.decimals ?? 2) < 0 || Number(f.decimals ?? 2) > 6) out.push(`"${label}": decimals must be between 0 and 6.`);
                }
                if (!f.name || !/^[\w.\-]+$/.test(f.name)) out.push(`"${label}" needs a valid field name.`);
                else if (names.has(f.name)) out.push(`Two fields share the name "${f.name}".`);
                else names.add(f.name);
                if (CHOICE_TYPES.includes(f.type)) {
                    const opts = f.options.map((o) => o.trim()).filter(Boolean);
                    if (opts.length === 0) out.push(`"${label}" needs at least one option.`);
                    if (f.type === "checklist" && opts.some((o) => /[,;]/.test(o))) out.push(`The options of "${label}" cannot contain commas or semicolons.`);
                }
            }
            break;
        }
        case "Approval": {
            if (st.byDept) {
                if (!depts.length) out.push("List the departments first (click Start, then Departments).");
                else if (st.approvers.length === 0) {
                    const miss = depts.filter((d) => {
                        const r = (st.deptRows || []).find((x) => x.department.toLowerCase() === d.toLowerCase());
                        return !(r && (r.skip || r.approvers.length));
                    });
                    if (miss.length) out.push(`No approvers for ${miss.join(", ")}. Add them, or fill in “All other departments”.`);
                }
            } else if (st.approvers.length === 0) out.push("Add at least one approver.");
            break;
        }
        case "Dispatch":
        case "Notify": {
            const to = recipients(st.sendTo);
            if (to.length === 0) out.push("Say who to send to.");
            else if (!to.every(recipientOk)) out.push("The recipients must be email addresses or {{fields}}.");
            if (st.type === "Notify" && !st.subject.trim()) out.push("Notify needs a subject.");
            break;
        }
        case "DataFetch":
            if (!st.connection) out.push("Choose a data source.");
            if (!st.query.trim()) out.push("Write the query.");
            if (st.schema && !SCHEMA.test(st.schema) && !PLACE.test(st.schema)) out.push("The schema name is not valid.");
            break;
        case "Link":
            if (!st.url.trim()) out.push("Write the link address.");
            else if (!/^https?:\/\/[^/?#{}\s]+(?=[/?#]|$)/i.test(st.url.trim()))
                out.push("The address must start with http:// or https:// and a fixed server name.");
            break;
        case "Serial": {
            const bad = [["prefix", st.prefix], ["suffix", st.suffix]].find(([, v]) =>
                (v || "").replace(/\{(yyyy|yy|MM|dd|fy4|fy)\}/g, "").match(/[{}]/));
            if (bad) out.push(`The ${bad[0]} has a curly bracket that is not a date part. Use {yyyy}, {yy}, {MM}, {dd}, {fy} or {fy4}.`);
            if (!(Number(st.digits) >= 1 && Number(st.digits) <= 12)) out.push("The number of digits must be between 1 and 12.");
            if (!(Number(st.startAt) >= 0)) out.push("The first number must be 0 or more.");
            if (!/^[A-Za-z_]\w*$/.test((st.serialField || "serial").trim())) out.push("The name for the number is not valid (letters, digits and _).");
            break;
        }

        default:
    }
    return out;
}
/** The names used inside {{ }} in a text, with any "+1" or "-2" removed. */
export function placeholderNames(text, known) {
    const out = [];
    const re = /\{\{\s*([^{}]+?)\s*\}\}/g;
    let m;
    while ((m = re.exec(text || "")) !== null) {
        const token = m[1].trim();
        const ids = identifiers(token);
        const names = known.has(token.toLowerCase()) || ids === null ? [token] : ids;
        names.forEach((n) => { if (!out.includes(n)) out.push(n); });
    }
    return out;
}
export function allIssues(state) {
    const out = [];
    const p = (text) => out.push({ scope: "process", text });
    if (!state.name.trim()) p("Give the process a name.");
    if (!KEY.test(state.key)) p("The process key may only contain a-z, 0-9 and '-'.");

    const t = state.trigger;
    if (t.type === "DatabasePoll") {
        if (!t.connection) p("Start trigger: choose a data source.");
        if (!t.query.trim()) p("Start trigger: write the query that finds new rows.");
        if (!(Number(t.everyMinutes) >= 1)) p("Start trigger: check at least every 1 minute.");
        if (t.schema && !SCHEMA.test(t.schema)) p("Start trigger: the schema name is not valid.");
    }
    const badObs = (state.observers || []).filter((o) => !isIdentity(o));
    if (badObs.length) p(`Observers: not an email or {{field}}: ${badObs.join(", ")}.`);
    const badReq = (state.requesters || []).filter((r) => !isIdentity(r));
    if (badReq.length) p(`Requester: not an email or {{field}}: ${badReq.join(", ")}.`);
    [["fileUploaded", "when a file is uploaded"], ["requestEnded", "when the request ends"]].forEach(([k, label]) => {
        const r = state.notify?.[k];
        if (!r?.on) return;
        if (!r.toRequester && !r.toStarter && r.to.length === 0) p(`Emails: choose who gets the email ${label}.`);
        const bad = r.to.filter((x) => !isIdentity(x));
        if (bad.length) p(`Emails ${label}: not an email, group or {{field}}: ${bad.join(", ")}.`);
    });
    const deptFields = state.steps.filter((s) => s.type === "Form").flatMap((s) => s.fields.filter((f) => f.type === "department"));
    if (deptFields.length > 1) p("Only one Department field is allowed in a process.");
    if (deptFields.length > 0 && (state.departments || []).length === 0) p("A Department field needs the list of departments (Start panel, Departments).");
    if (!/^[\w.\-]+$/.test((state.deptField || "department").trim())) p("The department field name is not valid.");
    state.steps.forEach((s, i) => {
        if (s.type === "Approval" && s.byDept && state.trigger.type !== "DatabasePoll") {
            const have = availableFields(state, i).map((f) => f.name.toLowerCase());
            if (!have.includes((state.deptField || "department").trim().toLowerCase()))
                out.push({ scope: s.uid, text: `${s.name}: approvals by department need the department. Add a Department field to a form before this step.` });
        }
    });
    if (state.startMode === "some") {
        if ((state.startableBy || []).length === 0) p("Who can start: choose at least one person or group, or switch to “Everyone”.");
        if ((state.startableBy || []).some((a) => a.startsWith("{{"))) p("Who can start: choose people or groups, not collected values.");
    }
    if (state.steps.length === 0) p("Add at least one step.");
    (state.links || []).forEach((l, n) => {
        const u = l.url.trim();
        if (!u) p(`Link ${n + 1}: write the address, or remove the link.`);
        else if (!/^https?:\/\/[^/?#{}\s]+(?=[/?#]|$)/i.test(u))
            p(`Link ${n + 1}: the address must start with http:// or https:// and a fixed server name.`);
    });
    state.steps.forEach((s) =>
        stepIssues(s, state.steps, state.departments).forEach((text) => out.push({ scope: s.uid, text: `${s.name || "Step"}: ${text}` })));
    laneProblems(buildTree(state.steps), out);
    return out;
}
//* ---------- paths: If / Else and Parallel ---------- */
export const laneDefs = (st) =>
    st.type === "Decision"
        ? [{ id: "then", name: "If true" }, { id: "else", name: "Else" }]
        : st.type === "Parallel" ? (st.lanes || []) : [];

const mkNode = (step) => ({ step, lanes: Object.fromEntries(laneDefs(step).map((l) => [l.id, []])) });
const kids = (n) => Object.values(n.lanes).flat();
const insideNode = (n, id) => n.step.uid === id || kids(n).some((c) => insideNode(c, id));

function findNode(roots, id) {
    for (const n of roots) {
        if (n.step.uid === id) return n;
        for (const l of Object.values(n.lanes)) { const f = findNode(l, id); if (f) return f; }
    }
    return null;
}
const laneList = (roots, lane) => {
    if (!lane) return roots;
    const p = findNode(roots, lane.of);
    return p && p.lanes[lane.path] ? p.lanes[lane.path] : roots;
};
function detach(list, id) {
    const i = list.findIndex((n) => n.step.uid === id);
    if (i >= 0) return list.splice(i, 1)[0];
    for (const n of list) for (const l of Object.values(n.lanes)) { const t = detach(l, id); if (t) return t; }
    return null;
}

/** Flat steps -> nested nodes {step, lanes:{pathId:[...]}} for drawing. */
export function buildTree(steps) {
    const nodes = new Map(steps.map((s) => [s.uid, mkNode(s)]));
    const roots = [];
    steps.forEach((s) => {
        const n = nodes.get(s.uid);
        const parent = s.branch && nodes.get(s.branch.of);
        if (parent && parent.lanes[s.branch.path]) parent.lanes[s.branch.path].push(n);
        else { if (s.branch) n.step = { ...s, branch: null }; roots.push(n); }
    });
    return roots;
}

/** Nested nodes -> flat steps in execution order: a block, then the steps of each of its paths. */
export function flatten(roots) {
    const out = [];
    const walk = (n) => { out.push(n.step); laneDefs(n.step).forEach((l) => (n.lanes[l.id] || []).forEach(walk)); };
    roots.forEach(walk);
    return out;
}

const branchOf = (lane) => (lane ? { of: lane.of, path: lane.path } : null);
export const laneSize = (steps, lane) => laneList(buildTree(steps), lane).length;

export function locate(steps, id) {
    const roots = buildTree(steps);
    const node = findNode(roots, id);
    if (!node) return { lane: null, index: steps.length };
    const lane = branchOf(node.step.branch);
    return { lane, index: laneList(roots, lane).indexOf(node) };
}

function countKids(n) { let c = 0; kids(n).forEach((k) => { c += 1 + countKids(k); }); return c; }
export function countInside(steps, id) {
    const node = findNode(buildTree(steps), id);
    return node ? countKids(node) : 0;
}
export function lanesCount(steps, parentUid, laneId) {
    const p = findNode(buildTree(steps), parentUid);
    return (p?.lanes[laneId] || []).reduce((c, k) => c + 1 + countKids(k), 0);
}

export function insertStep(steps, step, lane, index) {
    const roots = buildTree(steps);
    const target = laneList(roots, lane);
    target.splice(Math.min(index, target.length), 0, mkNode({ ...step, branch: branchOf(lane) }));
    return flatten(roots);
}

export function moveStep(steps, id, lane, index) {
    const roots = buildTree(steps);
    const node = findNode(roots, id);
    if (!node) return steps;
    if (lane && insideNode(node, lane.of)) return steps;            // a block cannot be dropped into itself
    const before = laneList(roots, lane).indexOf(node);
    detach(roots, id);
    const target = laneList(roots, lane);
    const at = before >= 0 && before < index ? index - 1 : index;
    node.step = { ...node.step, branch: branchOf(lane) };
    target.splice(Math.min(at, target.length), 0, node);
    return flatten(roots);
}

export function shiftStep(steps, id, dir) {
    const roots = buildTree(steps);
    const node = findNode(roots, id);
    if (!node) return steps;
    const list = laneList(roots, branchOf(node.step.branch));
    const i = list.indexOf(node);
    const j = i + dir;
    if (j < 0 || j >= list.length) return steps;
    [list[i], list[j]] = [list[j], list[i]];
    return flatten(roots);
}

export function removeStep(steps, id) {
    const roots = buildTree(steps);
    detach(roots, id);
    return flatten(roots);
}

/** Removes a path of a Parallel block together with the steps inside it. */
export function removeLane(steps, parentUid, laneId) {
    const roots = buildTree(steps);
    const p = findNode(roots, parentUid);
    if (!p || !p.lanes[laneId]) return steps;
    p.lanes[laneId] = [];
    p.step = { ...p.step, lanes: (p.step.lanes || []).filter((l) => l.id !== laneId) };
    return flatten(roots);
}

function laneProblems(nodes, out) {
    nodes.forEach((n, i) => {
        if (n.step.type === "End" && i < nodes.length - 1) {
            const next = nodes[i + 1].step;
            out.push({ scope: next.uid, text: `"${next.name || "A step"}" comes after "${n.step.name}" and can never run. Move the End step to the end of its path.` });
        }
        Object.values(n.lanes).forEach((l) => laneProblems(l, out));
    });
}


