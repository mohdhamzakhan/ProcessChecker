import { useEffect, useState } from "react";
import { api } from "../api";
import { useUser } from "../user";
import { ErrorBox } from "../ui";

export default function Login() {
    const { login } = useUser();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [cfg, setCfg] = useState({ adEnabled: false, label: "" });
    const [method, setMethod] = useState(localStorage.getItem("loginMethod") || "ad");

    useEffect(() => {
        api.get("/api/auth/config").then(setCfg).catch(() => { });
    }, []);

    const pick = (m) => { setMethod(m); localStorage.setItem("loginMethod", m); setError(null); };
    const ad = cfg.adEnabled && method === "ad";

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true); setError(null);
        try { await login(email, password, cfg.adEnabled ? method : "local"); }
        catch (err) { setError(err); }
        finally { setBusy(false); }
    };

    return (
        <div className="login">
            <form className="panel form" onSubmit={submit}>
                <h2>ProcessChecker</h2>
                <ErrorBox error={error} />

                {cfg.adEnabled && (
                    <label><span>Sign in with</span>
                        <select value={method} onChange={(e) => pick(e.target.value)}>
                            <option value="ad">{cfg.label ? `${cfg.label} company account` : "Company account"} (Windows)</option>
                            {/*<option value="local">Local account</option>*/}
                        </select></label>
                )}

                <label><span>{ad ? "Windows user name" : "Email"}</span>
                    <input type="text" autoFocus autoComplete="username" value={email}
                        placeholder={ad ? "e.g. hamza.khan" : "you@company.com"}
                        onChange={(e) => setEmail(e.target.value)} /></label>
                <label><span>Password</span>
                    <input type="password" autoComplete="current-password" value={password}
                        onChange={(e) => setPassword(e.target.value)} /></label>
                <button disabled={busy || !email || !password}>{busy ? "Signing in..." : "Sign in"}</button>
            </form>
        </div>
    );
}