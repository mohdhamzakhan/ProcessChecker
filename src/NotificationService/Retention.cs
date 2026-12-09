using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;

namespace NotificationService;

public static class LogRetention
{
    /// Deletes sent / test emails older than `days` and failed ones older than `failedDays` (0 = keep).
    /// Emails that are still queued are never deleted.
    public static async Task<int> RunAsync(NotifyDb db, int days, int failedDays, CancellationToken ct, Outbox? outbox = null)
    {
        var n = await PurgeAsync(db, x => x.Status != NotifyStatus.Failed && x.Status != NotifyStatus.Queued, days, ct, outbox);
        n += await PurgeAsync(db, x => x.Status == NotifyStatus.Failed, failedDays, ct, outbox);
        return n;
    }

    private static async Task<int> PurgeAsync(NotifyDb db, Expression<Func<NotificationLog, bool>> kind,
        int days, CancellationToken ct, Outbox? outbox)
    {
        if (days <= 0) return 0;
        var cutoff = DateTime.Now.AddDays(-days);
        var removed = 0;
        while (!ct.IsCancellationRequested)
        {
            var ids = await db.Notifications.Where(kind).Where(x => x.CreatedAt < cutoff)
                .OrderBy(x => x.CreatedAt).Select(x => x.Id).Take(500).ToListAsync(ct);
            if (ids.Count == 0) break;
            db.Notifications.RemoveRange(ids.Select(id => new NotificationLog { Id = id }));   // stubs: no need to load the bodies
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
            if (outbox != null) foreach (var id in ids) outbox.Delete(id);
            removed += ids.Count;
        }
        return removed;
    }
}

public class RetentionWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IConfiguration _cfg;
    private readonly ILogger<RetentionWorker> _log;

    public RetentionWorker(IServiceScopeFactory scopes, IConfiguration cfg, ILogger<RetentionWorker> log)
    { _scopes = scopes; _cfg = cfg; _log = log; }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try
        {
            await Task.Delay(TimeSpan.FromMinutes(1), ct);
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    using var scope = _scopes.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<NotifyDb>();
                    var outbox = scope.ServiceProvider.GetRequiredService<Outbox>();
                    var n = await LogRetention.RunAsync(db, _cfg.GetValue("Retention:Days", 90), _cfg.GetValue("Retention:FailedDays", 180), ct, outbox);
                    if (n > 0) _log.LogInformation("Retention: deleted {Count} old email log row(s).", n);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { _log.LogWarning("Retention run failed: {Msg}", ex.Message); }
                await Task.Delay(TimeSpan.FromHours(24), ct);
            }
        }
        catch (OperationCanceledException) { }
    }
}