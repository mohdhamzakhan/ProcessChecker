import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import Icon from "./designer/Icon";

const EMAIL = /^[^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+$/;
const PLACE = /^\{\{\s*[\w.\-]+\s*\}\}$/;
const GROUP = /^group:[A-Za-z0-9_.\- $]{1,64}(![^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+){0,200}$/;
const initials = (n) => (n || "?").split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const valid = (t) => EMAIL.test(t) || PLACE.test(t) || GROUP.test(t);
const isGroupEntry = (a) => a.startsWith("group:");
const groupName = (a) => a.split("!")[0].slice(6);
const removedOf = (a) => a.split("!").slice(1);
const makeEntry = (name, removed) => `group:${name}${removed.map((r) => `!${r}`).join("")}`;

export default function UserPicker({ value, onChange, fields = [], placeholder = "Search people or groups…" }) {
    const [q, setQ] = useState("");
    const [hits, setHits] = useState([]);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [warn, setWarn] = useState("");
    const [err, setErr] = useState("");
    const [expanded, setExpanded] = useState(null);                  // the group entry whose members are shown
    const [members, setMembers] = useState({ loading: false, list: [], warning: "" });
    const names = useRef({});
    const box = useRef(null);

    useEffect(() => {
        const term = q.trim();
        if (term.length < 2) { setHits([]); setWarn(""); setBusy(false); return undefined; }
        let off = false;
        setBusy(true);
        const t = setTimeout(() => {
            api.get(`/api/auth/directory?q=${encodeURIComponent(term)}`)
                .then((r) => {
                    if (off) return;
                    r.items.forEach((i) => { names.current[i.email] = i.name; });
                    setHits(r.items); setWarn(r.warning || ""); setOpen(true);
                })
                .catch((e) => { if (!off) { setHits([]); setWarn(e.message); } })
                .finally(() => { if (!off) setBusy(false); });
        }, 300);
        return () => { off = true; clearTimeout(t); };
    }, [q]);

    useEffect(() => {
        const h = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
        document.addEventListener("mousedown", h);
        return () => document.removeEventListener("mousedown", h);
    }, []);

    // the members of the group that is open
    useEffect(() => {
        if (!expanded) return undefined;
        let off = false;
        setMembers({ loading: true, list: [], warning: "" });
        api.get(`/api/auth/directory/group?name=${encodeURIComponent(groupName(expanded))}`)
            .then((r) => {
                if (off) return;
                r.members.forEach((m) => { names.current[m.email] = m.name; });
                setMembers({ loading: false, list: r.members, warning: r.warning || "" });
            })
            .catch((e) => { if (!off) setMembers({ loading: false, list: [], warning: e.message }); });
        return () => { off = true; };
    }, [expanded && groupName(expanded)]);        // eslint-disable-line react-hooks/exhaustive-deps

    const add = (raw, name) => {
        const items = raw.split(/[;,\n]+/).map((x) => x.trim()).filter(Boolean);
        if (!items.length) return;
        const bad = items.filter((x) => !valid(x));
        if (bad.length) { setErr(`Not an email, group or {{field}}: ${bad.join(", ")}`); return; }
        setErr("");
        const clean = items.map((x) => (PLACE.test(x) ? x : x.toLowerCase()));
        if (name && clean.length === 1) names.current[clean[0]] = name;
        const have = new Set(value.map((x) => x.toLowerCase()));
        onChange([...value, ...clean.filter((x) => !have.has(x.toLowerCase()))]);
        setQ(""); setHits([]); setOpen(false);
    };

    const setEntry = (oldEntry, newEntry) => {
        onChange(value.map((x) => (x === oldEntry ? newEntry : x)));
        setExpanded(newEntry);
    };
    const toggleMember = (entry, email) => {
        const removed = removedOf(entry);
        const next = removed.includes(email) ? removed.filter((r) => r !== email) : [...removed, email];
        setEntry(entry, makeEntry(groupName(entry), next));
    };
    const replaceByPeople = (entry) => {
        const removed = new Set(removedOf(entry));
        const people = members.list.map((m) => m.email).filter((e) => !removed.has(e));
        const have = new Set(value.map((x) => x.toLowerCase()));
        onChange([...value.filter((x) => x !== entry), ...people.filter((e) => !have.has(e))]);
        setExpanded(null);
    };

    const label = (a) => {
        if (!isGroupEntry(a)) return names.current[a] || a;
        const n = removedOf(a).length;
        return `${names.current[`group:${groupName(a)}`] || groupName(a)} (group${n ? `, ${n} removed` : ""})`;
    };

    return (
        <div className="upicker" ref={box}>
            <div className="chips-edit">
                {value.map((a, i) => (
                    <span key={a} className={`chip${a.startsWith("{{") ? " chip-field" : ""}${isGroupEntry(a) ? " chip-group" : ""}`} title={a}>
                        {label(a)}
                        {isGroupEntry(a) && (
                            <button type="button" className="x" title="Show the members" onClick={() => setExpanded(expanded === a ? null : a)}>
                                <Icon name="users" size={12} />
                            </button>
                        )}
                        <button type="button" className="x" onClick={() => { onChange(value.filter((_, j) => j !== i)); if (expanded === a) setExpanded(null); }}>×</button>
                    </span>
                ))}
                <input
                    value={q}
                    placeholder={value.length ? "" : placeholder}
                    onChange={(e) => { setQ(e.target.value); setErr(""); setOpen(true); }}
                    onFocus={() => hits.length && setOpen(true)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ";") {
                            e.preventDefault();
                            const t = q.trim();
                            if (valid(t)) add(t);
                            else if (hits[0]) add(hits[0].email, hits[0].name);
                        } else if (e.key === "Backspace" && !q && value.length) onChange(value.slice(0, -1));
                    }}
                />
            </div>

            {expanded && value.includes(expanded) && (
                <div className="gmembers">
                    <div className="ghead">
                        <b>{groupName(expanded)}</b>
                        <small className="muted">
                            {members.loading ? "Loading…" : `${members.list.length - removedOf(expanded).filter((r) => members.list.some((m) => m.email === r)).length} of ${members.list.length} people`}
                        </small>
                        <button type="button" className="icon" onClick={() => setExpanded(null)}><Icon name="x" size={14} /></button>
                    </div>
                    {members.warning && <div className="uhint warn">{members.warning}</div>}
                    {!members.loading && members.list.length === 0 && !members.warning && <div className="uhint">No members with an email address were found.</div>}
                    {members.list.length > 0 && (
                        <>
                            <div className="glist">
                                {members.list.map((m) => {
                                    const out = removedOf(expanded).includes(m.email);
                                    return (
                                        <label key={m.email} className={`gperson${out ? " out" : ""}`}>
                                            <input type="checkbox" checked={!out} onChange={() => toggleMember(expanded, m.email)} />
                                            <span className="uav">{initials(m.name)}</span>
                                            <span className="utext"><b>{m.name}</b><small>{m.email}</small></span>
                                        </label>
                                    );
                                })}
                            </div>
                            <div className="actions" style={{ marginTop: 8 }}>
                                <button type="button" className="secondary" onClick={() => replaceByPeople(expanded)}>
                                    Replace the group with its people
                                </button>
                            </div>
                            <p className="muted small" style={{ margin: "6px 0 0" }}>
                                Untick a person to leave them out. New members added to the group in the company directory are still included.
                                “Replace the group with its people” turns it into a fixed list of names instead.
                            </p>
                        </>
                    )}
                </div>
            )}

            {open && q.trim().length >= 2 && (
                <div className="uresults">
                    {busy && <div className="uhint">Searching…</div>}
                    {!busy && hits.length === 0 && <div className="uhint">No matches. You can type a full email address and press Enter.</div>}
                    {hits.map((h) => (
                        <button key={h.email} type="button" className="uhit" onClick={() => add(h.email, h.name)}>
                            <span className={`uav${h.kind === "group" ? " grp" : ""}`}>
                                {h.kind === "group" ? <Icon name="users" size={15} /> : initials(h.name)}
                            </span>
                            <span className="utext"><b>{h.name}</b><small>{h.kind === "group" ? `Group ${h.username}` : h.email}</small></span>
                            <span className="usrc">{h.source}</span>
                        </button>
                    ))}
                    {warn && <div className="uhint warn">{warn}</div>}
                </div>
            )}
            {err && <div className="field-err">{err}</div>}

            {fields.length > 0 && (
                <select value="" style={{ marginTop: 6 }} onChange={(e) => e.target.value && add(`{{${e.target.value}}}`)}>
                    <option value="">Take the person from a collected value (e.g. manager email)…</option>
                    {fields.map((f) => <option key={f.name} value={f.name}>{f.label} ({f.source})</option>)}
                </select>
            )}
        </div>
    );
}