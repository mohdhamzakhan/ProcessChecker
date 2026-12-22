import { useEffect, useState } from "react";
import { api } from "../api";
import Icon from "../designer/Icon";
import { ErrorBox, fmt } from "../ui";

const BADGE = { Success: "Completed", Denied: "Cancelled", Failed: "Failed" };
const RESULTS = {
    Success: "Signed in", BadPassword: "Wrong password", UnknownUser: "Unknown user", Disabled: "Account disabled",
    DirectoryUnavailable: "Directory unavailable", RateLimited: "Too many attempts", Error: "Error",
};

function csv(rows, cols) {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    return [cols.map((c) => esc(c[0])).join(","), ...rows.map((r) => cols.map((c) => esc(c[1](r))).join(","))].join("\r\n");
}
function save(name, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
}

export default function AuditLog() {
    const [tab, setTab] = useState("activity");
    const [f, setF] = useState({ user: "", action: "", outcome: "", result: "", from: "", to: "", q: "" });
    const [page, setPage] = useState(1);
    const [data, setData] = useState(null);
    const [sum, setSum] = useState(null);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    const params = (extra = {}) => {
        const p = new URLSearchParams();
        Object.entries({ ...f, ...extra }).forEach(([k, v]) => { if (v !== "" && v != null) p.set(k, v); });
        if (tab === "activity") { p.delete("result"); } else { p.delete("action"); p.delete("outcome"); p.delete("q"); }
        return p;
    };
    const url = (extra) => (tab === "activity" ? "/api/audit?" : "/api/audit/logins?") + params(extra);

    useEffect(() => { api.get("/api/audit/summary").then(setSum).catch(() => setSum(null)); }, []);
    useEffect(() => { setPage(1); setData(null); }, [tab]);
    useEffect(() => {
        const t = setTimeout(() => api.get(url({ page })).then((d) => { setData(d); setError(null); }).catch(setError), 250);
        return () => clearTimeout(t);
    }, [tab, f, page]);                           // eslint-disable-line

    const set = (k, v) => { setF((s) => ({ ...s, [k]: v })); setPage(1); };

    const exportCsv = async () => {
        setBusy(true);
        try {
            const all = await api.get(url({ page: 1, pageSize: 2000 }));
            const text = tab === "activity"
                ? csv(all.items, [["Time (UTC)", (r) => r.at], ["User", (r) => r.userEmail || r.userName], ["Action", (r) => r.action], ["Result", (r) => r.outcome],
                ["Target", (r) => r.target], ["IP", (r) => r.ip], ["Method", (r) => r.method], ["Path", (r) => r.path], ["Detail", (r) => r.detail]])
                : csv(all.items, [["Time (UTC)", (r) => r.at], ["Name typed", (r) => r.username], ["Account", (r) => r.email], ["Result", (r) => r.result],
                ["Method", (r) => r.method], ["IP", (r) => r.ip], ["Browser", (r) => r.userAgent]]);
            save(`${tab === "activity" ? "activity" : "sign-ins"}-${new Date().toISOString().slice(0, 10)}.csv`, text);
            if (all.total > all.items.length) setError(new Error(`Only the newest ${all.items.length} of ${all.total} rows were exported. Narrow the dates and export again.`));
        } catch (e) { setError(e); } finally { setBusy(false); }
    };

    const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
    const logins = tab === "logins";

    return (
        <>
            <div className="page-head">
                <div><h2>Audit log</h2><p>Who signed in, and who did what. Times are shown in your time zone.</p></div>
                <button className="secondary" disabled={busy || !data?.total} onClick={exportCsv}>{busy ? "Exporting…" : "Export to Excel (CSV)"}</button>
            </div>
            <ErrorBox error={error} />

            {sum && (
                <div className="kpis">
                    <div className="kpi" style={{ "--c": "#16a34a" }}><span className="ki"><Icon name="check" size={22} /></span>
                        <div><b>{sum.loginsOk}</b><small>Sign-ins, last 24 h</small></div></div>
                    <div className="kpi" style={{ "--c": "#dc2626" }}><span className="ki"><Icon name="alert" size={22} /></span>
                        <div><b>{sum.loginsFailed}</b><small>Failed sign-ins, last 24 h</small></div></div>
                    <div className="kpi" style={{ "--c": "#d97706" }}><span className="ki"><Icon name="lock" size={22} /></span>
                        <div><b>{sum.denied}</b><small>Refused actions, last 24 h</small></div></div>
                </div>
            )}
            {sum?.topFailing?.length > 0 && (
                <div className="warnbar" style={{ marginBottom: 14 }}>
                    Most failed sign-ins in the last 24 hours:{" "}
                    {sum.topFailing.map((t) => `${t.username || "(empty)"} ×${t.count}`).join(", ")}.
                </div>
            )}

            <div className="tabs">
                <button className={tab === "activity" ? "active" : ""} onClick={() => setTab("activity")}>Activity</button>
                <button className={tab === "logins" ? "active" : ""} onClick={() => setTab("logins")}>Sign-ins</button>
            </div>

            <div className="filterbar">
                <input placeholder="User or email" value={f.user} onChange={(e) => set("user", e.target.value)} />
                {!logins && <input placeholder="Action (e.g. Approved)" value={f.action} onChange={(e) => set("action", e.target.value)} />}
                {!logins && (
                    <select value={f.outcome} onChange={(e) => set("outcome", e.target.value)}>
                        <option value="">Any result</option><option value="Success">Success</option>
                        <option value="Denied">Denied</option><option value="Failed">Failed</option>
                    </select>
                )}
                {logins && (
                    <select value={f.result} onChange={(e) => set("result", e.target.value)}>
                        <option value="">Any result</option><option value="Success">Signed in</option><option value="Failed">All failures</option>
                        {Object.entries(RESULTS).filter(([k]) => k !== "Success").map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                )}
                {!logins && <input placeholder="Search path or detail" value={f.q} onChange={(e) => set("q", e.target.value)} />}
                <label className="inline"><span className="muted small">From</span>
                    <input type="date" value={f.from} onChange={(e) => set("from", e.target.value)} /></label>
                <label className="inline"><span className="muted small">To</span>
                    <input type="date" value={f.to} onChange={(e) => set("to", e.target.value)} /></label>
            </div>

            {data && data.items.length === 0 && <div className="empty"><b>Nothing found</b>Try other filters.</div>}

            {data && data.items.length > 0 && (
                <div className="scroll">
                    <table>
                        {!logins ? (
                            <>
                                <thead><tr><th>When</th><th>User</th><th>Action</th><th>Result</th><th>Item</th><th>IP</th></tr></thead>
                                <tbody>
                                    {data.items.map((r) => (
                                        <tr key={r.id}>
                                            <td>{fmt(r.at)}</td>
                                            <td>{r.userEmail || r.userName || <span className="muted">system</span>}</td>
                                            <td>{r.action}{r.source === "System" && <span className="badge Cancelled" style={{ marginLeft: 6 }}>system</span>}
                                                <div className="muted small">{r.method} {r.path}</div></td>
                                            <td><span className={`badge ${BADGE[r.outcome] || ""}`}>{r.outcome}</span>{r.outcome !== "Success" && <div className="muted small">HTTP {r.status}</div>}</td>
                                            <td style={{ maxWidth: 220, overflowWrap: "anywhere" }}>{r.target || ""}{r.detail && <div className="muted small">{r.detail}</div>}</td>
                                            <td>{r.ip}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </>
                        ) : (
                            <>
                                <thead><tr><th>When</th><th>Name typed</th><th>Result</th><th>Method</th><th>IP</th><th>Browser</th></tr></thead>
                                <tbody>
                                    {data.items.map((r) => (
                                        <tr key={r.id}>
                                            <td>{fmt(r.at)}</td>
                                            <td>{r.username || <span className="muted">(empty)</span>}{r.email && r.email !== r.username && <div className="muted small">{r.email}</div>}</td>
                                            <td><span className={`badge ${r.success ? "Completed" : "Failed"}`}>{RESULTS[r.result] || r.result}</span></td>
                                            <td>{r.method}</td>
                                            <td>{r.ip}</td>
                                            <td className="muted small" style={{ maxWidth: 260, overflowWrap: "anywhere" }}>{r.userAgent}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </>
                        )}
                    </table>
                </div>
            )}

            {data && data.total > data.pageSize && (
                <div className="toolbar">
                    <button className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                    <span className="muted">Page {page} of {pages} · {data.total} rows</span>
                    <button className="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
                </div>
            )}
        </>
    );
}