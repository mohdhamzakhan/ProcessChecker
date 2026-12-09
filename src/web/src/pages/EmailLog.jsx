import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useDialogs } from "../Dialogs";
import Icon from "../designer/Icon";
import { ErrorBox, ago, fmt } from "../ui";

const BADGE = { Sent: "Completed", Failed: "Failed", DryRun: "Cancelled", Queued: "Running" };
const asDate = (d) => new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(String(d)) ? d : d + "Z");
const inMin = (d) => {
    if (!d) return "soon";
    const m = Math.ceil((asDate(d).getTime() - Date.now()) / 60000);
    return m <= 1 ? "in a moment" : m < 60 ? `in ${m} min` : `in ${Math.round(m / 60)} h`;
};
const labelOf = (n) =>
    n.status === "DryRun" ? "Test mode" : n.status === "Queued" ? (n.attempts > 0 ? "Retrying" : "Queued") : n.status;

export default function EmailLog() {
    const { confirm } = useDialogs();
    const [stats, setStats] = useState(null);
    const [data, setData] = useState(null);
    const [status, setStatus] = useState("");
    const [q, setQ] = useState("");
    const [term, setTerm] = useState("");
    const [page, setPage] = useState(1);
    const [days, setDays] = useState("");
    const [view, setView] = useState(null);
    const [msg, setMsg] = useState("");
    const [error, setError] = useState(null);
    const [tick, setTick] = useState(0);

    useEffect(() => {
        const t = setTimeout(() => { setTerm(q.trim()); setPage(1); }, 300);
        return () => clearTimeout(t);
    }, [q]);

    useEffect(() => {
        const t = setInterval(() => setTick((n) => n + 1), 15000);       // waiting emails change by themselves
        return () => clearInterval(t);
    }, []);

    useEffect(() => {
        const qs = new URLSearchParams({ page });
        if (status) qs.set("status", status);
        if (term) qs.set("q", term);
        Promise.all([api.get("/api/notifications/stats"), api.get(`/api/notifications?${qs}`)])
            .then(([s, d]) => { setStats(s); setData(d); setError(null); })
            .catch(setError);
    }, [status, term, page, tick]);

    const open = (id) => api.get(`/api/notifications/${id}`).then(setView).catch(setError);

    const act = async (id, what, okText) => {
        setMsg("");
        try { await api.post(`/api/notifications/${id}/${what}`); setMsg(okText); setError(null); }
        catch (e) { setError(e); }
        setTick((n) => n + 1);
    };

    const cleanup = async () => {
        const d = Number(days) || stats?.retentionDays || 90;
        if (!(await confirm(`Delete every sent or failed email older than ${d} days from the log? Emails that are still waiting are kept. This cannot be undone.`,
            { title: "Delete old emails", okLabel: "Delete", danger: true }))) return;
        try {
            const r = await api.post(`/api/notifications/cleanup?days=${d}&failedDays=${d}`);
            setMsg(`Deleted ${r.removed} email(s).`); setError(null); setTick((n) => n + 1);
        } catch (e) { setError(e); }
    };

    const by = stats?.byStatus || {};
    const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

    return (
        <>
            <div className="page-head">
                <div><h2>Email log</h2><p>Every email the system sent, or is still trying to send.</p></div>
                <Link to="/emails/templates"><button className="secondary">Preview templates</button></Link>
            </div>
            <ErrorBox error={error} />
            {msg && <div className="okbar" style={{ borderRadius: 10, marginBottom: 14 }}>{msg}</div>}

            {stats && (
                <div className="kpis">
                    <div className="kpi" style={{ "--c": "#4f46e5" }}><span className="ki"><Icon name="mail" size={22} /></span>
                        <div><b>{stats.total}</b><small>In the log</small></div></div>
                    <div className="kpi" style={{ "--c": "#16a34a" }}><span className="ki"><Icon name="check" size={22} /></span>
                        <div><b>{by.Sent || 0}</b><small>Sent</small></div></div>
                    <div className="kpi" style={{ "--c": "#d97706" }}><span className="ki"><Icon name="clock" size={22} /></span>
                        <div><b>{by.Queued || 0}</b><small>Waiting or retrying</small></div></div>
                    <div className="kpi" style={{ "--c": "#dc2626" }}><span className="ki"><Icon name="alert" size={22} /></span>
                        <div><b>{by.Failed || 0}</b><small>Failed for good</small></div></div>
                    <div className="kpi" style={{ "--c": "#64748b" }}><span className="ki"><Icon name="code" size={22} /></span>
                        <div><b>{by.DryRun || 0}</b><small>Test mode (not sent)</small></div></div>
                </div>
            )}

            <div className="panel" style={{ marginTop: 0 }}>
                <b>How sending works</b>
                <p className="muted small" style={{ margin: "4px 0 10px" }}>
                    Emails are queued and sent in the background. If the mail server refuses one, it is tried again after 2 minutes, 10 minutes, 1 hour and 6 hours
                    ({stats?.retries ?? 4} retries). After that it shows <b>Failed</b> here, and you can press <b>Resend</b>.
                    Sent emails are deleted after {stats?.retentionDays ?? 90} days, failed ones after {stats?.failedRetentionDays ?? 180} days.
                    {stats?.oldest && <> The oldest email in the log is from {fmt(stats.oldest)}.</>}
                </p>
                <div className="actions">
                    <input type="number" min={1} style={{ width: 130 }} placeholder={`${stats?.retentionDays ?? 90} days`}
                        value={days} onChange={(e) => setDays(e.target.value)} />
                    <button className="danger" onClick={cleanup}>Delete older emails now</button>
                </div>
            </div>

            <div className="filterbar">
                <div className="search"><Icon name="search" size={16} />
                    <input placeholder="Search recipient or subject" value={q} onChange={(e) => setQ(e.target.value)} /></div>
                <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                    <option value="">All results</option>
                    <option value="Queued">Waiting or retrying</option>
                    <option value="Failed">Failed</option>
                    <option value="Sent">Sent</option>
                    <option value="DryRun">Test mode</option>
                </select>
            </div>

            {data && data.items.length === 0 && <div className="empty"><b>No emails found</b>Try another filter.</div>}

            {data && data.items.length > 0 && (
                <div className="scroll">
                    <table>
                        <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Result</th><th></th></tr></thead>
                        <tbody>
                            {data.items.map((n) => (
                                <tr key={n.id}>
                                    <td title={fmt(n.createdAt)}>{ago(n.createdAt)}</td>
                                    <td style={{ maxWidth: 220, overflowWrap: "anywhere" }}>{n.toList.split(";").join(", ")}</td>
                                    <td>{n.subject}{n.attachmentNames && <div className="muted small">📎 {n.attachmentNames}</div>}</td>
                                    <td>
                                        <span className={`badge ${BADGE[n.status] || ""}`}>{labelOf(n)}</span>
                                        {n.status === "Queued" && (
                                            <div className="muted small">
                                                {n.attempts > 0 ? `Tried ${n.attempts}×, next try ${inMin(n.nextAttemptAt)}` : "Waiting to be sent"}
                                            </div>
                                        )}
                                        {n.status === "Failed" && n.attempts > 0 && <div className="muted small">Gave up after {n.attempts} attempt{n.attempts === 1 ? "" : "s"}</div>}
                                        {n.error && n.status !== "Sent" && <div className="ok-err">{n.error}</div>}
                                    </td>
                                    <td>
                                        <div className="actions">
                                            <button className="secondary" onClick={() => open(n.id)}>View</button>
                                            {n.status === "Queued" && n.attempts > 0 && (
                                                <>
                                                    <button onClick={() => act(n.id, "resend", "It will be sent again in a moment.")}>Send now</button>
                                                    <button className="secondary" onClick={() => act(n.id, "cancel", "Stopped.")}>Stop</button>
                                                </>
                                            )}
                                            {n.status === "Failed" && (
                                                <button onClick={() => act(n.id, "resend", "Queued: it will be sent again in a moment.")}>Resend</button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {data && data.total > data.pageSize && (
                <div className="toolbar">
                    <button className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                    <span className="muted">Page {page} of {pages} · {data.total} emails</span>
                    <button className="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
                </div>
            )}

            {view && (
                <div className="vback" onClick={() => setView(null)}>
                    <div className="vbox" onClick={(e) => e.stopPropagation()}>
                        <div className="vhead">
                            <b title={view.subject}>{view.subject}</b>
                            <button className="icon" onClick={() => setView(null)}><Icon name="x" size={18} /></button>
                        </div>
                        <div className="vnote" style={{ borderTop: 0, borderBottom: "1px solid var(--line)" }}>To: {view.toList.split(";").join(", ")}</div>
                        <div className="vbody">
                            {view.isHtml
                                ? <iframe title="email" sandbox="" srcDoc={view.body} />
                                : <pre style={{ margin: 0, borderRadius: 0, whiteSpace: "pre-wrap" }}>{view.body}</pre>}
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}