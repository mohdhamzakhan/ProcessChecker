import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { DropZone, FIELD_MIME, endDrag, startDrag } from "./dnd";
import {
    FIELD_ORDER, FIELD_TYPES, OPS, STEP_TYPES, CHOICE_TYPES, allNames, availableFields, cascadeDefaults,
    condSummary, countByLevel, invertConditions, insertStep, isEmail, isPlaceholder, laneSize, levelChoices,
    newField, newStep, parseTree, placeholderNames, slugKey, slugName, uid, unique,
    serialExample, restartsBy, MONTHS, fiscalYear
} from "./model";
import Icon from "./Icon";
import UserPicker from "../UserPicker";
import { buildLink } from "../links";
import { useDialogs } from "../Dialogs";
import { DynamicForm } from "../ui";
import { identifiers, validate as validateFormula } from "../calc";
import { FIELD_WIDTHS } from "../formlayout";

const queryHint = (type) =>
    type === "Json" ? "JSONPath, for example $.requests[?(@.status=='new')]"
        : type === "Csv" ? "A filter, for example status = new AND amount > 1000"
            : type === "Api" ? "First line: GET /path?x=:value. Optional: a line  -> $.data  for the rows, headers (Name: value), a blank line, then a JSON body for POST."
                : "A single SELECT. Write :name where a value from the request data should go.";

// ---------------------------------------------------------------- inputs
function PlaceholderInput({ value, onChange, fields, multiline, rows = 4, placeholder }) {
    const ref = useRef(null);

    const insert = (name) => {
        if (!name) return;
        const el = ref.current;
        const token = `{{${name}}}`;
        const start = el?.selectionStart ?? value.length;
        const end = el?.selectionEnd ?? value.length;
        onChange(value.slice(0, start) + token + value.slice(end));
        requestAnimationFrame(() => {
            if (!el) return;
            el.focus();
            const p = start + token.length;
            el.setSelectionRange(p, p);
        });
    };

    const Tag = multiline ? "textarea" : "input";
    return (
        <div className="phi">
            <Tag ref={ref} rows={multiline ? rows : undefined} value={value} placeholder={placeholder}
                onChange={(e) => onChange(e.target.value)} />
            {fields.length > 0 && (
                <select value="" onChange={(e) => insert(e.target.value)} title="Insert a value collected earlier">
                    <option value="">＋ field</option>
                    {fields.map((f) => <option key={f.name} value={f.name}>{f.label} ({f.source})</option>)}
                </select>
            )}
        </div>
    );
}

function ApproverEditor({ value, onChange, fields }) {
    const [text, setText] = useState("");
    const [err, setErr] = useState("");

    const commit = (raw) => {
        const items = raw.split(/[;,\n]+/).map((x) => x.trim()).filter(Boolean);
        if (!items.length) return;
        const bad = items.filter((x) => !(isEmail(x) || isPlaceholder(x)));
        if (bad.length) { setErr(`Not an email or {{field}}: ${bad.join(", ")}`); return; }
        setErr("");
        const have = new Set(value.map((x) => x.toLowerCase()));
        onChange([...value, ...items.filter((x) => !have.has(x.toLowerCase()))]);
        setText("");
    };

    return (
        <div>
            <div className="chips-edit">
                {value.map((a, i) => (
                    <span key={a} className={`chip${a.startsWith("{{") ? " chip-field" : ""}`}>
                        {a}
                        <button type="button" className="x" onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
                    </span>
                ))}
                <input
                    placeholder="name@company.com, then Enter"
                    value={text}
                    onChange={(e) => { setText(e.target.value); setErr(""); }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === "," || e.key === ";") { e.preventDefault(); commit(text); }
                        else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
                    }}
                    onBlur={() => text.trim() && commit(text)}
                />
            </div>
            {err && <div className="field-err">{err}</div>}
            {fields.length > 0 && (
                <select value="" onChange={(e) => e.target.value && commit(`{{${e.target.value}}}`)} style={{ marginTop: 6 }}>
                    <option value="">＋ approver chosen by a collected value (e.g. manager email)</option>
                    {fields.map((f) => <option key={f.name} value={f.name}>{f.label} ({f.source})</option>)}
                </select>
            )}
        </div>
    );
}

// ---------------------------------------------------------------- data source helpers
function SchemaSelect({ connection, value, onChange, fields = [] }) {
    const [info, setInfo] = useState({ loading: false, supported: false, schemas: [] });

    useEffect(() => {
        if (!connection) { setInfo({ loading: false, supported: false, schemas: [] }); return undefined; }
        let off = false;
        setInfo((i) => ({ ...i, loading: true }));
        api.get(`/api/connections/${encodeURIComponent(connection)}/schemas`)
            .then((r) => { if (!off) setInfo({ loading: false, supported: true, schemas: r.schemas }); })
            .catch(() => { if (!off) setInfo({ loading: false, supported: false, schemas: [] }); });
        return () => { off = true; };
    }, [connection]);

    if (!connection || (!info.loading && !info.supported)) return null;
    const known = !value || info.schemas.includes(value) || fields.some((f) => `{{${f.name}}}` === value);

    return (
        <label>
            <span>Schema</span>
            <select value={value} onChange={(e) => onChange(e.target.value)} disabled={info.loading}>
                <option value="">(the connection's default schema)</option>
                {!known && <option value={value}>{value}</option>}
                {info.schemas.length > 0 && (
                    <optgroup label="Schemas">
                        {info.schemas.map((s) => <option key={s} value={s}>{s}</option>)}
                    </optgroup>
                )}
                {fields.length > 0 && (
                    <optgroup label="Chosen by the user (a collected value)">
                        {fields.map((f) => <option key={f.name} value={`{{${f.name}}}`}>{f.label} ({f.source})</option>)}
                    </optgroup>
                )}
            </select>
        </label>
    );
}

const PARAM = /(?<!:):([A-Za-z_]\w*)/g;
const paramNames = (q) =>
    [...new Set([...(q || "").replace(/'(?:[^']|'')*'/g, "''").matchAll(PARAM)].map((m) => m[1]))];

function TestQuery({ connection, schema, query, onColumns }) {
    const [res, setRes] = useState(null);
    const [sample, setSample] = useState("");
    const names = paramNames(query);

    const run = async () => {
        let parameters;
        if (names.length && sample.trim()) {
            try { parameters = JSON.parse(sample); }
            catch { setRes({ error: "The sample values are not valid JSON." }); return; }
        }
        setRes({ busy: true });
        try {
            const body = { query, maxRows: 5 };
            if (parameters) body.parameters = parameters;
            if (schema && !schema.includes("{{")) body.schema = schema;
            const r = await api.post(`/api/connections/${encodeURIComponent(connection)}/query`, body);
            onColumns(r.columns);
            setRes({ ok: true, count: r.count, columns: r.columns });
        } catch (e) {
            setRes({ error: e.message });
        }
    };

    return (
        <div className="testq">
            {names.length > 0 && (
                <label style={{ width: "100%" }}>
                    <span>Sample values for {names.map((n) => `:${n}`).join(", ")} (JSON, for testing only)</span>
                    <input value={sample} placeholder={`{"${names[0]}": "R-1001"}`} onChange={(e) => setSample(e.target.value)} />
                </label>
            )}
            <button type="button" className="secondary" disabled={res?.busy} onClick={run}>
                {res?.busy ? "Testing..." : "Test query"}
            </button>
            {res?.ok && (
                <div className="ok small">
                    Works: {res.count} row(s) (limited to 5). Columns:{" "}
                    {res.columns.map((c) => <code key={c}>{c}</code>)}
                </div>
            )}
            {res?.error && <div className="field-err">{res.error}</div>}
        </div>
    );
}

// ---------------------------------------------------------------- form builder
function FormPreview({ fields, allowUpload, departments }) {
    if (!fields.length) return null;
    const shown = fields.map((f) =>
        f.type === "department" ? { ...f, type: "select", options: (departments || []).filter(Boolean) }
            : f.type === "cascade"
                ? (f.sourceKind === "db"
                    ? { ...f, tree: [], remoteTree: true }
                    : { ...f, tree: parseTree(f.treeText, (f.levels || []).length || 1).tree })
                : f);
    return (
        <details className="preview">
            <summary>Preview the form (try it: show/hide rules, calculations and dependent dropdowns work)</summary>
            <DynamicForm key={shown.map((f) => `${f.name}:${f.type}:${(f.levels || []).map((l) => l.name).join(",")}`).join("|")}
                fields={shown} allowUpload={allowUpload} preview />
        </details>
    );
}
const numericAbove = (fields, i) =>
    fields.slice(0, i).flatMap((x) =>
        x.type === "number" || x.type === "calc" ? [{ name: x.name, label: x.label || x.name }]
            : x.type === "daterange" ? [{ name: `${x.name}_days`, label: `${x.label || x.name} (days)` }] : []);

function CalcEditor({ f, patch, choices }) {
    const seen = new Set();
    const list = [];
    choices.forEach((c) => { const k = c.name.toLowerCase(); if (!seen.has(k)) { seen.add(k); list.push(c); } });

    const formula = f.formula || "";
    const err = formula.trim() ? validateFormula(formula) : "";
    const ids = formula.trim() && !err ? identifiers(formula) || [] : [];
    const unknown = ids.filter((n) => !seen.has(n.toLowerCase()));
    const add = (text) => patch(f.uid, { formula: formula ? `${formula} ${text}` : text });

    return (
        <>
            <label><span>Formula</span>
                <input className="mono" value={formula} placeholder="quantity * price"
                    onChange={(e) => patch(f.uid, { formula: e.target.value })} /></label>
            <div className="calcbtns">
                {["+", "-", "*", "/", "(", ")"].map((op) => (
                    <button key={op} type="button" className="secondary" onClick={() => add(op)}>{op}</button>
                ))}
            </div>
            {list.length > 0 && (
                <select value="" onChange={(e) => e.target.value && add(e.target.value)}>
                    <option value="">Insert a number field…</option>
                    {list.map((c) => <option key={c.name} value={c.name}>{c.label} ({c.name})</option>)}
                </select>
            )}
            {err && <div className="field-err">{err}.</div>}
            {unknown.length > 0 && (
                <div className="field-err">
                    Not a number field above: {unknown.join(", ")}. A calculation can use number fields and calculations above it,
                    and values collected in earlier steps.
                </div>
            )}
            <div className="dur">
                <label style={{ flex: 1 }}><span>Decimals</span>
                    <select value={f.decimals ?? 2} onChange={(e) => patch(f.uid, { decimals: Number(e.target.value) })}>
                        {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select></label>
                <label style={{ flex: 1 }}><span>Before the number</span>
                    <input value={f.prefix || ""} placeholder="Rs" maxLength={10} onChange={(e) => patch(f.uid, { prefix: e.target.value })} /></label>
                <label style={{ flex: 1 }}><span>After the number</span>
                    <input value={f.suffix || ""} placeholder="per day" maxLength={10} onChange={(e) => patch(f.uid, { suffix: e.target.value })} /></label>
            </div>
            <p className="muted small">
                Use + - * / % and brackets, and round(x, 2), floor, ceil, abs, min, max. An empty number field counts as 0.
                Example: <code>round(quantity * price * (1 - discount / 100), 2)</code>. The result is worked out again on the server when the form is sent.
            </p>
        </>
    );
}

const CHOICE_OPS = [["eq", "is"], ["ne", "is not"], ["in", "is one of"], ["notin", "is none of"], ["empty", "is empty"], ["notempty", "is filled in"]];
const NUM_OPS = [["eq", "equals"], ["ne", "does not equal"], ["gt", "is greater than"], ["gte", "is at least"], ["lt", "is less than"], ["lte", "is at most"], ["empty", "is empty"], ["notempty", "is filled in"]];
const DATE_OPS = [["eq", "is"], ["gt", "is after"], ["lt", "is before"], ["gte", "is on or after"], ["lte", "is on or before"], ["empty", "is empty"], ["notempty", "is filled in"]];
const TEXT_OPS = [["eq", "is"], ["ne", "is not"], ["contains", "contains"], ["notcontains", "does not contain"], ["empty", "is empty"], ["notempty", "is filled in"]];
const OPS_BY_TYPE = {
    select: CHOICE_OPS, radio: CHOICE_OPS, department: CHOICE_OPS,
    checklist: [["has", "includes"], ["nothas", "does not include"], ["notempty", "has something selected"], ["empty", "has nothing selected"]],
    number: NUM_OPS, date: DATE_OPS, time: DATE_OPS,
};

function ShowIfRow({ c, all, onPatch, onRemove }) {
    const src = all.find((a) => a.name.toLowerCase() === (c.field || "").toLowerCase());
    const type = src?.type || "";
    const options = src?.options || [];
    const ops = OPS_BY_TYPE[type] || TEXT_OPS;
    const needsValue = !["empty", "notempty"].includes(c.op);
    const picked = (c.value || "").split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    const toggle = (o) =>
        onPatch({ value: (picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]).join(", ") });

    const pickField = (name) => {
        const s = all.find((a) => a.name === name);
        const t = s?.type || "";
        onPatch({ field: name, op: t === "checklist" ? "has" : "eq", value: t === "checkbox" ? "true" : "" });
    };

    return (
        <div className="cond">
            <select value={c.field || ""} onChange={(e) => pickField(e.target.value)}>
                <option value="">Choose a field…</option>
                {c.field && !src && <option value={c.field}>{c.field}</option>}
                <optgroup label="Fields above">
                    {all.filter((a) => a.group === "above").map((a) => <option key={a.name} value={a.name}>{a.label}</option>)}
                </optgroup>
                {all.some((a) => a.group === "earlier") && (
                    <optgroup label="From earlier steps">
                        {all.filter((a) => a.group === "earlier").map((a) => <option key={a.name} value={a.name}>{a.label}</option>)}
                    </optgroup>
                )}
            </select>

            {type === "checkbox" ? (
                <select value={c.value === "false" ? "false" : "true"} onChange={(e) => onPatch({ op: "eq", value: e.target.value })}>
                    <option value="true">is ticked</option>
                    <option value="false">is not ticked</option>
                </select>
            ) : (
                <>
                    <select value={c.op} onChange={(e) => onPatch({ op: e.target.value })}>
                        {ops.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                    {needsValue && options.length > 0 && ["eq", "ne", "has", "nothas"].includes(c.op) && (
                        <select value={c.value || ""} onChange={(e) => onPatch({ value: e.target.value })}>
                            <option value="">Choose…</option>
                            {options.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                    )}
                    {needsValue && options.length > 0 && ["in", "notin"].includes(c.op) && (
                        <div style={{ flexBasis: "100%" }}>
                            {options.map((o) => (
                                <label key={o} className="checkrow">
                                    <input type="checkbox" checked={picked.includes(o)} onChange={() => toggle(o)} />{o}
                                </label>
                            ))}
                        </div>
                    )}
                    {needsValue && !(options.length > 0 && ["eq", "ne", "has", "nothas", "in", "notin"].includes(c.op)) && (
                        <input value={c.value || ""} placeholder="value" onChange={(e) => onPatch({ value: e.target.value })} />
                    )}
                </>
            )}
            <button type="button" className="icon danger" title="Remove" onClick={onRemove}><Icon name="x" size={14} /></button>
        </div>
    );
}

function ShowIfEditor({ f, index, fields, earlier, departments, deptField, patch }) {
    const rule = f.showIf || { match: "all", conditions: [] };
    const set = (p) => patch(f.uid, { showIf: { ...rule, ...p } });
    const noun = f.type === "heading" ? "section" : "field";

    const above = fields.slice(0, index)
        .filter((x) => !["heading", "calc", "daterange", "file"].includes(x.type))
        .flatMap((x) => x.type === "cascade"
            ? levelChoices(x)
            : [{
                name: x.type === "department" ? (deptField || "department") : x.name,
                label: x.label || x.name, type: x.type, group: "above",
                options: x.type === "department" ? (departments || []).filter(Boolean) : (x.options || []).map((o) => o.trim()).filter(Boolean),
            }]);
    const seen = new Set(above.map((a) => a.name.toLowerCase()));
    const before = (earlier || [])
        .filter((e) => !seen.has(e.name.toLowerCase()))
        .map((e) => ({ name: e.name, label: `${e.label} (${e.source})`, type: "", options: [], group: "earlier" }));
    const all = [...above, ...before];
    const on = rule.conditions.length > 0;

    const add = () => {
        const first = all[0];
        set({
            conditions: [...rule.conditions, {
                uid: uid(), field: first?.name || "", op: first?.type === "checklist" ? "has" : "eq",
                value: first?.type === "checkbox" ? "true" : "",
            }],
        });
    };
    const patchRow = (id, p) => set({ conditions: rule.conditions.map((c) => (c.uid === id ? { ...c, ...p } : c)) });

    return (
        <div className="sect">
            <h5>Show or hide</h5>
            <select value={on ? "when" : "always"}
                onChange={(e) => (e.target.value === "always" ? set({ conditions: [] }) : !on && add())}>
                <option value="always">Always show this {noun}</option>
                <option value="when" disabled={all.length === 0}>Show this {noun} only when…</option>
            </select>
            {!on && all.length === 0 && (
                <p className="muted small">Nothing above can be tested yet. Put a checkbox, radio buttons, a list or a dropdown above this {noun}.</p>
            )}

            {on && (
                <>
                    {rule.conditions.length > 1 && (
                        <select value={rule.match} onChange={(e) => set({ match: e.target.value })}>
                            <option value="all">All of these are true</option>
                            <option value="any">Any of these is true</option>
                        </select>
                    )}
                    {rule.conditions.map((c) => (
                        <ShowIfRow key={c.uid} c={c} all={all} onPatch={(p) => patchRow(c.uid, p)}
                            onRemove={() => set({ conditions: rule.conditions.filter((x) => x.uid !== c.uid) })} />
                    ))}
                    <button type="button" className="secondary" onClick={add}>+ Add a condition</button>
                    <p className="muted small">
                        {f.type === "heading"
                            ? "A hidden section title hides every field up to the next section title."
                            : "A hidden field is not asked, not required and not saved."}{" "}
                        A rule can only look at fields above it.
                    </p>
                </>
            )}
        </div>
    );
}

function LookupEditor({ f, patch, connections, fields }) {
    const l = f.lookup || {};
    const set = (p) => patch(f.uid, { lookup: { ...l, ...p } });
    const conn = connections.find((c) => c.name === l.connection);
    const [cols, setCols] = useState([]);
    const listId = `lk-${f.uid}`;

    return (
        <>
            <label><span>Data source</span>
                <select value={l.connection || ""} onChange={(e) => set({ connection: e.target.value, schema: "" })}>
                    <option value="">-- choose --</option>
                    {connections.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.type})</option>)}
                </select></label>
            <SchemaSelect connection={l.connection} value={l.schema || ""} onChange={(v) => set({ schema: v })} fields={fields} />
            <label><span>Query that gives the choices</span>
                <textarea className="code" rows={3} value={l.query || ""} onChange={(e) => set({ query: e.target.value })} /></label>
            <p className="muted small">
                {queryHint(conn?.type)} Example: <code>SELECT NAME, EMAIL FROM SUPPLIERS WHERE CATEGORY = 'FLIGHT' ORDER BY NAME</code>
            </p>
            <p className="muted small">
                <b>Dependent list:</b> to make the choices depend on another field above this one, write its <i>field name</i> in the query with a colon,
                for example <code>WHERE COUNTRY = :country</code>. The list stays disabled until that field has a value, and it clears and reloads
                when the value changes. Use <b>Test query</b> with a sample such as <code>{`{"country": "India"}`}</code>.
                A list can depend on several fields (<code>:country</code> and <code>:state</code>).
            </p>
            {l.connection && l.query && (
                <TestQuery connection={l.connection} schema={l.schema} query={l.query} onColumns={setCols} />
            )}
            <datalist id={listId}>{cols.map((c) => <option key={c} value={c} />)}</datalist>
            <div className="dur">
                <label style={{ flex: 1 }}><span>Value column</span>
                    <input list={listId} value={l.valueColumn || ""} placeholder="NAME" onChange={(e) => set({ valueColumn: e.target.value })} /></label>
                <label style={{ flex: 1 }}><span>Shown as (optional)</span>
                    <input list={listId} value={l.labelColumn || ""} placeholder="same as value" onChange={(e) => set({ labelColumn: e.target.value })} /></label>
            </div>
            <label><span>Also keep these columns of the chosen row</span>
                <input list={listId} value={l.columns || ""} placeholder="EMAIL, CONTACT" onChange={(e) => set({ columns: e.target.value })} /></label>
            <p className="muted small">
                The chosen value is saved as <code>{`{{${f.name}}}`}</code>. A kept column such as EMAIL is saved as <code>{`{{${f.name}_EMAIL}}`}</code>,
                so a later step can send an email to the chosen supplier.
            </p>
        </>
    );
}

function CascadeEditor({ f, patch, fields, connections = [] }) {
    const levels = f.levels || [];
    const db = f.sourceKind === "db";
    const src = f.src || {};
    const setSrc = (p) => patch(f.uid, { src: { ...src, ...p } });
    const [cols, setCols] = useState([]);
    const { tree, errors } = db ? { tree: [], errors: [] } : parseTree(f.treeText, levels.length || 1);
    const counts = countByLevel(tree, levels.length);
    const others = allNames(fields.filter((x) => x.uid !== f.uid));
    const conn = connections.find((c) => c.name === src.connection);
    const listId = `cc-${f.uid}`;

    const free = (label, i, list) => {
        const taken = new Set(others);
        taken.add((f.name || "").toLowerCase());
        list.forEach((l, j) => { if (j !== i) taken.add(l.name.toLowerCase()); });
        return unique(slugName(label) || `level_${i + 1}`, taken, "_");
    };
    const setLevels = (next) => patch(f.uid, { levels: next });
    const setLabel = (i, label) =>
        setLevels(levels.map((l, j) => (j === i ? { ...l, label, name: l.nameAuto ? free(label, i, levels) : l.name } : l)));
    const setName = (i, raw) =>
        setLevels(levels.map((l, j) => (j === i ? { ...l, name: raw.toLowerCase().replace(/[^a-z0-9_]/g, "_"), nameAuto: false } : l)));
    const setColumn = (i, v) => setLevels(levels.map((l, j) => (j === i ? { ...l, column: v } : l)));
    const add = () => {
        const list = [...levels, { name: "", label: `Level ${levels.length + 1}`, nameAuto: true, column: "" }];
        const i = list.length - 1;
        list[i].name = free(list[i].label, i, list);
        setLevels(list);
    };

    return (
        <>
            <div className="small" style={{ fontWeight: 700 }}>Where do the choices come from?</div>
            <label className="inline">
                <input type="radio" checked={!db} onChange={() => patch(f.uid, { sourceKind: "typed" })} />
                Typed here in the designer (no database)
            </label>
            <label className="inline">
                <input type="radio" checked={db} onChange={() => patch(f.uid, { sourceKind: "db" })} />
                From a database table
            </label>

            <div className="small" style={{ fontWeight: 700 }}>
                Levels (the dropdowns, in order){db && " and the column of each"}
            </div>
            <datalist id={listId}>{cols.map((c) => <option key={c} value={c} />)}</datalist>
            {levels.map((l, i) => (
                <div key={i} className="wrow">
                    <input value={l.label} placeholder={`Level ${i + 1}`} onChange={(e) => setLabel(i, e.target.value)} />
                    <input className="mono" style={{ flex: "0 0 30%" }} value={l.name} title="The name used as {{name}}"
                        onChange={(e) => setName(i, e.target.value)} />
                    {db && (
                        <input className="mono" style={{ flex: "0 0 28%" }} list={listId} value={l.column || ""} placeholder="column"
                            title="The column of the query that holds this level" onChange={(e) => setColumn(i, e.target.value)} />
                    )}
                    <button type="button" className="icon danger" disabled={levels.length <= 2} title="Remove this level"
                        onClick={() => setLevels(levels.filter((_, j) => j !== i))}><Icon name="trash" size={15} /></button>
                </div>
            ))}
            <button type="button" className="secondary" disabled={levels.length >= 5} onClick={add}>+ Add a level</button>

            {db ? (
                <>
                    <label><span>Data source</span>
                        <select value={src.connection || ""} onChange={(e) => setSrc({ connection: e.target.value, schema: "" })}>
                            <option value="">-- choose --</option>
                            {connections.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.type})</option>)}
                        </select></label>
                    <SchemaSelect connection={src.connection} value={src.schema || ""} onChange={(v) => setSrc({ schema: v })} fields={fields} />
                    <label><span>Query (one row for each combination)</span>
                        <textarea className="code" rows={4} value={src.query || ""} onChange={(e) => setSrc({ query: e.target.value })} /></label>
                    <p className="muted small" style={{ margin: 0 }}>
                        {queryHint(conn?.type)} Example: <code>SELECT COUNTRY, STATE, CITY FROM PLACES ORDER BY COUNTRY, STATE, CITY</code>.
                        The first column feeds level 1, the second level 2, and so on. Up to 5000 rows.
                        A row with an empty value at some level ends its branch there. A table of rows is not needed per level.
                    </p>
                    {src.connection && src.query && (
                        <TestQuery connection={src.connection} schema={src.schema} query={src.query} onColumns={setCols} />
                    )}
                    <p className="muted small" style={{ margin: 0 }}>
                        The list is read from the database each time the form opens, and checked again when it is sent.
                        Each level is saved on its own: {levels.map((l) => <code key={l.name}>{`{{${l.name}}}`}</code>)}.
                        The whole path is saved as <code>{`{{${f.name}}}`}</code>.
                    </p>
                </>
            ) : (
                <>
                    <label><span>Choices (indent each choice under its parent)</span>
                        <textarea className="code" rows={12} spellCheck={false} value={f.treeText || ""}
                            onChange={(e) => patch(f.uid, { treeText: e.target.value })} /></label>
                    <p className="muted small" style={{ margin: 0 }}>
                        Indent with spaces. Or write one path per line (<code>India &gt; Gujarat &gt; Pune</code>), or paste rows copied from Excel.
                        The same name can appear under different parents. A choice without children ends its branch, so the levels below it show “Not needed”.
                    </p>
                    <pre style={{ fontSize: 12, margin: 0 }}>{"India\n  Gujarat\n    Ahmedabad\n    Sanand\n  Maharashtra\n    Pune\nUnited States\n  Texas\n    Austin"}</pre>
                    <p className="small" style={{ margin: 0 }}>
                        {levels.map((l, i) => `${counts[i]} ${l.label || l.name}`).join(" · ")}
                    </p>
                    {errors.slice(0, 5).map((e, i) => <div key={i} className="field-err">{e}</div>)}
                    {errors.length > 5 && <div className="field-err">…and {errors.length - 5} more.</div>}
                    <p className="muted small" style={{ margin: 0 }}>
                        Each level is saved on its own: {levels.map((l) => <code key={l.name}>{`{{${l.name}}}`}</code>)}. The whole path is saved as <code>{`{{${f.name}}}`}</code>.
                        “Required” means: choose down to the last available level.
                    </p>
                </>
            )}
        </>
    );
}
const FILE_PRESETS = [
    ["", "Any standard document (PDF, images, Word, Excel, CSV, text)"],
    [".pdf", "PDF only"],
    [".png,.jpg,.jpeg", "Images only (PNG, JPG)"],
    [".pdf,.png,.jpg,.jpeg", "PDF or image"],
    [".doc,.docx,.xls,.xlsx,.pdf", "Word, Excel or PDF"],
    [".xls,.xlsx,.csv", "Excel or CSV"],
];

function FileEditor({ f, patch }) {
    const known = FILE_PRESETS.some(([v]) => v === (f.accept || ""));
    return (
        <>
            <label><span>Allowed file types</span>
                <select value={known ? f.accept || "" : "custom"}
                    onChange={(e) => e.target.value !== "custom" && patch(f.uid, { accept: e.target.value })}>
                    {FILE_PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    {!known && <option value="custom">Custom: {f.accept}</option>}
                </select></label>
            <div className="dur">
                <label style={{ flex: 1 }}><span>How many files</span>
                    <select value={f.maxFiles ?? 1} onChange={(e) => patch(f.uid, { maxFiles: Number(e.target.value) })}>
                        {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n === 1 ? "One file" : `Up to ${n}`}</option>)}
                    </select></label>
                <label style={{ flex: 1 }}><span>Largest file (MB)</span>
                    <input type="number" min={1} max={50} value={f.maxSizeMb ?? 20}
                        onChange={(e) => patch(f.uid, { maxSizeMb: e.target.value })} /></label>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
                The person uploads the file while filling in the form. It is checked for type and size here and again on the server.
                It shows on the request page, and a “Send to supplier” step with “Attach the files” attaches it.
                The field saves the file names as <code>{`{{${f.name}}}`}</code>.
            </p>
        </>
    );
}

function FieldBuilder({ fields, onChange, extra = [], earlier = [], departments = [], deptField = "department", connections = [] }) {
    const [open, setOpen] = useState(null);

    const insertAt = (type, at) => {
        const f = newField(type, fields);
        const next = [...fields];
        next.splice(at, 0, f);
        onChange(next);
        setOpen(f.uid);
    };
    const moveTo = (id, to) => {
        const from = fields.findIndex((f) => f.uid === id);
        if (from < 0) return;
        const next = [...fields];
        const [item] = next.splice(from, 1);
        next.splice(to > from ? to - 1 : to, 0, item);
        onChange(next);
    };
    const drop = (p, at) => (p.kind === "new" ? insertAt(p.type, at) : moveTo(p.uid, at));
    const patch = (id, change) => onChange(fields.map((f) => (f.uid === id ? { ...f, ...change } : f)));

    const setLabel = (f, label) => {
        const change = { label };
        if (f.nameAuto) {
            const taken = new Set(fields.filter((x) => x.uid !== f.uid).map((x) => x.name));
            change.name = unique(slugName(label) || "field", taken, "_");
        }
        patch(f.uid, change);
    };
    const setType = (f, type) => {
        const p = { type, options: CHOICE_TYPES.includes(type) && f.options.length === 0 ? ["Option 1", "Option 2", "Option 3"] : f.options };
        if (type === "cascade" && (f.levels || []).length < 2) Object.assign(p, cascadeDefaults(fields));
        patch(f.uid, p);
    };

    const applyLayout = (w) =>
        onChange(fields.map((x) => {
            if (x.type === "heading") return x;
            if (x.type === "textarea") return { ...x, width: "full" };
            if (x.type === "daterange") return { ...x, width: ["third", "quarter"].includes(w) ? "half" : w };
            return { ...x, width: w };
        }));



    return (
        <div className="sect fields">
            <h5>Form controls</h5>
            <p className="muted small">Drag a control into the form below, or click it to add at the end.</p>
            <div className="fpalette">
                {FIELD_ORDER.map((t) => (
                    <div key={t} className="fbtn" role="button" tabIndex={0} draggable
                        onDragStart={(e) => startDrag(e, FIELD_MIME, { kind: "new", type: t })}
                        onDragEnd={endDrag}
                        onClick={() => insertAt(t, fields.length)}
                        onKeyDown={(e) => e.key === "Enter" && insertAt(t, fields.length)}>
                        <Icon name={FIELD_TYPES[t].icon} size={18} />{FIELD_TYPES[t].label}
                    </div>
                ))}
            </div>

            <label><span>Quick layout</span>
                <select value="" onChange={(e) => e.target.value && applyLayout(e.target.value)}>
                    <option value="">Set the width of all fields…</option>
                    <option value="full">1 column</option>
                    <option value="half">2 columns</option>
                    <option value="third">3 columns</option>
                    <option value="quarter">4 columns</option>
                </select></label>

            <div className="flist">
                {fields.length === 0 && <div className="mini-empty">Drop a control here.</div>}
                <DropZone mime={FIELD_MIME} label="Insert here" onDrop={(p) => drop(p, 0)} />
                {fields.map((f, i) => (
                    <div key={f.uid}>
                        <div className={`fcard${open === f.uid ? " open" : ""}`}>
                            <div className="fhead" draggable
                                onDragStart={(e) => startDrag(e, FIELD_MIME, { kind: "move", uid: f.uid })}
                                onDragEnd={endDrag}
                                onClick={() => setOpen(open === f.uid ? null : f.uid)}>
                                <Icon name="grip" size={14} className="grip" />
                                <span className="ficon"><Icon name={FIELD_TYPES[f.type].icon} size={15} /></span>
                                <span className="flabel">{f.label || "(no label)"}{f.required && " *"}</span>
                                <small>{FIELD_TYPES[f.type].label}{f.showIf?.conditions?.length > 0 ? " · conditional" : ""}</small>
                                <button type="button" className="icon" title="Remove"
                                    onClick={(e) => { e.stopPropagation(); onChange(fields.filter((x) => x.uid !== f.uid)); }}><Icon name="trash" size={15} /></button>
                            </div>
                            {open === f.uid && (
                                <div className="fbody">
                                    <label><span>{f.type === "heading" ? "Title" : "Label (what the person sees)"}</span>
                                        <input value={f.label} onChange={(e) => setLabel(f, e.target.value)} /></label>
                                    <label><span>Type</span>
                                        <select value={f.type} onChange={(e) => setType(f, e.target.value)}>
                                            {FIELD_ORDER.map((t) => <option key={t} value={t}>{FIELD_TYPES[t].label}</option>)}
                                        </select></label>
                                    <label><span>Help text (optional, shown under the field)</span>
                                        <input value={f.help || ""} onChange={(e) => patch(f.uid, { help: e.target.value })} /></label>
                                    {["text", "textarea", "number"].includes(f.type) && (
                                        <label><span>Hint inside the box (optional)</span>
                                            <input value={f.placeholder || ""} onChange={(e) => patch(f.uid, { placeholder: e.target.value })} /></label>
                                    )}
                                    {f.type !== "heading" && (
                                        <label><span>Width</span>
                                            <select value={f.width || "full"} onChange={(e) => patch(f.uid, { width: e.target.value })}>
                                                {FIELD_WIDTHS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                                            </select></label>
                                    )}
                                    {!["heading", "calc"].includes(f.type) && (
                                        <label className="inline">
                                            <input type="checkbox" checked={f.required} onChange={(e) => patch(f.uid, { required: e.target.checked })} />
                                            Required
                                        </label>
                                    )}
                                    {CHOICE_TYPES.includes(f.type) && (
                                        <label><span>Options (one per line)</span>
                                            <textarea rows={4} value={f.options.join("\n")}
                                                onChange={(e) => patch(f.uid, { options: e.target.value.split("\n") })} /></label>
                                    )}
                                    {f.type === "checklist" && (
                                        <p className="muted small">
                                            The ticked items are saved as one text, for example <code>Flight, Hotel</code>.
                                            To test one choice, use “includes the choice”. Options cannot contain commas.
                                        </p>
                                    )}
                                    {f.type === "department" && (
                                        <p className="muted small">
                                            The choices are the departments listed on the Start panel, and the field is named there too.
                                        </p>
                                    )}
                                    {f.type === "daterange" && (
                                        <p className="muted small">
                                            Creates <code>{`{{${f.name}_from}}`}</code>, <code>{`{{${f.name}_to}}`}</code> and <code>{`{{${f.name}_days}}`}</code>.
                                            It is shown at least half width.
                                        </p>
                                    )}
                                    {f.type === "calc" && <CalcEditor f={f} patch={patch} choices={[...extra, ...numericAbove(fields, i)]} />}
                                    {f.type === "file" && <FileEditor f={f} patch={patch} />}
                                    {f.type === "cascade" && <CascadeEditor f={f} patch={patch} fields={fields} connections={connections} />}
                                    {f.type === "lookup" && <LookupEditor f={f} patch={patch} connections={connections} fields={earlier} />}

                                    <ShowIfEditor f={f} index={i} fields={fields} earlier={earlier}
                                        departments={departments} deptField={deptField} patch={patch} />

                                    {f.type !== "department" && f.type !== "heading" && (
                                        <label><span>Field name (used as <code>{`{{${f.name || "name"}}}`}</code>)</span>
                                            <input value={f.name}
                                                onChange={(e) => patch(f.uid, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"), nameAuto: false })} /></label>
                                    )}
                                </div>
                            )}
                        </div>
                        <DropZone mime={FIELD_MIME} label="Insert here" onDrop={(p) => drop(p, i + 1)} />
                    </div>
                ))}
            </div>
        </div>
    );
}
function LinkHint({ url, fields }) {
    const known = new Set(fields.map((f) => f.name.toLowerCase()));
    const names = placeholderNames(url, known);
    const unknown = names.filter((n) => !known.has(n.toLowerCase()) && !n.includes("."));
    const text = (url || "").trim();
    const hostOk = /^https?:\/\/[^/?#{}\s]+(?=[/?#]|$)/i.test(text);

    return (
        <div className="sect">
            {text && !hostOk && (
                <div className="field-err">Start with http:// or https:// and a fixed server name (no {"{{ }}"} in the server part).</div>
            )}
            {names.length > 0 && (
                <div>
                    <span className="muted small">Values used: </span>
                    {names.map((n) => (
                        <code key={n} style={unknown.includes(n) ? { background: "#fef3c7" } : undefined}>{n}</code>
                    ))}
                </div>
            )}
            {unknown.length > 0 && (
                <div className="field-err">
                    Not collected before this step: {unknown.join(", ")}. Move this step later, or fix the name.
                </div>
            )}
            <p className="muted small">
                Use <code>{"{{id}}"}</code> for a value, and <code>{"{{id+1}}"}</code> or <code>{"{{id-2}}"}</code> to add or subtract a whole number. Pick a field with “Insert field…”, then type the +1 yourself.
                If a value is missing when the request runs, the step fails with a clear message and can be retried.
            </p>
        </div>
    );
}

// ---------------------------------------------------------------- panels
function ApplyRequesters({ processKey, disabled }) {
    const [msg, setMsg] = useState("");
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true); setMsg("");
        try {
            const r = await api.post(`/api/instances/resolve-requesters?processKey=${encodeURIComponent(processKey)}`);
            setMsg(`Updated ${r.updated} existing request(s).`);
        } catch (e) { setMsg(e.message); } finally { setBusy(false); }
    };
    return (
        <div>
            <button type="button" className="secondary" disabled={disabled || busy} onClick={run}>
                {busy ? "Working..." : "Apply to existing requests"}
            </button>
            {msg && <span className="small"> {msg}</span>}
            {disabled && <p className="muted small">Save the process first.</p>}
        </div>
    );
}

function LinksEditor({ links, onChange, fields }) {
    const [sample, setSample] = useState('{"id": 41}');
    let data = {};
    let sampleErr = "";
    try { data = JSON.parse(sample || "{}"); } catch { sampleErr = "The sample is not valid JSON."; }

    const patch = (id, p) => onChange(links.map((l) => (l.uid === id ? { ...l, ...p } : l)));

    return (
        <div className="sect">
            <h5>Document links</h5>
            <p className="muted small">
                Links shown on every request of this process, filled in from its data. Use <code>{"{{id}}"}</code> for a
                value and <code>{"{{id+1}}"}</code> or <code>{"{{id-2}}"}</code> to add or subtract a whole number.
                Pick a field with “Insert field…”, then type the +1 yourself.
            </p>

            {links.map((l) => {
                const r = buildLink(l.url, data);
                const hostOk = /^https?:\/\/[^/?#{}\s]+(?=[/?#]|$)/i.test(l.url.trim());
                return (
                    <div key={l.uid} className="linkedit">
                        <label><span>Link text</span>
                            <input value={l.label} placeholder="Open the report" onChange={(e) => patch(l.uid, { label: e.target.value })} /></label>
                        <label><span>Address (URL)</span>
                            <PlaceholderInput multiline rows={3} value={l.url} fields={fields}
                                onChange={(v) => patch(l.uid, { url: v })}
                                placeholder="https://meaisrv014:9012/Document/PrintReport/{{id}}?mid={{id+1}}&sid={{id+2}}&Type=M" /></label>
                        {l.url.trim() && !hostOk && (
                            <div className="field-err">Start with http:// or https:// and a fixed server name (no {"{{ }}"} in the server part).</div>
                        )}
                        {l.url.trim() && hostOk && !sampleErr && (
                            <div className="small">
                                {r.valid
                                    ? <>Preview: <code className="wrap">{r.url}</code></>
                                    : <span className="field-err">Preview needs a value for: {r.missing.join(", ")}</span>}
                            </div>
                        )}
                        <button type="button" className="danger" onClick={() => onChange(links.filter((x) => x.uid !== l.uid))}>
                            Remove link
                        </button>
                    </div>
                );
            })}

            <button type="button" className="secondary" onClick={() => onChange([...links, { uid: uid(), label: "", url: "" }])}>
                + Add a link
            </button>

            {links.length > 0 && (
                <label><span>Try it with sample data (JSON)</span>
                    <input value={sample} onChange={(e) => setSample(e.target.value)} /></label>
            )}
            {sampleErr && <div className="field-err">{sampleErr}</div>}
        </div>
    );
}

export function LinksProps({ state, change }) {
    const fields = availableFields(state, state.steps.length);
    return (
        <div>
            <div className="phead" style={{ "--c": "#0d9488" }}>
                <span className="badge-ico"><Icon name="link" size={18} /></span>
                <div><small>Request page</small><b>Document links</b></div>
            </div>
            <div className="form">
                <LinksEditor links={state.links || []} fields={fields}
                    onChange={(links) => change((s) => ({ ...s, links }))} />
            </div>
        </div>
    );
}


function NotifyEditor({ state, change, fields }) {
    const events = [
        ["fileUploaded", "When a file is uploaded", "A file added in a form or upload step."],
        ["requestEnded", "When the request ends", "Completed, rejected or cancelled."],
    ];
    const cur = () => state.notify || emptyNotify();
    const set = (k, p) => change((s) => {
        const base = s.notify || emptyNotify();
        return { ...s, notify: { ...base, [k]: { ...base[k], ...p } } };
    });
    return (
        <div className="sect">
            <h5>Send emails when…</h5>
            {events.map(([k, label, hint]) => {
                const r = cur()[k];
                return (
                    <div key={k} className="nrule">
                        <label className="inline"><input type="checkbox" checked={r.on} onChange={(e) => set(k, { on: e.target.checked })} /><b>{label}</b></label>
                        <small className="muted">{hint}</small>
                        {r.on && (
                            <>
                                <label className="inline"><input type="checkbox" checked={r.toRequester} onChange={(e) => set(k, { toRequester: e.target.checked })} />The requester</label>
                                <label className="inline"><input type="checkbox" checked={r.toStarter} onChange={(e) => set(k, { toStarter: e.target.checked })} />The person who started it</label>
                                <UserPicker value={r.to} fields={fields} onChange={(to) => set(k, { to })} placeholder="Add other people or groups…" />
                                <label><span>Extra message (optional)</span>
                                    <PlaceholderInput multiline rows={2} value={r.message} fields={fields} onChange={(m) => set(k, { message: m })} /></label>
                            </>
                        )}
                    </div>
                );
            })}
            <p className="muted small">A requester is emailed only when an address can be found: an email in the data, or their company account.</p>
        </div>
    );
}

function StartersEditor({ state, change }) {
    const mode = state.startMode || "all";
    return (
        <div className="sect">
            <h5>Who can start this process?</h5>
            <label className="inline">
                <input type="radio" checked={mode === "all"} onChange={() => change((s) => ({ ...s, startMode: "all" }))} />
                Everyone who signs in
            </label>
            <label className="inline">
                <input type="radio" checked={mode === "some"} onChange={() => change((s) => ({ ...s, startMode: "some" }))} />
                Only these people and groups
            </label>
            {mode === "some" && (
                <UserPicker value={state.startableBy || []} placeholder="Search people or groups…"
                    onChange={(v) => change((s) => ({ ...s, startableBy: v }))} />
            )}
            <p className="muted small" style={{ margin: 0 }}>
                Other people do not see this process on the Processes page and cannot start it. Administrators always see everything.
                This does not change who can see a <i>request</i>: approvers, assignees, observers and requesters still see the requests they take part in.
            </p>
        </div>
    );
}

export function ProcessProps({ state, change, connections, dirty, onSelect }) {
    const t = state.trigger;
    const fields = availableFields(state, state.steps.length);
    const setT = (patch) => change((s) => ({ ...s, trigger: { ...s.trigger, ...patch } }));
    const conn = connections.find((c) => c.name === t.connection);

    return (
        <div>
            <div className="phead" style={{ "--c": "#16a34a" }}>
                <span className="badge-ico"><Icon name="play" size={18} /></span>
                <div><small>Process</small><b>Settings and start trigger</b></div>
            </div>
            <div className="form">
                <label><span>Name</span>
                    <input value={state.name}
                        onChange={(e) => {
                            const name = e.target.value;
                            change((s) => ({ ...s, name, key: s.isNew && !s.keyTouched ? slugKey(name) : s.key }));
                        }} /></label>
                <label><span>Key {state.isNew ? "(letters, numbers, -)" : "(fixed once saved)"}</span>
                    <input value={state.key} disabled={!state.isNew}
                        onChange={(e) => change((s) => ({ ...s, keyTouched: true, key: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") }))} /></label>
                <label><span>Description</span>
                    <textarea rows={2} value={state.description}
                        onChange={(e) => change((s) => ({ ...s, description: e.target.value }))} /></label>

                <div className="sect">
                    <h5>How does it start?</h5>
                    <label className="inline">
                        <input type="radio" checked={t.type === "Manual"} onChange={() => setT({ type: "Manual" })} />
                        Someone starts it by hand
                    </label>
                    <label className="inline">
                        <input type="radio" checked={t.type === "DatabasePoll"} onChange={() => setT({ type: "DatabasePoll" })} />
                        Automatically, when new rows appear in a database
                    </label>

                    {t.type === "DatabasePoll" && (
                        <>
                            <label><span>Data source</span>
                                <select value={t.connection} onChange={(e) => { setT({ connection: e.target.value, schema: "" }); change((s) => ({ ...s, triggerColumns: [] })); }}>
                                    <option value="">-- choose --</option>
                                    {connections.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.type})</option>)}
                                </select></label>
                            {connections.length === 0 && <p className="muted small">No data sources yet. Add one under Connections.</p>}
                            <SchemaSelect connection={t.connection} value={t.schema} onChange={(v) => setT({ schema: v })} />
                            <label><span>Query that finds the rows to start from</span>
                                <textarea className="code" rows={4} value={t.query} onChange={(e) => setT({ query: e.target.value })} /></label>
                            <p className="muted small">{queryHint(conn?.type)} Filter to new rows only, for example WHERE STATUS = 'NEW'.</p>
                            {t.connection && t.query && (
                                <TestQuery connection={t.connection} schema={t.schema} query={t.query}
                                    onColumns={(cols) => change((s) => ({ ...s, triggerColumns: cols }))} />
                            )}
                            <label><span>Column that uniquely identifies a row</span>
                                {state.triggerColumns.length > 0 ? (
                                    <select value={t.keyColumn} onChange={(e) => setT({ keyColumn: e.target.value })}>
                                        <option value="">-- choose --</option>
                                        {state.triggerColumns.map((c) => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                ) : (
                                    <input value={t.keyColumn} placeholder="e.g. ID" onChange={(e) => setT({ keyColumn: e.target.value })} />
                                )}
                            </label>
                            <label><span>Check every (minutes)</span>
                                <input type="number" min={1} value={t.everyMinutes} onChange={(e) => setT({ everyMinutes: e.target.value })} /></label>
                        </>
                    )}
                </div>

                <div className="sect">
                    <h5>Who can observe?</h5>
                    <UserPicker value={state.observers || []} fields={availableFields(state, 0)}
                        onChange={(observers) => change((s) => ({ ...s, observers }))} />
                    <p className="muted small">
                        Observers can open every request of this process and follow it, but cannot act on it. They get an email when a request starts.
                    </p>
                </div>

                <div className="sect">
                    <h5>Who is the requester?</h5>
                    <p className="muted small">
                        The person the request is for. They can open it and its documents, but cannot act on it.
                        Pick a field that holds a username or email, such as the creator.
                    </p>
                    <UserPicker value={state.requesters || []} fields={availableFields(state, state.steps.length)}
                        onChange={(requesters) => change((s) => ({ ...s, requesters }))} />
                    <p className="muted small">
                        If your data only has an ID, add a <b>Fetch data</b> step first that looks up the username from your user table,
                        then pick that username here. You can also type <code>{"{{USERNAME}}"}</code> and press Enter.
                    </p>
                    {!state.isNew && (state.requesters || []).length > 0 &&
                        <ApplyRequesters processKey={state.key} disabled={dirty} />}
                </div>
                <StartersEditor state={state} change={change} />
                <NotifyEditor state={state} change={change} fields={availableFields(state, state.steps.length)} />
                <DepartmentsEditor state={state} change={change} />
                <HierarchyView state={state} change={change} onSelect={onSelect} />
            </div>
            <LinksEditor links={state.links || []} fields={fields}
                onChange={(links) => change((s) => ({ ...s, links }))} />
        </div>
    );
}

function ConditionsEditor({ title, value, fields, steps = [], index = 0, allowOpposite, onChange, help,
    emptyText = "No condition: this step always runs." }) {
    const rc = value || { match: "all", conditions: [] };
    const set = (p) => onChange({ ...rc, ...p });
    const known = new Set(fields.map((f) => f.name.toLowerCase()));
    const earlier = allowOpposite ? steps.slice(0, index).filter((s) => s.runIf?.conditions?.length) : [];
    const patch = (id, p) => set({ conditions: rc.conditions.map((c) => (c.uid === id ? { ...c, ...p } : c)) });

    return (
        <div className="sect">
            <h5>{title}</h5>
            <datalist id="fl-cond">
                {fields.map((f) => <option key={f.name} value={f.name}>{f.label} ({f.source})</option>)}
            </datalist>

            {rc.conditions.length === 0 && <p className="muted small">{emptyText}</p>}

            {rc.conditions.length > 1 && (
                <select value={rc.match} onChange={(e) => set({ match: e.target.value })}>
                    <option value="all">All of these are true</option>
                    <option value="any">Any of these is true</option>
                </select>
            )}

            {rc.conditions.map((c) => {
                const unknown = c.field.trim() && !known.has(c.field.trim().toLowerCase()) && !c.field.includes(".");
                return (
                    <div key={c.uid} className="cond">
                        <input list="fl-cond" value={c.field} placeholder="field, e.g. amount"
                            onChange={(e) => patch(c.uid, { field: e.target.value })} />
                        <select value={c.op} onChange={(e) => patch(c.uid, { op: e.target.value })}>
                            {Object.entries(OPS).map(([k, o]) => <option key={k} value={k}>{o.label}</option>)}
                        </select>
                        {OPS[c.op]?.needsValue && (
                            <input value={c.value} placeholder="value, or a {{field}}"
                                onChange={(e) => patch(c.uid, { value: e.target.value })} />
                        )}
                        <button type="button" className="icon danger" title="Remove"
                            onClick={() => set({ conditions: rc.conditions.filter((x) => x.uid !== c.uid) })}>
                            <Icon name="x" size={14} />
                        </button>
                        {unknown && (
                            <div className="field-err" style={{ flexBasis: "100%" }}>
                                Nothing collected before this step is called “{c.field}”. Ignore this if it comes from the starting data.
                            </div>
                        )}
                    </div>
                );
            })}

            <div className="actions">
                <button type="button" className="secondary"
                    onClick={() => set({ conditions: [...rc.conditions, { uid: uid(), field: "", op: "eq", value: "" }] })}>
                    + Add a condition
                </button>
                {rc.conditions.length > 0 && (
                    <button type="button" className="secondary" onClick={() => set({ conditions: [] })}>Remove all</button>
                )}
            </div>

            {earlier.length > 0 && (
                <select value="" onChange={(e) => {
                    const s = steps.find((x) => x.uid === e.target.value);
                    if (s) onChange(invertConditions(s.runIf));
                }}>
                    <option value="">Use the opposite (else) of an earlier step…</option>
                    {earlier.map((s) => <option key={s.uid} value={s.uid}>{s.name}: {condSummary(s.runIf)}</option>)}
                </select>
            )}

            <p className="muted small">{help}</p>
        </div>
    );
}

function ScheduleEditor({ step, patch, fields }) {
    const unit = (key, ukey, ph = "none") => (
        <div className="dur">
            <input type="number" min={0} value={step[key]} placeholder={ph} onChange={(e) => patch({ [key]: e.target.value })} />
            <select value={step[ukey]} onChange={(e) => patch({ [ukey]: e.target.value })}>
                <option value="hours">hours</option><option value="days">days</option>
            </select>
        </div>
    );
    const hasDue = Number(step.dueN) > 0;
    return (
        <div className="sect">
            <h5>Deadline and reminders</h5>
            <label><span>Due after the step starts waiting</span>{unit("dueN", "dueUnit")}</label>
            <label><span>Remind the people responsible every</span>{unit("remN", "remUnit")}</label>
            <p className="muted small">
                Overdue tasks turn red in My Tasks and Requests. Reminders are emailed while the step is waiting (at most 10).
                Leave a box empty for none.
            </p>

            <label className="inline">
                <input type="checkbox" checked={!!step.escOn} disabled={!hasDue}
                    onChange={(e) => patch({ escOn: e.target.checked })} />
                Escalate when the deadline is missed
            </label>
            {!hasDue && <p className="muted small">Set a deadline first to switch escalation on.</p>}

            {step.escOn && hasDue && (
                <div className="nrule">
                    <label><span>Escalate this long after the deadline (empty = at the deadline)</span>
                        {unit("escN", "escUnit", "at the deadline")}</label>
                    <label><span>What happens</span>
                        <select value={step.escAction} onChange={(e) => patch({ escAction: e.target.value })}>
                            <option value="forward">Forward the task to someone else (for example a manager)</option>
                            <option value="reject">Reject the request automatically</option>
                            <option value="notify">Only tell someone</option>
                        </select></label>
                    {step.escAction !== "reject" && (
                        <label><span>{step.escAction === "forward" ? "Forward to" : "Tell"}</span>
                            <UserPicker value={step.escTo || []} fields={fields} onChange={(escTo) => patch({ escTo })} /></label>
                    )}
                    <label><span>Message (optional)</span>
                        <PlaceholderInput multiline rows={2} value={step.escMessage || ""} fields={fields}
                            onChange={(v) => patch({ escMessage: v })} /></label>
                    <p className="muted small">
                        {step.escAction === "forward" && "The people who had the task are replaced by the people above, and get an email about it. A person who is already on the step is not added again."}
                        {step.escAction === "reject" && "The request is rejected and closed. Every step still open is skipped, and the “request ended” emails go out."}
                        {step.escAction === "notify" && "The task stays where it is. The people above get an email."}
                    </p>
                </div>
            )}
        </div>
    );
}

function AttachEditor({ step, steps, index, patch }) {
    const sources = steps.slice(0, index).filter((s) => s.type === "Form" || s.type === "Upload");
    const toggle = (key) =>
        patch({ attachFrom: step.attachFrom.includes(key) ? step.attachFrom.filter((k) => k !== key) : [...step.attachFrom, key] });
    return (
        <div className="sect">
            <label className="inline">
                <input type="checkbox" checked={!!step.attachFiles} onChange={(e) => patch({ attachFiles: e.target.checked })} />
                Attach the files that were uploaded
            </label>
            {step.attachFiles && (
                <>
                    <p className="muted small">
                        {step.attachFrom.length ? "Only files from the steps ticked below." : "Files from every earlier step. Tick steps to limit it."}
                    </p>
                    {sources.map((s) => (
                        <label key={s.uid} className="checkrow">
                            <input type="checkbox" checked={step.attachFrom.includes(s.key)} onChange={() => toggle(s.key)} />{s.name}
                        </label>
                    ))}
                    <p className="muted small">Up to 10 files and 15 MB together. Your mail server may allow less.</p>
                </>
            )}
        </div>
    );
}

function LanesEditor({ step, steps, patch, change }) {
    const { confirm } = useDialogs();
    const lanes = step.lanes || [];
    const add = () => {
        if (lanes.length >= 6) return;
        let n = lanes.length + 1;
        while (lanes.some((l) => l.id === `l${n}`)) n++;
        patch({ lanes: [...lanes, { id: `l${n}`, name: `Path ${lanes.length + 1}` }] });
    };
    const drop = async (l) => {
        const inside = lanesCount(steps, step.uid, l.id);
        if (inside && !(await confirm(`Remove "${l.name}" and the ${inside} step(s) in it?`,
            { title: "Remove path", okLabel: "Remove", danger: true }))) return;
        change((s) => ({ ...s, steps: removeLane(s.steps, step.uid, l.id) }));
    };
    return (
        <div className="sect">
            <h5>Paths that run at the same time</h5>
            {lanes.map((l) => (
                <div key={l.id} className="wrow">
                    <input value={l.name} placeholder="e.g. Flight"
                        onChange={(e) => patch({ lanes: lanes.map((x) => (x.id === l.id ? { ...x, name: e.target.value } : x)) })} />
                    <button type="button" className="icon danger" disabled={lanes.length <= 2} title="Remove this path" onClick={() => drop(l)}>
                        <Icon name="trash" size={15} />
                    </button>
                </div>
            ))}
            <button type="button" className="secondary" disabled={lanes.length >= 6} onClick={add}>+ Add a path</button>
            <p className="muted small">
                Every path starts at the same moment. The steps after the block run when all paths are finished.
                An End step inside a path closes the whole request.
            </p>
        </div>
    );
}

function ApprovalEditor({ step, state, patch, fields }) {
    const depts = state.departments || [];
    const rows = step.deptRows || [];
    const rowOf = (name) =>
        rows.find((r) => r.department.toLowerCase() === name.toLowerCase()) || { department: name, approvers: [], skip: false };
    const setRow = (name, p) => {
        const next = { ...rowOf(name), ...p, department: name };
        patch({ deptRows: [...rows.filter((r) => r.department.toLowerCase() !== name.toLowerCase()), next] });
    };

    return (
        <>
            <div className="small" style={{ fontWeight: 700 }}>Who approves?</div>
            <label className="inline">
                <input type="radio" checked={!step.byDept} onChange={() => patch({ byDept: false })} />
                The same people for every department
            </label>
            <label className="inline">
                <input type="radio" checked={!!step.byDept} onChange={() => patch({ byDept: true })} />
                Different people for each department
            </label>

            {!step.byDept && <UserPicker value={step.approvers} onChange={(a) => patch({ approvers: a })} fields={fields} />}

            {step.byDept && (depts.length === 0 ? (
                <div className="warnbar">List the departments first: click <b>Start</b> in the flow, then use “Departments”.</div>
            ) : (
                <>
                    <p className="muted small" style={{ margin: 0 }}>
                        The department is read from the field <code>{state.deptField || "department"}</code>.
                    </p>
                    {depts.map((d) => {
                        const r = rowOf(d);
                        return (
                            <div key={d} className="drow">
                                <b>{d}</b>
                                {r.skip
                                    ? <p className="muted small" style={{ margin: 0 }}>No approval is needed for this department at this level.</p>
                                    : <UserPicker value={r.approvers} fields={fields} placeholder={`Approvers for ${d}…`}
                                        onChange={(a) => setRow(d, { approvers: a })} />}
                                <label className="inline">
                                    <input type="checkbox" checked={r.skip} onChange={(e) => setRow(d, { skip: e.target.checked })} />
                                    Skip this level for {d}
                                </label>
                            </div>
                        );
                    })}
                    <div className="drow">
                        <b>All other departments</b>
                        <UserPicker value={step.approvers} fields={fields} placeholder="Used for a department with no entry above…"
                            onChange={(a) => patch({ approvers: a })} />
                        <small className="muted">Leave empty only if every department above is filled in. It is also used when the department is unknown.</small>
                    </div>
                </>
            ))}

            <label className="inline">
                <input type="checkbox" checked={!!step.requireAll} onChange={(e) => patch({ requireAll: e.target.checked })} />
                Every approver must approve
            </label>
            <p className="muted small">
                Everyone listed gets an email.{" "}
                {step.requireAll
                    ? "The step finishes when all of them have approved. One rejection stops the request."
                    : "One approval completes the step. One rejection stops the request."}
            </p>
        </>
    );
}

function DepartmentsEditor({ state, change }) {
    const list = state.departments || [];
    const [text, setText] = useState("");

    const add = (raw) => {
        const have = new Set(list.map((x) => x.toLowerCase()));
        const next = [...list];
        raw.split(/[\n;,]+/).map((x) => x.trim()).filter(Boolean).forEach((x) => {
            if (x.length <= 100 && !have.has(x.toLowerCase())) { have.add(x.toLowerCase()); next.push(x); }
        });
        change((s) => ({ ...s, departments: next }));
        setText("");
    };
    const remove = (name) => change((s) => ({ ...s, departments: (s.departments || []).filter((x) => x !== name) }));

    return (
        <div className="sect">
            <h5>Departments</h5>
            <p className="muted small" style={{ margin: 0 }}>
                List them once. A Department field in a form gets this list as its dropdown, and approval steps can have different approvers for each one.
            </p>
            <div className="chips-edit">
                {list.map((d) => (
                    <span key={d} className="chip">{d}<button type="button" className="x" onClick={() => remove(d)}>×</button></span>
                ))}
                <input value={text} placeholder="Add a department, press Enter"
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (text.trim()) add(text); }
                        else if (e.key === "Backspace" && !text && list.length) remove(list[list.length - 1]);
                    }}
                    onBlur={() => text.trim() && add(text)} />
            </div>
            <label><span>Name of the field that holds the department</span>
                <input value={state.deptField || ""}
                    onChange={(e) => change((s) => ({ ...s, deptField: e.target.value.replace(/[^\w.\-]/g, "") }))} /></label>
            <p className="muted small" style={{ margin: 0 }}>
                The Department form field uses this name. If the department comes from your database instead, type the column name here (for example DEPARTMENT).
                Removing a department also removes its approvers; to rename one, add the new name and set its approvers again.
            </p>
        </div>
    );
}

function HierarchyView({ state, change, onSelect }) {
    const depts = state.departments || [];
    const levels = state.steps.filter((s) => s.type === "Approval");
    const names = (list) => list.map((a) => (a.startsWith("group:") ? `${a.slice(6)} (group)` : a)).join(", ");

    const chain = (d) => levels.map((s) => {
        if (!s.byDept) return { s, text: names(s.approvers), tag: "same for all" };
        const r = (s.deptRows || []).find((x) => x.department.toLowerCase() === d.toLowerCase());
        if (r?.skip) return { s, tag: "skipped", skip: true };
        if (r && r.approvers.length) return { s, text: names(r.approvers) };
        if (s.approvers.length) return { s, text: names(s.approvers), tag: "other departments" };
        return { s, tag: "missing", miss: true };
    });

    const addLevel = () => change((st) => {
        const n = st.steps.filter((x) => x.type === "Approval").length + 1;
        const step = { ...newStep("Approval", st.steps), name: `Level ${n} approval`, byDept: (st.departments || []).length > 0 };
        return { ...st, steps: insertStep(st.steps, step, null, laneSize(st.steps, null)) };
    });

    return (
        <div className="sect">
            <h5>Approval levels by department</h5>
            {levels.length === 0 && <p className="muted small" style={{ margin: 0 }}>No approval steps yet.</p>}
            {levels.length > 0 && depts.length === 0 && (
                <p className="muted small" style={{ margin: 0 }}>Add departments above to see the chain of approvals for each one.</p>
            )}
            {levels.length > 0 && depts.map((d) => (
                <div key={d} className="hcard">
                    <b>{d}</b>
                    {chain(d).map((c, i) => (
                        <div key={c.s.uid} className="hstep">
                            <span className="hnum">{i + 1}</span>
                            <div>
                                <button type="button" className="link" onClick={() => onSelect?.(c.s.uid)}>{c.s.name}</button>
                                {c.tag && <span className={`htag${c.skip ? " skip" : ""}${c.miss ? " miss" : ""}`}>{c.tag}</span>}
                                <div className="muted small">{c.text || (c.skip ? "No approval needed" : c.miss ? "No approvers set" : "")}</div>
                            </div>
                        </div>
                    ))}
                </div>
            ))}
            <button type="button" className="secondary" onClick={addLevel}>+ Add an approval level</button>
        </div>
    );
}

export function StepProps({ step, index, state, change, connections }) {
    const patch = (p) => change((s) => ({ ...s, steps: s.steps.map((x) => (x.uid === step.uid ? { ...x, ...p } : x)) }));
    const fields = availableFields(state, index);
    const meta = STEP_TYPES[step.type];
    const conn = connections.find((c) => c.name === step.connection);

    return (
        <div>
            <div className="phead" style={{ "--c": meta.color }}>
                <span className="badge-ico"><Icon name={meta.icon} size={18} /></span>
                <div><small>{meta.label}</small><b>{step.name || "Untitled step"}</b></div>
            </div>
            <div className="form">
                <label><span>Step name</span>
                    <input value={step.name} onChange={(e) => patch({ name: e.target.value })} /></label>
                {step.type === "Upload" && (
                    <p className="muted">The person uploads a file here (PDF, image, Word, Excel, CSV or text, up to 20 MB). The request waits until a file is uploaded.</p>
                )}
                {step.type === "Form" && (
                    <>
                        {(step.type === "Form" || step.type === "Upload") && (
                            <div className="sect">
                                <h5>Who does this?</h5>
                                <UserPicker value={step.assignees} onChange={(a) => patch({ assignees: a })} fields={fields} />
                                <p className="muted small">
                                    Leave empty to let anyone open it. Assigned people get an email and see it under My Tasks.
                                </p>
                            </div>
                        )}
                        <FieldBuilder fields={step.fields} onChange={(f) => patch({ fields: f })}
                            extra={fields.filter((x) => !x.type || x.type === "number" || x.type === "calc")
                                .map((x) => ({ name: x.name, label: x.label || x.name }))}
                            earlier={fields} departments={state.departments} deptField={state.deptField} connections={connections} />
                        <label className="inline">
                            <input type="checkbox" checked={step.allowUpload} onChange={(e) => patch({ allowUpload: e.target.checked })} />
                            Let the person attach a file to this form
                        </label>
                        <FormPreview fields={step.fields} allowUpload={step.allowUpload} departments={state.departments} />
                    </>
                )}

                {step.type === "Approval" && <ApprovalEditor step={step} state={state} patch={patch} fields={fields} />}

                {(step.type === "Dispatch" || step.type === "Notify") && (
                    <>
                        <label><span>Send to (separate several with ;)</span>
                            <PlaceholderInput value={step.sendTo} onChange={(v) => patch({ sendTo: v })} fields={fields}
                                placeholder="supplier@example.com" /></label>
                        <label><span>Subject{step.type === "Dispatch" ? " (optional)" : ""}</span>
                            <PlaceholderInput value={step.subject} onChange={(v) => patch({ subject: v })} fields={fields} /></label>
                        <label><span>Message (optional)</span>
                            <PlaceholderInput multiline value={step.body} onChange={(v) => patch({ body: v })} fields={fields}
                                placeholder="Please book {{from}} to {{to}}" /></label>
                        {step.type === "Dispatch" && (
                            <p className="muted small">Leave the message empty to email everything collected so far as a table.</p>
                        )}
                    </>
                )}


                {step.type === "Upload" && (
                    <p className="muted">The person uploads a file here (PDF, image, Word, Excel, CSV or text, up to 20 MB), for example a booking confirmation. The request waits until a file is uploaded.</p>
                )}
                {step.type === "Link" && (
                    <>
                        <label><span>Link text</span>
                            <PlaceholderInput value={step.linkLabel} onChange={(v) => patch({ linkLabel: v })} fields={fields}
                                placeholder="Open the report" /></label>
                        <label><span>Link address (URL)</span>
                            <PlaceholderInput multiline rows={4} value={step.url} onChange={(v) => patch({ url: v })} fields={fields}
                                placeholder="https://google.com" /></label>
                        <LinkHint url={step.url} fields={fields} />
                        <p className="muted small">
                            Later steps can use this link as <code>{`{{${step.key}.url}}`}</code>, for example in an email.
                        </p>
                    </>
                )}
                {step.type === "DataFetch" && (
                    <>
                        <label><span>Data source</span>
                            <select value={step.connection} onChange={(e) => patch({ connection: e.target.value, schema: "", columns: [] })}>
                                <option value="">-- choose --</option>
                                {connections.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.type})</option>)}
                            </select></label>
                        {connections.length === 0 && <p className="muted small">No data sources yet. Add one under Connections.</p>}
                        <SchemaSelect connection={step.connection} value={step.schema} onChange={(v) => patch({ schema: v })} fields={fields} />
                        <label><span>Query</span>
                            <textarea className="code" rows={4} value={step.query} onChange={(e) => patch({ query: e.target.value })} /></label>
                        <p className="muted small">{queryHint(conn?.type)} The first row returned becomes available to later steps.</p>
                        {step.connection && step.query && (
                            <TestQuery connection={step.connection} schema={step.schema} query={step.query}
                                onColumns={(cols) => patch({ columns: cols })} />
                        )}
                    </>
                )}
                {step.type === "End" && (
                    <>
                        <label><span>How does the request end?</span>
                            <select value={step.outcome} onChange={(e) => patch({ outcome: e.target.value })}>
                                <option value="Completed">Completed (finished, nothing more to do)</option>
                                <option value="Rejected">Rejected (not accepted, or not eligible)</option>
                                <option value="Cancelled">Cancelled</option>
                            </select></label>
                        <label><span>Reason shown on the request (optional)</span>
                            <PlaceholderInput value={step.reason} onChange={(v) => patch({ reason: v })} fields={fields}
                                placeholder="Only domestic travel is handled by this process" /></label>
                        <p className="muted small">
                            When the request reaches this step it closes right away, and every step after it is skipped.
                            Put it in an If or Else lane to stop on that path only. To tell someone first, put a Notify step before it.
                        </p>
                    </>
                )}
                {["Form", "Upload", "Approval"].includes(step.type) && <ScheduleEditor step={step} patch={patch} fields={fields} />}
                {(step.type === "Dispatch" || step.type === "Notify") && (
                    <div className="sect">
                        <h5>Look of the email</h5>
                        <label><span>Style</span>
                            <select value={step.emailStyle || ""} onChange={(e) => patch({ emailStyle: e.target.value })}>
                                <option value="">Normal</option>
                                <option value="success">Good news (green)</option>
                                <option value="warning">Please note (amber)</option>
                                <option value="alert">Important (red)</option>
                            </select></label>
                        <label><span>Button that opens the request (empty = no button)</span>
                            <PlaceholderInput value={step.buttonLabel || ""} fields={fields}
                                onChange={(v) => patch({ buttonLabel: v })} placeholder="Open the request" /></label>
                        <p className="muted small">
                            {step.type === "Dispatch"
                                ? "Suppliers outside the company cannot open the application, so keep the button empty for them."
                                : "The message you write above appears inside this design, with line breaks and web addresses kept."}
                        </p>
                    </div>
                )}
                {(step.type === "Dispatch" || step.type === "Notify") &&
                    <AttachEditor step={step} steps={state.steps} index={index} patch={patch} />}
                {step.type === "Parallel" && <LanesEditor step={step} steps={state.steps} patch={patch} change={change} />}
                {step.type === "Decision" && (
                    <ConditionsEditor title="If…" value={step.condition} fields={fields}
                        emptyText="No condition yet."
                        onChange={(condition) => patch({ condition })}
                        help="When this is true, the steps in the “If true” lane run. Otherwise the steps in the “Else” lane run. Either lane can stay empty, and the steps after the block run on both paths." />
                )}

                {step.type !== "Decision" && step.branch && (
                    <div className="hintbar">
                        <Icon name="branch" size={16} />
                        <span>
                            This step is in the <b>{step.branch.path === "else" ? "Else" : "If true"}</b> lane of
                            “{state.steps.find((x) => x.uid === step.branch.of)?.name}”, so it runs only on that path.
                        </span>
                    </div>
                )}

                {step.type !== "Decision" && !step.branch && (
                    <ConditionsEditor title="Run this step only if…" value={step.runIf} fields={fields}
                        steps={state.steps} index={index} allowOpposite
                        onChange={(runIf) => patch({ runIf })}
                        help="If the answer is no, this step is skipped and the request moves on. For a real if / else with several steps, use an If / Else step instead." />
                )}
                {step.type === "Serial" && (
                    <>
                        <div className="dur">
                            <label style={{ flex: 1 }}><span>Prefix (before the number)</span>
                                <input className="mono" value={step.prefix || ""} placeholder="TRV-{yyyy}-" maxLength={40}
                                    onChange={(e) => patch({ prefix: e.target.value })} /></label>
                            <label style={{ flex: 1 }}><span>Suffix (after the number)</span>
                                <input className="mono" value={step.suffix || ""} placeholder="/MEAI" maxLength={40}
                                    onChange={(e) => patch({ suffix: e.target.value })} /></label>
                        </div>
                        <div className="dur">
                            <label style={{ flex: 1 }}><span>Number of digits</span>
                                <select value={step.digits ?? 5} onChange={(e) => patch({ digits: Number(e.target.value) })}>
                                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
                                </select></label>
                            <label style={{ flex: 1 }}><span>First number</span>
                                <input type="number" min={0} value={step.startAt ?? 1} onChange={(e) => patch({ startAt: e.target.value })} /></label>
                            <label><span>Financial year starts in</span>
                                <select value={step.fiscalStart ?? 4} onChange={(e) => patch({ fiscalStart: Number(e.target.value) })}>
                                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                                </select></label>
                        </div>
                        <label><span>Name for the number (used as <code>{`{{${(step.serialField || "serial").trim() || "serial"}}}`}</code>)</span>
                            <input className="mono" value={step.serialField || ""} placeholder="serial"
                                onChange={(e) => patch({ serialField: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} /></label>
                        <label className="inline">
                            <input type="checkbox" checked={!!step.setTitle} onChange={(e) => patch({ setTitle: e.target.checked })} />
                            Use the number as the title of the request
                        </label>

                        <div className="hcard">
                            <b>Preview</b>
                            <div className="hstep"><span className="hnum">1</span><code>{serialExample(step, Number(step.startAt) || 1)}</code></div>
                            <div className="hstep"><span className="hnum">2</span><code>{serialExample(step, (Number(step.startAt) || 1) + 1)}</code></div>
                            <div className="hstep"><span className="hnum">3</span><code>{serialExample(step, (Number(step.startAt) || 1) + 2)}</code></div>
                        </div>
                        <p className="muted small" style={{ margin: 0 }}>
                            {restartsBy(step)
                                ? `The numbering starts again at ${Number(step.startAt) || 1} ${restartsBy(step)}, because the prefix or suffix contains a date.`
                                : "The numbering never restarts (there is no date in the prefix or suffix)."}{" "}
                            Date parts you can use: <code>{"{yyyy}"}</code> (2026), <code>{"{yy}"}</code> (26), <code>{"{MM}"}</code> (10), <code>{"{dd}"}</code> (17),
                            and for the financial year <code>{"{fy}"}</code> ({serialExample({ ...step, prefix: "{fy}", suffix: "", digits: 1 }, 0).slice(0, -1)}) and <code>{"{fy4}"}</code> ({serialExample({ ...step, prefix: "{fy4}", suffix: "", digits: 1 }, 0).slice(0, -1)}).
                            The financial year now runs from {MONTHS[(Number(step.fiscalStart) || 4) - 1]}: today it is {fiscalYear(new Date(), step.fiscalStart).join("-")}.
                            The number is taken when the request reaches this step and never changes after that.
                        </p>
                    </>
                )}
                <details className="sect">
                    <summary>Advanced</summary>
                    <label><span>Step key</span>
                        <input value={step.key} onChange={(e) => patch({ key: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} /></label>
                    <p className="muted small">
                        Used in placeholders such as <code>{`{{${step.key}.fieldname}}`}</code>. If you change it, update any placeholder that uses it.
                    </p>
                </details>
            </div>
        </div>
    );
}