using System.Security.Claims;
using System.Text.RegularExpressions;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;

namespace ApiGateway;

/// The queue that carries log rows to the database, so a request never waits for the log.
public class AuditQueue
{
    private readonly Channel<object> _c = Channel.CreateBounded<object>(
        new BoundedChannelOptions(5000) { FullMode = BoundedChannelFullMode.DropOldest });
    public void Add(object entry) => _c.Writer.TryWrite(entry);
    public ChannelReader<object> Reader => _c.Reader;
}

public class AuditWriter : BackgroundService
{
    private readonly AuditQueue _q;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<AuditWriter> _log;
    public AuditWriter(AuditQueue q, IServiceScopeFactory scopes, ILogger<AuditWriter> log) { _q = q; _scopes = scopes; _log = log; }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try
        {
            while (await _q.Reader.WaitToReadAsync(ct))
            {
                var batch = new List<object>();
                while (batch.Count < 100 && _q.Reader.TryRead(out var item)) batch.Add(item);
                try
                {
                    using var scope = _scopes.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<GatewayDb>();
                    db.LoginLog.AddRange(batch.OfType<LoginLogEntry>());
                    db.Audit.AddRange(batch.OfType<AuditEntry>());
                    await db.SaveChangesAsync(ct);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { _log.LogWarning("Could not write {Count} log row(s): {Msg}", batch.Count, ex.Message); }
            }
        }
        catch (OperationCanceledException) { }
    }
}

public class AuditRetention : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IConfiguration _cfg;
    private readonly ILogger<AuditRetention> _log;
    public AuditRetention(IServiceScopeFactory scopes, IConfiguration cfg, ILogger<AuditRetention> log) { _scopes = scopes; _cfg = cfg; _log = log; }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try
        {
            await Task.Delay(TimeSpan.FromMinutes(2), ct);
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    using var scope = _scopes.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<GatewayDb>();
                    var a = _cfg.GetValue("Audit:RetentionDays", 365);
                    var l = _cfg.GetValue("Audit:LoginRetentionDays", 180);
                    if (a > 0) { var c = DateTime.UtcNow.AddDays(-a); await db.Audit.Where(x => x.At < c).ExecuteDeleteAsync(ct); }
                    if (l > 0) { var c = DateTime.UtcNow.AddDays(-l); await db.LoginLog.Where(x => x.At < c).ExecuteDeleteAsync(ct); }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { _log.LogWarning("Log clean-up failed: {Msg}", ex.Message); }
                await Task.Delay(TimeSpan.FromHours(24), ct);
            }
        }
        catch (OperationCanceledException) { }
    }
}

/// Turns "POST /api/instances/{id}/steps/x/approve" into "Approved".
public static class AuditRules
{
    private record Rule(string Method, Regex Path, string Action);
    private static Rule R(string m, string p, string a) =>
        new(m, new Regex("^" + p + "/?$", RegexOptions.IgnoreCase | RegexOptions.Compiled), a);

    private static readonly Rule[] Rules =
    {
        R("POST",   @"/api/instances/start", "Started a request"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/approve", "Approved"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/reject", "Rejected"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/submit", "Submitted a form"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/upload", "Uploaded a file to a step"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/retry", "Retried a step"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/assign", "Changed who is assigned"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/delegate", "Handed a task over"),
        R("POST",   @"/api/instances/[^/]+/steps/[^/]+/age", "Used the testing tool"),
        R("POST",   @"/api/instances/[^/]+/cancel", "Cancelled a request"),
        R("POST",   @"/api/instances/[^/]+/observers", "Changed the observers"),
        R("GET",    @"/api/instances/[^/]+/links/[^/]+/file", "Opened a linked document"),
        R("PUT",    @"/api/away", "Set out of office"),
        R("DELETE", @"/api/away", "Switched off out of office"),
        R("POST",   @"/api/definitions", "Saved a process"),
        R("PATCH",  @"/api/definitions/[^/]+/active", "Enabled or disabled a process"),
        R("PATCH",  @"/api/definitions/[^/]+/archive", "Archived or restored a process"),
        R("DELETE", @"/api/definitions/[^/]+", "Deleted a process"),
        R("POST",   @"/api/poll/[^/]+/run-now", "Ran the database check"),
        R("POST",   @"/api/escalations/run-now", "Ran the escalation check"),
        R("POST",   @"/api/connections", "Created a data connection"),
        R("PUT",    @"/api/connections/[^/]+", "Changed a data connection"),
        R("DELETE", @"/api/connections/[^/]+", "Deleted a data connection"),
        R("POST",   @"/api/auth/change-password", "Changed a password"),
        R("POST",   @"/api/documents", "Uploaded a document"),
        R("GET",    @"/api/documents/[^/]+", "Downloaded a document"),
        R("DELETE", @"/api/documents/[^/]+", "Deleted a document"),
        R("POST",   @"/api/notifications/[^/]+/resend", "Resent an email"),
        R("POST",   @"/api/notifications/[^/]+/cancel", "Stopped an email"),
        R("POST",   @"/api/notifications/cleanup", "Deleted old emails"),
        R("POST",   @"/api/notifications/test", "Sent a test email"),
    };

    private static readonly Regex Guid36 = new(@"/api/instances/([0-9a-fA-F\-]{36})", RegexOptions.Compiled);
    private static readonly Regex Key = new(@"/api/(?:definitions|connections|auth/users|poll)/([^/]+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// null = not recorded (reads, noise).
    public static string? Describe(string method, string path)
    {
        if (method is "OPTIONS" or "HEAD") return null;
        foreach (var r in Rules)
            if (r.Method == method && r.Path.IsMatch(path)) return r.Action;
        if (method == "GET") return null;
        if (path.StartsWith("/api/auth/users", StringComparison.OrdinalIgnoreCase)) return "Changed a user account";
        return "Changed data";                          // nothing is missed silently
    }

    public static string? TargetOf(string path)
    {
        var g = Guid36.Match(path);
        if (g.Success) return g.Groups[1].Value;
        var k = Key.Match(path);
        return k.Success ? Uri.UnescapeDataString(k.Groups[1].Value) : null;
    }

    public static string? Email(ClaimsPrincipal u) => u.FindFirst("email")?.Value ?? u.FindFirst(ClaimTypes.Email)?.Value;
    public static string? Name(ClaimsPrincipal u) => u.FindFirst("uname")?.Value ?? u.FindFirst(ClaimTypes.Name)?.Value;
    public static string Cut(string? s, int n) => (s ?? "").Length <= n ? (s ?? "") : s![..n];
}

public static class LoginAudit
{
    /// result: Success, BadPassword, UnknownUser, Disabled, DirectoryUnavailable, RateLimited or Error. method: Local or Windows.
    public static void Log(HttpContext ctx, string? username, string? email, bool ok, string result, string method)
    {
        try
        {
            ctx.RequestServices.GetRequiredService<AuditQueue>().Add(new LoginLogEntry
            {
                Username = AuditRules.Cut(username, 200),
                Email = string.IsNullOrWhiteSpace(email) ? null : AuditRules.Cut(email, 200),
                Success = ok,
                Result = result,
                Method = method,
                Ip = ctx.Connection.RemoteIpAddress?.ToString(),
                UserAgent = AuditRules.Cut(ctx.Request.Headers.UserAgent.ToString(), 300)
            });
        }
        catch { /* the log must never break a sign-in */ }
    }
}