import { useEffect, useState } from "react";
import { api } from "../api";
import { useUser } from "../user";
import { useDialogs } from "../Dialogs";
import UserPicker from "../UserPicker";
import { ErrorBox } from "../ui";

const pad = (n) => String(n).padStart(2, "0");
const toInput = (d) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const asDate = (iso) => new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "Z");

const KINDS = ["Approval", "Form", "Upload"];
const STEP_KIND = { Approval: "approval", Form: "form", Upload: "upload" };

/** Choose the places a rule covers: whole processes, or single steps (levels). */

function Places({ defs, value, onChange, me }) {
    const mine = (s) => {
        const names = [
            ...(s.approvers || []),
            ...(s.assignees || []),
            ...(s.byDepartment || []).flatMap((d) => d.approvers || []),
        ].map((x) => String(x).toLowerCase());
        return !!me && names.includes(me.toLowerCase());
    };
    const [q, setQ] = useState("");
    const same = (x, p, s) => x.process === p && (x.step || null) === (s || null);
    const has = (p, s) => value.some((x) => same(x, p, s));
    const toggleProcess = (p) =>
        onChange(has(p, null)
            ? value.filter((x) => !same(x, p, null))
            : [...value.filter((x) => x.process !== p), { process: p, step: null }]);
    const toggleStep = (p, s) =>
        onChange(has(p, s) ? value.filter((x) => !same(x, p, s)) : [...value, { process: p, step: s }]);

    const ql = q.trim().toLowerCase();
    const shown = defs.filter((d) => !ql || d.name.toLowerCase().includes(ql) || d.key.toLowerCase().includes(ql));

    return (
        <div className="places">
            <input placeholder="Search processes" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="placelist">
                {shown.length === 0 && <p className="muted small" style={{ margin: 6 }}>No processes found.</p>}
                {shown.map((d) => {
                    const whole = has(d.key, null);
                    const steps = (d.definition.steps || []).filter((s) => KINDS.includes(s.type));
                    const picked = value.filter((x) => x.process === d.key).length;
                    return (
                        <details key={d.key} open={picked > 0 || shown.length === 1}>
                            <summary>
                                <label className="inline" onClick={(e) => e.stopPropagation()}>
                                    <input type="checkbox" checked={whole} onChange={() => toggleProcess(d.key)} />
                                    <b>{d.name}</b>
                                </label>
                                {picked > 0 && <small className="muted"> {whole ? "whole process" : `${picked} step${picked === 1 ? "" : "s"}`}</small>}
                            </summary>
                            <div className="placesteps">
                                {whole && <small className="muted">The whole process is covered. The ticks show the steps where your name appears. Untick the process to choose single steps.</small>}
                                {!whole && <small className="muted">Only the steps where your name appears can be chosen.</small>}
                                {steps.length === 0 && <small className="muted">No approval or task steps.</small>}
                                {steps.map((s) => {
                                    const yours = mine(s);
                                    const locked = whole || (!yours && !has(d.key, s.key));
                                    return (
                                        <label key={s.key} className="inline" style={yours ? undefined : { opacity: 0.5 }}>
                                            <input type="checkbox" disabled={locked}
                                                checked={whole ? yours : has(d.key, s.key)}
                                                onChange={() => toggleStep(d.key, s.key)} />
                                            {s.name} <small className="muted">({STEP_KIND[s.type]})</small>
                                            {yours && <small className="badge Completed" style={{ marginLeft: 6 }}>you</small>}
                                        </label>
                                    );
                                })}
                            </div>
                        </details>
                    );
                })}
            </div>
        </div>
    );
}

function Away() {
    const { alert, confirm } = useDialogs();
    const { me } = useUser();
    const [rules, setRules] = useState(null);
    const [defs, setDefs] = useState([]);
    const [form, setForm] = useState(null);           // null = closed, otherwise the rule being added or changed
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    const load = () => api.get("/api/away").then(setRules).catch((e) => { setRules([]); setError(e); });
    useEffect(() => {
        load();
        api.get("/api/definitions").then(setDefs).catch(() => setDefs([]));
    }, []);

    const nameOf = (key) => defs.find((d) => d.key === key)?.name || key;
    const stepName = (pk, sk) => defs.find((d) => d.key === pk)?.definition.steps.find((s) => s.key === sk)?.name || sk;
    const describe = (scopes) =>
        !scopes.length ? "Everything"
            : scopes.map((s) => (s.step ? `${nameOf(s.process)} › ${stepName(s.process, s.step)}` : `${nameOf(s.process)} (whole process)`)).join(", ");

    const blank = () => ({
        id: null, to: [], from: toInput(new Date()), until: toInput(new Date(Date.now() + 7 * 86400000)),
        mode: "all", places: [], handNow: true,
    });
    const edit = (r) => setForm({
        id: r.id, to: [r.delegateTo], from: toInput(asDate(r.fromAt)), until: toInput(asDate(r.toAt)),
        mode: r.scopes.length ? "some" : "all", places: r.scopes, handNow: false,
    });
    const set = (p) => setForm((f) => ({ ...f, ...p }));

    const save = async () => {
        setBusy(true); setError(null);
        try {
            const body = {
                delegateTo: form.to[0], fromAt: new Date(form.from).toISOString(), toAt: new Date(form.until).toISOString(),
                scopes: form.mode === "all" ? [] : form.places, handOverNow: form.handNow,
            };
            const r = form.id ? await api.put(`/api/away/${form.id}`, body) : await api.post("/api/away", body);
            setForm(null);
            await load();
            await alert(r.handedOver ? `Saved. ${r.handedOver} waiting task(s) were handed over.` : "Saved.", { title: "Out of office" });
        } catch (e) { setError(e); } finally { setBusy(false); }
    };

    const remove = async (r) => {
        const ok = await confirm("Remove this rule? New tasks it covered will come to you again.",
            { title: "Out of office", okLabel: "Remove", danger: true });
        if (!ok) return;
        try { await api.del(`/api/away/${r.id}`); await load(); } catch (e) { setError(e); }
    };

    const now = Date.now();
    const state = (r) => {
        const a = asDate(r.fromAt).getTime(), b = asDate(r.toAt).getTime();
        return now < a ? ["Starts later", "Running"] : now > b ? ["Ended", "Cancelled"] : ["Active now", "Completed"];
    };
    const bad = !form || form.to.length === 0 || !form.from || !form.until || (form.mode === "some" && form.places.length === 0);

    return (
        <div className="panel form" style={{ maxWidth: 1000 }}>
            <h3>Out of office</h3>
            <p className="muted small" style={{ margin: 0 }}>
                While you are away, new tasks for you go to a colleague. A rule can cover everything, or only some processes or some steps (levels).
                When several rules fit, the most specific one is used.
            </p>
            <ErrorBox error={error} />

            {rules && rules.length === 0 && !form && <p className="muted">You have no rules.</p>}
            {(rules || []).map((r) => {
                const [label, cls] = state(r);
                return (
                    <div key={r.id} className="hcard">
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <b>To {r.delegateTo}</b><span className={`badge ${cls}`}>{label}</span>
                            <span style={{ flex: 1 }} />
                            <button className="secondary" onClick={() => edit(r)}>Change</button>
                            <button className="secondary" onClick={() => remove(r)}>Remove</button>
                        </div>
                        <div className="muted small">{asDate(r.fromAt).toLocaleString()} to {asDate(r.toAt).toLocaleString()}</div>
                        <div className="small">Applies to: {describe(r.scopes)}</div>
                    </div>
                );
            })}

            {!form && <div className="actions"><button onClick={() => setForm(blank())}>+ Add a rule</button></div>}

            {form && (
                <div className="drow">
                    <b>{form.id ? "Change the rule" : "New rule"}</b>
                    <label><span>Hand tasks to</span>
                        <UserPicker value={form.to} onChange={(v) => set({ to: v.slice(-1) })} placeholder="Search a colleague…" /></label>
                    <div className="twocol">
                        <label><span>From</span><input type="datetime-local" value={form.from} onChange={(e) => set({ from: e.target.value })} /></label>
                        <label><span>Until</span><input type="datetime-local" value={form.until} onChange={(e) => set({ until: e.target.value })} /></label>
                    </div>

                    <div className="small" style={{ fontWeight: 700 }}>Where does this apply?</div>
                    <label className="inline">
                        <input type="radio" checked={form.mode === "all"} onChange={() => set({ mode: "all" })} />
                        Everything (all processes and all steps)
                    </label>
                    <label className="inline">
                        <input type="radio" checked={form.mode === "some"} onChange={() => set({ mode: "some" })} />
                        Only these places
                    </label>
                    {form.mode === "some" && <Places defs={defs} value={form.places} onChange={(places) => set({ places })} me={me?.email} />}

                    <label className="inline">
                        <input type="checkbox" checked={form.handNow} onChange={(e) => set({ handNow: e.target.checked })} />
                        Also hand over the tasks that are waiting for me now (only those this rule covers)
                    </label>
                    <div className="actions">
                        <button disabled={busy || bad} onClick={save}>{busy ? "Saving..." : "Save the rule"}</button>
                        <button className="secondary" onClick={() => { setForm(null); setError(null); }}>Cancel</button>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function Account() {
    const { me } = useUser();
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");
    const [error, setError] = useState(null);
    const [done, setDone] = useState(false);

    const save = async () => {
        setDone(false);
        try {
            await api.post("/api/auth/change-password", { currentPassword: current, newPassword: next });
            setCurrent(""); setNext(""); setError(null); setDone(true);
        } catch (e) { setError(e); }
    };

    return (
        <>
            <div className="page-head"><div><h2>My account</h2><p>{me.name} · {me.email} · {me.role}</p></div></div>
            <Away />
            {me.isLocal !== false && (
                <div className="panel form" style={{ maxWidth: 560 }}>
                    <h3>Change password</h3>
                    <p className="muted small" style={{ margin: 0 }}>This applies to local accounts. A company account keeps its Windows password.</p>
                    <ErrorBox error={error} />
                    <label><span>Current password</span>
                        <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
                    <label><span>New password (min 10 characters)</span>
                        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
                    <button onClick={save}>Change password</button>
                    {done && <span className="ok">Password changed.</span>}
                </div>
            )}
        </>
    );
}