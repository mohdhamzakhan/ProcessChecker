import { useEffect, useId, useMemo, useRef, useState } from "react";
import { evaluate, numberFrom, roundHalfUp } from "./calc";
import { Link } from "react-router-dom";
import { api, downloadFile, uploadDocument } from "./api";
import Icon from "./designer/Icon";
import Viewer from "./Viewer";
import { spanOf } from "./formlayout";
import { computeVisibility } from "./showif";
import { useDialogs } from "./Dialogs.jsx";


// the server sends UTC times without a "Z", so add it before the browser reads them
const toDate = (d) => {
    if (!d) return null;
    const s = String(d);
    return new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z");
};
export const fmt = (d) => (d ? toDate(d).toLocaleString() : "");

export function ago(d) {
    const dt = toDate(d);
    if (!dt) return "";
    const s = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} h ago`;
    const days = Math.floor(h / 24);
    return days === 1 ? "yesterday" : `${days} days ago`;
}

export function Badge({ status }) {
    return <span className={`badge ${status}`}>{status}</span>;
}

export function ErrorBox({ error }) {
    if (!error) return null;
    return (
        <div className="error">
            <b>{error.message}</b>
            {error.errors?.length > 0 && <ul>{error.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
        </div>
    );
}

/** Each step shown as completed / in progress / pending */
export function Stepper({ steps }) {
    const icon = {
        Completed: <Icon name="check" size={16} stroke={3} />,
        Failed: <Icon name="x" size={16} stroke={3} />,
        Rejected: <Icon name="x" size={16} stroke={3} />,
        InProgress: <Icon name="play" size={12} />,
        Pending: null,
        Skipped: "–",
    };
    return (
        <div className="stepper">
            {steps.map((s, i) => (
                <div key={s.id} className={`step ${s.status}`}>
                    <div className="dot">{icon[s.status] ?? i + 1}</div>
                    <div className="step-name">{s.name}</div>
                    <div className="step-type">{s.type}</div>
                    <div className="step-status">{s.status}</div>
                </div>
            ))}
        </div>
    );
}

export function ProgressBar({ done, total }) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return (
        <div className="progress" title={`${done} of ${total} steps`}>
            <div style={{ width: `${pct}%` }} />
        </div>
    );
}

export function InstanceTable({ items }) {
    if (!items?.length)
        return <div className="empty"><b>No requests yet</b>They will appear here as soon as one is started.</div>;

    return (
        <div className="scroll">
            <table>
                <thead>
                    <tr><th>Request</th><th>Process</th><th>Status</th><th>Progress</th><th>Current step</th><th>Started</th></tr>
                </thead>
                <tbody>
                    {items.map((i) => (
                        <tr key={i.id}>
                            <td>
                                <Link to={`/instances/${i.id}`}><b>{i.title}</b></Link>
                                {i.startedBy && <div className="muted small">by {i.startedBy}</div>}
                            </td>
                            <td>{i.processName} <span className="muted small">v{i.processVersion}</span></td>
                            <td><Badge status={i.status} /></td>
                            <td style={{ minWidth: 130 }}>
                                <ProgressBar done={i.completedSteps} total={i.totalSteps} />
                                <small className="muted">{i.completedSteps} of {i.totalSteps} steps</small>
                            </td>
                            <td>{i.currentStep || "–"}</td>
                            <td title={fmt(i.createdAt)}>{ago(i.createdAt)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** Builds a form from the field definitions in the process */

const dayCount = (a, b) =>
    a && b && b >= a ? Math.round((new Date(b) - new Date(a)) / 86400000) + 1 : 0;

const decimalsOf = (f) => {
    const d = f.decimals;
    if (d === undefined || d === null || d === "" || !Number.isFinite(Number(d))) return 2;
    return Math.min(6, Math.max(0, Math.trunc(Number(d))));
};
const fmtNum = (v, dec) => v.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });

const filled = (f, v) => {
    if (f.type === "file") return (v[f.name] || []).length > 0;
    if (f.type === "cascade") { const r = cascadePath(f, v); return r.complete && r.picked.length > 0; }
    if (f.type === "daterange") return !!v[`${f.name}_from`] && !!v[`${f.name}_to`];
    if (f.type === "checkbox") return !!v[f.name];
    if (f.type === "checklist") return (v[f.name] || []).length > 0;
    return String(v[f.name] ?? "").trim() !== "";
};

/** The path chosen in a dependent dropdown group, and whether it reaches the end of its branch. */
function cascadePath(f, v) {
    let nodes = f.tree || [];
    const picked = [];
    for (const lv of f.levels || []) {
        if (!nodes.length) return { picked, complete: true };
        const n = nodes.find((x) => x.name === v[lv.name]);
        if (!n) return { picked, complete: false, next: lv };
        picked.push(n.name);
        nodes = n.children || [];
    }
    return { picked, complete: true };
}
const ALL_TYPES = [".pdf", ".png", ".jpg", ".jpeg", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".txt"];
const typesOf = (f) => {
    const t = (f.accept || "").split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    return t.length ? t : ALL_TYPES;
};
const extOf = (name) => { const i = String(name || "").lastIndexOf("."); return i < 0 ? "" : String(name).slice(i).toLowerCase(); };
const sizeLabel = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function validateForm(fields, v, hidden) {
    const e = {};
    fields.forEach((f) => {
        if (f.type === "heading" || f.type === "calc" || hidden.has(f.name)) return;
        if (f.type === "cascade") {
            if (f.required) {
                const r = cascadePath(f, v);
                if (!r.complete) e[f.name] = `Choose ${r.next.label || r.next.name}.`;
            }
            return;
        }
        if (f.type === "file") {
            if (f.required && !(v[f.name] || []).length) e[f.name] = "Upload a file.";
            return;
        }
        if (f.type === "daterange") {
            const a = v[`${f.name}_from`], b = v[`${f.name}_to`];
            if (!a && !b) { if (f.required) e[f.name] = "Choose the first and the last day."; }
            else if (!a || !b) e[f.name] = "Give both the first and the last day.";
            else if (b < a) e[f.name] = "The last day cannot be before the first day.";
            return;
        }
        if (f.type === "checklist") { if (f.required && !(v[f.name] || []).length) e[f.name] = "Choose at least one."; return; }
        const val = v[f.name];
        if (f.type === "checkbox") { if (f.required && !val) e[f.name] = "This must be ticked."; return; }
        const t = String(val ?? "").trim();
        if (!t) { if (f.required) e[f.name] = "This is required."; return; }
        if (f.type === "number" && !Number.isFinite(Number(t))) e[f.name] = "Enter a number.";
    });
    return e;
}

/** The results of the calculation fields. Hidden fields count as empty (a hidden number counts as 0). */
function calcValues(fields, eff, context, hidden) {
    const num = {};
    Object.entries(context || {}).forEach(([k, v]) => {
        const n = numberFrom(v);
        if (n !== null) num[k.toLowerCase()] = n;
    });
    fields.forEach((f) => {
        if (f.type === "number") num[f.name.toLowerCase()] = numberFrom(eff[f.name]) ?? 0;
        if (f.type === "daterange") {
            const d = dayCount(eff[`${f.name}_from`], eff[`${f.name}_to`]);
            if (d > 0) num[`${f.name}_days`.toLowerCase()] = d;
        }
    });
    const out = {};
    fields.forEach((f) => {
        if (f.type !== "calc") return;
        if (hidden.has(f.name)) { out[f.name] = null; return; }
        const v = evaluate(f.formula || "", (name) => num[name.toLowerCase()] ?? null);
        const r = v === null ? null : roundHalfUp(v, decimalsOf(f));
        out[f.name] = r;
        if (r !== null) num[f.name.toLowerCase()] = r; else delete num[f.name.toLowerCase()];
    });
    return out;
}

const sizeText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const minHalf = (w) => (w === "third" || w === "quarter" ? "half" : w);

const textOf = (v) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : String(v));

/** A dropdown whose choices come from the database. When it depends on other fields, it reloads when they change. */
function LookupSelect({ f, parents, parentLabels, lookupBase, preview, selectProps, onReset }) {
    const deps = f.dependsOn || [];
    const key = parents.join("\u0001");
    const waiting = deps.length > 0 && parents.some((p) => !String(p).trim());
    const [st, setSt] = useState({ loading: false, options: [], error: "", truncated: false });
    const prevKey = useRef(key);
    const reset = useRef(onReset);
    reset.current = onReset;

    useEffect(() => {
        // a new value in a parent field: the old choice no longer fits
        if (prevKey.current !== key) { prevKey.current = key; reset.current(); }

        if (preview || !lookupBase) return undefined;
        if (waiting) { setSt({ loading: false, options: [], error: "", truncated: false }); return undefined; }

        let off = false;
        setSt((s) => ({ ...s, loading: true, error: "" }));
        const qs = deps.map((p, i) => `${encodeURIComponent(p)}=${encodeURIComponent(parents[i])}`).join("&");
        api.get(`${lookupBase}/${encodeURIComponent(f.name)}${qs ? `?${qs}` : ""}`)
            .then((r) => { if (!off) setSt({ loading: false, options: r.options, error: "", truncated: !!r.truncated }); })
            .catch((e) => { if (!off) setSt({ loading: false, options: [], error: e.message, truncated: false }); });
        return () => { off = true; };
    }, [key, lookupBase, preview, f.name]);        // eslint-disable-line react-hooks/exhaustive-deps

    const placeholder = preview
        ? (deps.length ? `Choices depend on ${parentLabels.join(" and ")}` : "Loaded from the database when the form opens")
        : waiting ? `Choose ${parentLabels.join(" and ")} first`
            : st.loading ? "Loading…"
                : st.options.length ? "Select…" : "No choices found";

    return (
        <>
            <select {...selectProps} disabled={preview || waiting || st.loading}>
                <option value="">{placeholder}</option>
                {st.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {st.error && <div className="ff-err">{st.error}</div>}
            {st.truncated && <div className="ff-help">Showing the first 500 choices.</div>}
        </>
    );
}

/** The form people fill in. `preview` = the designer's try-it version (no submit). `context` = values of earlier steps. */
export function DynamicForm({ fields: baseFields, allowUpload, onSubmit, busy, submitLabel = "Submit", preview = false, context, lookupBase, treeBase, instanceId, stepKey }) {
    const uid = useId();
    const formRef = useRef(null);

    const [trees, setTrees] = useState({});
    const remoteNames = useMemo(
        () => baseFields.filter((f) => f.type === "cascade" && f.remoteTree).map((f) => f.name), [baseFields]);
    useEffect(() => {
        if (preview || !treeBase || remoteNames.length === 0) return undefined;
        let off = false;
        remoteNames.forEach((name) => {
            setTrees((s) => ({ ...s, [name]: { loading: true, tree: [], error: "" } }));
            api.get(`${treeBase}/${encodeURIComponent(name)}`)
                .then((r) => { if (!off) setTrees((s) => ({ ...s, [name]: { loading: false, tree: r.tree, error: "", truncated: !!r.truncated } })); })
                .catch((e) => { if (!off) setTrees((s) => ({ ...s, [name]: { loading: false, tree: [], error: e.message } })); });
        });
        return () => { off = true; };
    }, [remoteNames, treeBase, preview]);
    const fields = useMemo(
        () => baseFields.map((f) => (f.remoteTree ? { ...f, tree: trees[f.name]?.tree || [] } : f)), [baseFields, trees]);

    const [values, setValues] = useState(() => {
        const v = {};
        fields.forEach((f) => {
            if (f.type === "heading" || f.type === "calc") return;
            if (f.type === "daterange") { v[`${f.name}_from`] = ""; v[`${f.name}_to`] = ""; }
            else if (f.type === "checklist") v[f.name] = [];
            else if (f.type === "cascade") (f.levels || []).forEach((l) => { v[l.name] = ""; });
            else if (f.type === "file") v[f.name] = [];
            else v[f.name] = f.type === "checkbox" ? false : "";
        });
        return v;
    });
    const [errors, setErrors] = useState({});
    const [file, setFile] = useState(null);
    const [drag, setDrag] = useState(false);

    // lists from a data source are loaded from the server when the form opens
    //const lookupNames = useMemo(() => fields.filter((f) => f.type === "lookup").map((f) => f.name), [fields]);
    //const [lists, setLists] = useState({});
    //useEffect(() => {
    //    if (preview || !lookupBase || lookupNames.length === 0) return undefined;
    //    let off = false;
    //    lookupNames.forEach((name) => {
    //        setLists((s) => ({ ...s, [name]: { loading: true, options: [] } }));
    //        api.get(`${lookupBase}/${encodeURIComponent(name)}`)
    //            .then((r) => { if (!off) setLists((s) => ({ ...s, [name]: { loading: false, options: r.options, truncated: r.truncated } })); })
    //            .catch((e) => { if (!off) setLists((s) => ({ ...s, [name]: { loading: false, options: [], error: e.message } })); });
    //    });
    //    return () => { off = true; };
    //}, [lookupNames, lookupBase, preview]);

    const { hidden, eff } = useMemo(() => computeVisibility(fields, values, context), [fields, values, context]);
    const calcs = useMemo(() => calcValues(fields, eff, context, hidden), [fields, eff, context, hidden]);

    // a section title starts a new card; hidden fields are left out
    const sections = useMemo(() => {
        const list = [{ title: "", help: "", items: [] }];
        fields.forEach((f) => {
            if (f.type === "heading") list.push({ title: f.label, help: f.help, items: [] });
            else if (!hidden.has(f.name)) list[list.length - 1].items.push(f);
        });
        return list.filter((s) => s.items.length > 0);
    }, [fields, hidden]);

    const needed = fields.filter((f) => f.required && f.type !== "heading" && f.type !== "calc" && !hidden.has(f.name));
    const left = needed.filter((f) => !filled(f, eff)).length;
    const pct = needed.length ? Math.round(((needed.length - left) / needed.length) * 100) : 100;

    const fid = (n) => `${uid}-${n}`;
    const clearError = (name) => setErrors((e) => (e[name] ? { ...e, [name]: undefined } : e));
    const set = (name, val) => { setValues((s) => ({ ...s, [name]: val })); clearError(name); };
    const [uploading, setUploading] = useState({});              // per field: true while a file is being sent
    const [fileDrag, setFileDrag] = useState("");

    const addFiles = async (f, list) => {
        const limit = Math.max(1, Math.min(10, f.maxFiles || 1));
        const sizeLimit = (f.maxSizeMb || 20) * 1048576;
        const have = values[f.name] || [];
        const incoming = Array.from(list || []);
        if (!incoming.length) return;

        const problems = [];
        const ok = [];
        for (const file of incoming) {
            if (!typesOf(f).includes(extOf(file.name))) problems.push(`${file.name}: this type is not allowed (${typesOf(f).join(", ")}).`);
            else if (file.size > sizeLimit) problems.push(`${file.name}: larger than ${f.maxSizeMb || 20} MB.`);
            else if (have.length + ok.length >= limit) problems.push(`${file.name}: at most ${limit} file${limit === 1 ? "" : "s"} can be added.`);
            else ok.push(file);
        }
        if (problems.length) setErrors((e) => ({ ...e, [f.name]: problems[0] })); else clearError(f.name);
        if (!ok.length) return;

        setUploading((u) => ({ ...u, [f.name]: true }));
        try {
            const done = [];
            for (const file of ok) {
                const r = await uploadDocument(file, instanceId ? { instanceId, stepKey } : {});
                done.push({ fileId: r.fileId, fileName: r.fileName, size: file.size });
            }
            setValues((s) => ({ ...s, [f.name]: [...(s[f.name] || []), ...done] }));
        } catch (e) {
            setErrors((x) => ({ ...x, [f.name]: e.message || "The upload failed. Try again." }));
        } finally {
            setUploading((u) => ({ ...u, [f.name]: false }));
        }
    };
    const removeFile = (f, id) => setValues((s) => ({ ...s, [f.name]: (s[f.name] || []).filter((x) => x.fileId !== id) }));
    const setLevel = (f, i, val) => {
        setValues((s) => {
            const next = { ...s, [f.levels[i].name]: val };
            f.levels.slice(i + 1).forEach((l) => { next[l.name] = ""; });     // a new choice above clears the ones below
            return next;
        });
        clearError(f.name);
    };
    const setRange = (name, part, val) => {
        setValues((s) => {
            const next = { ...s, [`${name}_${part}`]: val };
            if (part === "from" && (!s[`${name}_to`] || s[`${name}_to`] < val)) next[`${name}_to`] = val;
            return next;
        });
        clearError(name);
    };

    const submit = (e) => {
        e.preventDefault();
        if (preview) return;
        const errs = validateForm(fields, eff, hidden);
        setErrors(errs);
        const first = fields.find((f) => errs[f.name]);
        if (first) {
            const cell = formRef.current?.querySelector(`[data-field="${CSS.escape(first.name)}"]`);
            cell?.scrollIntoView({ behavior: "smooth", block: "center" });
            cell?.querySelector("input,select,textarea")?.focus({ preventScroll: true });
            return;
        }
        onSubmit(eff, file);        // hidden fields are blank; calculations are worked out again by the server
    };

    const wrap = (f, body) => (
        <div key={f.name} data-field={f.name} className={`ff-cell s${spanOf(f.width)}${errors[f.name] ? " bad" : ""}`}>{body}</div>
    );
    const head = (f) => (
        <label className="ff-label" htmlFor={fid(f.name)}>
            {f.label || f.name}{f.required && <b className="ff-req">*</b>}
        </label>
    );
    const plainHead = (f) => (
        <div className="ff-label">{f.label || f.name}{f.required && <b className="ff-req">*</b>}</div>
    );
    const foot = (f) => (
        <>
            {f.help && <div className="ff-help">{f.help}</div>}
            {errors[f.name] && <div className="ff-err">{errors[f.name]}</div>}
        </>
    );

    const renderField = (f) => {
        if (f.type === "calc") {
            const v = calcs[f.name];
            return wrap(f, (
                <div className="ff-calc">
                    <div className="ff-label">{f.label || f.name}</div>
                    <div className={`ff-calcval${v === null || v === undefined ? " empty" : ""}`}>
                        {v === null || v === undefined
                            ? "–"
                            : <>{f.prefix && <small>{f.prefix}</small>}{fmtNum(v, decimalsOf(f))}{f.suffix && <small>{f.suffix}</small>}</>}
                    </div>
                    <div className="ff-help">{f.help || "Calculated automatically"}</div>
                </div>
            ));
        }

        if (f.type === "checkbox")
            return wrap(f, (
                <>
                    <label className="ff-check">
                        <input type="checkbox" id={fid(f.name)} checked={!!values[f.name]}
                            onChange={(e) => set(f.name, e.target.checked)} />
                        <span>{f.label || f.name}{f.required && <b className="ff-req">*</b>}{f.help && <small>{f.help}</small>}</span>
                    </label>
                    {errors[f.name] && <div className="ff-err">{errors[f.name]}</div>}
                </>
            ));
        if (f.type === "cascade") {
            const levels = f.levels || [];
            const demo = !!f.remoteTree && preview;                                    // the designer's preview cannot load the real list
            const T = f.remoteTree && !preview ? (trees[f.name] || { loading: true, tree: [], error: "" }) : null;
            let nodes = f.tree || [];
            let open = true;
            const chain = levels.map((lv, i) => {
                const val = values[lv.name] ?? "";
                const loading = i === 0 && !!T?.loading;
                const row = {
                    lv, nodes: open ? nodes : [], val, demo, loading, wait: !open && !demo,
                    none: open && !demo && !loading && nodes.length === 0,
                };
                const picked = open ? nodes.find((x) => x.name === val) : null;
                nodes = picked ? picked.children || [] : [];
                open = !!picked;
                return row;
            });
            const cols = ["half", "third", "quarter"].includes(f.width) ? 1 : Math.min(levels.length, 3);
            return wrap(f, (
                <>
                    {plainHead(f)}
                    <div className="ff-levels" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
                        {chain.map((c, i) => (
                            <div key={c.lv.name} className="ff-lvl">
                                <small>{c.lv.label || c.lv.name}</small>
                                <select id={i === 0 ? fid(f.name) : undefined} value={c.val}
                                    disabled={c.demo || c.loading || c.wait || c.none}
                                    aria-invalid={!!errors[f.name]} onChange={(e) => setLevel(f, i, e.target.value)}>
                                    <option value="">
                                        {c.demo ? "Loaded from the database when the form opens"
                                            : c.loading ? "Loading…"
                                                : c.wait ? `Choose ${levels[i - 1].label || levels[i - 1].name} first`
                                                    : c.none ? "Not needed" : `Select ${c.lv.label || c.lv.name}…`}
                                    </option>
                                    {c.nodes.map((n) => <option key={n.name} value={n.name}>{n.name}</option>)}
                                </select>
                            </div>
                        ))}
                    </div>
                    {T?.error && <div className="ff-err">{T.error}</div>}
                    {T?.truncated && <div className="ff-help">Only the first 5000 rows of the list are used.</div>}
                    {foot(f)}
                </>
            ));
        }
        if (f.type === "file") {
            const list = values[f.name] || [];
            const limit = Math.max(1, Math.min(10, f.maxFiles || 1));
            const busyUp = !!uploading[f.name];
            const full = list.length >= limit;
            return wrap(f, (
                <>
                    {plainHead(f)}
                    {list.length > 0 && (
                        <div className="ff-files">
                            {list.map((x) => (
                                <div key={x.fileId} className="ff-file">
                                    <Icon name="form" size={16} />
                                    <span className="fname" title={x.fileName}>{x.fileName}</span>
                                    {x.size ? <small className="muted">{sizeLabel(x.size)}</small> : null}
                                    {!preview && <button type="button" className="link" onClick={() => removeFile(f, x.fileId)}>Remove</button>}
                                </div>
                            ))}
                        </div>
                    )}
                    {!full && (
                        <label className={`ff-drop${fileDrag === f.name ? " over" : ""}`}
                            onDragOver={(e) => { e.preventDefault(); setFileDrag(f.name); }}
                            onDragLeave={() => setFileDrag("")}
                            onDrop={(e) => { e.preventDefault(); setFileDrag(""); if (!preview && !busyUp) addFiles(f, e.dataTransfer.files); }}>
                            <input type="file" hidden multiple={limit > 1} disabled={preview || busyUp}
                                accept={typesOf(f).join(",")}
                                onChange={(e) => { const fl = e.target.files; e.target.value = ""; addFiles(f, fl); }} />
                            {busyUp
                                ? <span>Uploading…</span>
                                : (
                                    <>
                                        <Icon name="upload" size={20} />
                                        <span>{preview ? "People upload their file here" : <>Drag a file here, or <u>choose {limit > 1 ? "files" : "one"}</u></>}</span>
                                        <small>{typesOf(f).join(" ")} · up to {f.maxSizeMb || 20} MB{limit > 1 ? ` · up to ${limit} files` : ""}</small>
                                    </>
                                )}
                        </label>
                    )}
                    {foot(f)}
                </>
            ));
        }
        if (f.type === "radio") {
            const cur = values[f.name] ?? "";
            return wrap(f, (
                <>
                    {plainHead(f)}
                    <div className="ff-opts" role="radiogroup">
                        {(f.options || []).map((o) => (
                            <label key={o} className={`ff-optitem${cur === o ? " on" : ""}`}>
                                <input type="radio" name={fid(f.name)} checked={cur === o} onChange={() => set(f.name, o)} />
                                <span>{o}</span>
                            </label>
                        ))}
                    </div>
                    {foot(f)}
                </>
            ));
        }

        if (f.type === "checklist") {
            const picked = values[f.name] || [];
            const toggle = (o) => set(f.name, picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]);
            return wrap(f, (
                <>
                    {plainHead(f)}
                    <div className="ff-opts">
                        {(f.options || []).map((o) => (
                            <label key={o} className={`ff-optitem${picked.includes(o) ? " on" : ""}`}>
                                <input type="checkbox" checked={picked.includes(o)} onChange={() => toggle(o)} />
                                <span>{o}</span>
                            </label>
                        ))}
                    </div>
                    {foot(f)}
                </>
            ));
        }

        if (f.type === "daterange") {
            const from = values[`${f.name}_from`] ?? "";
            const to = values[`${f.name}_to`] ?? "";
            const days = dayCount(from, to);
            return wrap({ ...f, width: minHalf(f.width) }, (
                <>
                    {plainHead(f)}
                    <div className="ff-range">
                        <div><small>From</small>
                            <input type="date" id={fid(f.name)} value={from}
                                onChange={(e) => setRange(f.name, "from", e.target.value)} /></div>
                        <span className="ff-arrow">→</span>
                        <div><small>To</small>
                            <input type="date" value={to} min={from || undefined}
                                onChange={(e) => setRange(f.name, "to", e.target.value)} /></div>
                    </div>
                    {days > 0 && <div className="ff-days">{days} day{days === 1 ? "" : "s"}</div>}
                    {foot(f)}
                </>
            ));
        }

        const common = {
            id: fid(f.name), value: values[f.name] ?? "", "aria-invalid": !!errors[f.name],
            onChange: (e) => set(f.name, e.target.value),
        };
        let control;
        if (f.type === "lookup") {
            const deps = f.dependsOn || [];
            control = (
                <LookupSelect f={f} lookupBase={lookupBase} preview={preview} selectProps={common}
                    parents={deps.map((p) => textOf(eff[p]))}
                    parentLabels={deps.map((p) => fields.find((x) => x.name.toLowerCase() === p.toLowerCase())?.label || p)}
                    onReset={() => set(f.name, "")} />
            );
        }
        else if (f.type === "textarea") control = <textarea rows={3} placeholder={f.placeholder || undefined} {...common} />;
        else if (f.type === "select")
            control = (
                <select {...common}>
                    <option value="">Select…</option>
                    {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
            );
        else if (f.type === "number") control = <input type="number" step="any" inputMode="decimal" placeholder={f.placeholder || undefined} {...common} />;
        else if (f.type === "date") control = <input type="date" {...common} />;
        else if (f.type === "time") control = <input type="time" {...common} />;
        else control = <input type="text" placeholder={f.placeholder || undefined} {...common} />;
        return wrap(f, <>{head(f)}{control}{foot(f)}</>);
    };

    return (
        <form ref={formRef} onSubmit={submit} className="ff" noValidate>
            {Object.values(errors).some(Boolean) && <div className="error">Please check the highlighted fields.</div>}

            {sections.map((sec, i) => (
                <section key={i} className="ff-sec">
                    {sec.title && (
                        <header className="ff-sechead">
                            <h4>{sec.title}</h4>
                            {sec.help && <p>{sec.help}</p>}
                        </header>
                    )}
                    <div className="ff-grid">{sec.items.map(renderField)}</div>
                </section>
            ))}

            {allowUpload && !preview && (
                <section className="ff-sec">
                    <div className="ff-label">Attachment <span className="ff-opt">optional</span></div>
                    <label className={`ff-drop${drag ? " over" : ""}${file ? " has" : ""}`}
                        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                        onDragLeave={() => setDrag(false)}
                        onDrop={(e) => {
                            e.preventDefault(); setDrag(false);
                            const dropped = e.dataTransfer.files?.[0];
                            if (dropped) setFile(dropped);
                        }}>
                        <input type="file" hidden onChange={(e) => setFile(e.target.files[0] || null)} />
                        {file ? (
                            <>
                                <span><b>{file.name}</b> <small>{sizeText(file.size)}</small></span>
                                <button type="button" className="link" onClick={(e) => { e.preventDefault(); setFile(null); }}>Remove</button>
                            </>
                        ) : (
                            <>
                                <Icon name="upload" size={20} />
                                <span>Drag a file here, or <u>choose one</u></span>
                                <small>PDF, images, Word or Excel, up to 20 MB</small>
                            </>
                        )}
                    </label>
                </section>
            )}

            {!preview && (
                <div className="ff-bar">
                    <div className="ff-prog">
                        {needed.length > 0 && (
                            <>
                                <div className="ff-progbar"><i style={{ width: `${pct}%` }} /></div>
                                <small>{left === 0 ? "All required fields are filled in" : `${left} required field${left === 1 ? "" : "s"} left`}</small>
                            </>
                        )}
                    </div>
                    <button disabled={busy}>{busy ? "Saving..." : submitLabel}</button>
                </div>
            )}
        </form>
    );
}



const fmtDay = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
    if (!m) return s || "–";
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
};
const fmtClock = (s) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ""));
    if (!m) return s || "–";
    const h = +m[1];
    return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
};

function answerText(f, v) {
    switch (f.type) {
        case "daterange": {
            const a = v[`${f.name}_from`], b = v[`${f.name}_to`], d = v[`${f.name}_days`];
            if (!a && !b) return "–";
            return `${fmtDay(a)} → ${fmtDay(b)}${d ? ` · ${d} day${Number(d) === 1 ? "" : "s"}` : ""}`;
        }
        case "calc": {
            const x = v[f.name];
            if (x === undefined || x === null || x === "") return "–";
            const n = Number(x);
            return Number.isFinite(n)
                ? `${f.prefix ? f.prefix + " " : ""}${fmtNum(n, decimalsOf(f))}${f.suffix ? " " + f.suffix : ""}`
                : String(x);
        }
        case "date": return fmtDay(v[f.name]);
        case "time": return fmtClock(v[f.name]);
        case "checkbox": return v[f.name] ? "Yes" : "No";
        case "cascade": {
            const parts = (f.levels || []).map((l) => v[l.name]).filter(Boolean);
            return parts.length ? parts.join(" › ") : "–";
        }
        case "file": {
            const x = v[f.name];
            return x === undefined || x === null || x === "" ? "–" : String(x);
        }
        default: {
            const x = v[f.name];
            return x === undefined || x === null || x === "" ? "–" : String(x);
        }
    }
}

function answerFields(fields, hidden) {
    const out = [];
    (fields || []).forEach((f) => {
        if (f.type === "heading") out.push(f);
        else if (!hidden.has(String(f.name).toLowerCase())) out.push(f);
    });
    // drop a section title that has no visible answer after it
    return out.filter((f, i) => f.type !== "heading" || (out[i + 1] && out[i + 1].type !== "heading"));
}

export function Answers({ steps }) {
    const done = steps.filter((s) => s.type === "Form" && s.status === "Completed" && s.output?.values);
    if (done.length === 0) return null;
    return (
        <div className="panel">
            <h3>Submitted details</h3>
            {done.map((s) => {
                const hidden = new Set((s.output.hidden || []).map((n) => String(n).toLowerCase()));
                return (
                    <div key={s.id} className="ans">
                        <div className="anshead">
                            <b>{s.name}</b>
                            <small className="muted">{s.actionBy ? `by ${s.actionBy}` : ""}{s.completedAt ? ` · ${fmt(s.completedAt)}` : ""}</small>
                        </div>
                        <dl className="ansgrid">
                            {answerFields(s.fields, hidden).map((f) =>
                                f.type === "heading" ? (
                                    <div key={f.name} className="a12 sec"><dt>{f.label}</dt></div>
                                ) : (
                                    <div key={f.name} className={`a${spanOf(f.type === "textarea" ? "full" : f.width)}`}>
                                        <dt>{f.label || f.name}</dt>
                                            <dd>
                                                {f.type === "file"
                                                    ? (s.output.files || []).filter((x) => String(s.output.values[f.name] || "").split(", ").includes(x.fileName)).length
                                                        ? <FileLinks files={(s.output.files || []).filter((x) => String(s.output.values[f.name] || "").split(", ").includes(x.fileName))} />
                                                        : "–"
                                                    : answerText(f, s.output.values)}
                                            </dd>
                                    </div>
                                ))}
                        </dl>
                    </div>
                );
            })}
        </div>
    );
}

/** Uploaded files, each with View and Download */
export function FileLinks({ files }) {

    const [view, setView] = useState(null);
    const { alert } = useDialogs();
    if (!files?.length) return null;
    return (
        <>
            {files.map((f) => (
                <div key={f.fileId} className="filerow">
                    <Icon name="form" size={16} />
                    <span className="fname" title={f.fileName}>{f.fileName || f.fileId}</span>
                    {f.step && <small className="muted">{f.step}</small>}
                    <button className="link" type="button"
                        onClick={() => setView({ kind: "file", id: f.fileId, name: f.fileName })}>View</button>
                    <button className="link" type="button"
                        onClick={() => downloadFile(f.fileId, f.fileName).catch((e) => useDialogs(e.message))}>Download</button>
                </div>
            ))}
            {view && <Viewer source={view} onClose={() => setView(null)} />}
        </>
    );
}

/** A link to a document on another server, with an in-page viewer */
export function SafeLink({ url, label, instanceId, index }) {
    const [view, setView] = useState(false);
    const ok = /^https?:\/\//i.test(url || "");
    const canView = ok && instanceId && Number.isInteger(index);
    return (
        <div className="linkrow">
            <Icon name="link" size={16} />
            {ok
                ? <a href={url} target="_blank" rel="noopener noreferrer" title={url}>{label || url}</a>
                : <span>{label || url}</span>}
            {canView && <button className="secondary" type="button" onClick={() => setView(true)}>View</button>}
            <button className="secondary" type="button" onClick={() => navigator.clipboard?.writeText(url)}>Copy</button>
            {view && <Viewer source={{ kind: "link", instanceId, index, url, label }} onClose={() => setView(false)} />}
        </div>
    );
}
export const isOverdue = (d) => !!d && toDate(d).getTime() < Date.now();

export function DueTag({ dueAt }) {
    if (!dueAt) return null;
    const ms = toDate(dueAt).getTime() - Date.now();
    const h = Math.round(Math.abs(ms) / 3600000);
    const text = h < 1 ? "less than an hour" : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
    const cls = ms < 0 ? "due over" : ms < 86400000 ? "due soon" : "due";
    return <span className={cls} title={fmt(dueAt)}>{ms < 0 ? `Overdue by ${text}` : `Due in ${text}`}</span>;
}