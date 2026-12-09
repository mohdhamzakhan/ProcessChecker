using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using NotificationService;
using Oracle.ManagedDataAccess.Client;
using ProcessChecker.Contracts;

var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddDockerSecrets();
builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = 60L * 1024 * 1024);
builder.Services.AddHostedService<RetentionWorker>();
builder.Services.AddDbContext<NotifyDb>(o => o.UseOracle(builder.Configuration.GetConnectionString("Default"),
    x => x.MigrationsHistoryTable(DbMigrator.HistoryTable("NOTIFY"), DbObjects.Schema)));
builder.Services.AddSingleton(builder.Configuration.GetSection("Smtp").Get<SmtpOptions>() ?? new SmtpOptions());
builder.Services.AddSingleton(builder.Configuration.GetSection("Email").Get<EmailBrand>() ?? new EmailBrand());
builder.Services.AddScoped<EmailService>();
builder.Services.AddSingleton(builder.Configuration.GetSection("Outbox").Get<OutboxOptions>() ?? new OutboxOptions());
builder.Services.AddSingleton<Outbox>();
builder.Services.AddSingleton<OutboxSignal>();
builder.Services.AddHostedService<OutboxWorker>();

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));

var app = builder.Build();
SecretCheck.Run(app.Configuration, app.Environment, app.Logger,
    ("Gateway:Key", 24), ("ConnectionStrings:Default", 10));
app.UseInternalKey();
app.UseCors();
app.UseSwagger();
app.UseSwaggerUI();

app.Use(async (ctx, next) =>
{
    try { await next(); }
    catch (NotifyException ex)
    {
        ctx.Response.StatusCode = ex.Status;
        await ctx.Response.WriteAsJsonAsync(new { error = ex.Message, errors = ex.Errors });
    }
});

// Create only this service's table (the schema already has other services' tables)
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<NotifyDb>();
    await db.Database.OpenConnectionAsync();
    try
    {
        var conn = db.Database.GetDbConnection();
        var s = DbObjects.Schema;
        async Task Col(string col, string ddl)
        {
            if (!await DbObjects.ColumnExistsAsync(conn, "PC_NOTIFICATIONS", col))
                await db.Database.ExecuteSqlRawAsync($"ALTER TABLE {s}.PC_NOTIFICATIONS ADD ({col} {ddl})");
        }

        if (!await DbObjects.TableExistsAsync(conn, "PC_NOTIFICATIONS"))
            db.Database.GetService<IRelationalDatabaseCreator>().CreateTables();
        else
        {
            await Col("ATTACHMENTS", "NVARCHAR2(1000)");
            await Col("NEXT_ATTEMPT_AT", "TIMESTAMP(7)");
            await Col("RETRY_INDEX", "NUMBER(10) DEFAULT 0 NOT NULL");
        }
    }
    finally { await db.Database.CloseConnectionAsync(); }
}

app.MapGet("/api/health", () => Results.Ok(new { status = "ok" }));

// send an email again now (a failed one, or a waiting one that should not wait any longer)
app.MapPost("/api/notifications/{id:guid}/resend", async (
    Guid id, NotifyDb db, Outbox outbox, OutboxSignal signal, CancellationToken ct) =>
{
    var n = await db.Notifications.FirstOrDefaultAsync(x => x.Id == id, ct);
    if (n is null) return Results.NotFound();
    if (n.Status is not (NotifyStatus.Failed or NotifyStatus.Queued))
        return Results.Conflict(new { error = "Only failed or waiting emails can be sent again." });
    if (n.AttachmentNames != null && !outbox.Exists(n.Id))
        return Results.Conflict(new { error = "The attachments of this email are no longer stored (it failed before automatic retries existed). Retry the step in the request instead." });

    n.Status = NotifyStatus.Queued;
    n.NextAttemptAt = DateTime.Now;
    n.RetryIndex = 0;                         // the automatic retries start again
    await db.SaveChangesAsync(ct);
    signal.Wake();
    return Results.Ok(new { id = n.Id, status = n.Status });
});

// stop an email that is still being retried
app.MapPost("/api/notifications/{id:guid}/cancel", async (Guid id, NotifyDb db, CancellationToken ct) =>
{
    var n = await db.Notifications.FirstOrDefaultAsync(x => x.Id == id, ct);
    if (n is null) return Results.NotFound();
    if (n.Status != NotifyStatus.Queued) return Results.Conflict(new { error = "Only a waiting email can be stopped." });

    n.Status = NotifyStatus.Failed;
    n.NextAttemptAt = null;
    n.Error = string.IsNullOrWhiteSpace(n.Error) ? "Stopped by an administrator." : "Stopped by an administrator. Last error: " + n.Error;
    await db.SaveChangesAsync(ct);
    return Results.Ok(new { id = n.Id, status = n.Status });
});

app.MapGet("/api/notifications/stats", async (NotifyDb db, IConfiguration cfg, OutboxOptions ob, CancellationToken ct) =>
{
    var by = await db.Notifications.AsNoTracking().GroupBy(x => x.Status)
        .Select(g => new { status = g.Key, count = g.Count() }).ToListAsync(ct);
    var oldest = await db.Notifications.AsNoTracking().OrderBy(x => x.CreatedAt)
        .Select(x => (DateTime?)x.CreatedAt).FirstOrDefaultAsync(ct);
    return Results.Ok(new
    {
        total = by.Sum(x => x.count),
        byStatus = by.ToDictionary(x => x.status, x => x.count),
        oldest,
        retentionDays = cfg.GetValue("Retention:Days", 90),
        failedRetentionDays = cfg.GetValue("Retention:FailedDays", 180),
        retries = ob.RetryMinutes.Length
    });
});

app.MapPost("/api/notifications/cleanup", async (
    NotifyDb db, IConfiguration cfg, Outbox outbox, int? days, int? failedDays, CancellationToken ct) =>
{
    var d = days ?? cfg.GetValue("Retention:Days", 90);
    var f = failedDays ?? cfg.GetValue("Retention:FailedDays", 180);
    if (d < 1 && f < 1) return Results.BadRequest(new { error = "Give a number of days of at least 1." });
    return Results.Ok(new { removed = await LogRetention.RunAsync(db, d, f, ct, outbox) });
});

// ---- The engine calls this ----
app.MapPost("/api/notifications/email", async (EmailRequest req, EmailService svc, CancellationToken ct) =>
{
    var log = await svc.SendAsync(req, ct);

    return log.Status == NotifyStatus.Failed
        ? Results.Json(new { id = log.Id, status = log.Status, error = log.Error }, statusCode: 502)
        : Results.Ok(new { id = log.Id, status = log.Status });
});

// ---- Send log ----
app.MapGet("/api/notifications", async (
    NotifyDb db, string? status, string? q, int? page, int? pageSize, CancellationToken ct) =>
{
    IQueryable<NotificationLog> query = db.Notifications.AsNoTracking();
    if (!string.IsNullOrWhiteSpace(status)) query = query.Where(x => x.Status == status);
    if (!string.IsNullOrWhiteSpace(q))
        query = query.Where(x => x.Subject.Contains(q) || x.ToList.Contains(q));

    var size = Math.Clamp(pageSize ?? 25, 1, 100);
    var p = Math.Max(page ?? 1, 1);
    var total = await query.CountAsync(ct);

    // the body is left out of the list (it can be large), use GET by id for the full email
    var items = await query.OrderByDescending(x => x.CreatedAt)
        .Skip((p - 1) * size).Take(size)
        .Select(x => new
        {
            x.Id,
            x.ToList,
            x.Subject,
            x.IsHtml,
            x.Status,
            x.Error,
            x.Attempts,
            x.CreatedAt,
            x.AttachmentNames,
            x.SentAt,
            x.NextAttemptAt,
            x.RetryIndex
        })
        .ToListAsync(ct);

    return Results.Ok(new { total, page = p, pageSize = size, items });
});

app.MapGet("/api/notifications/{id:guid}", async (Guid id, NotifyDb db, CancellationToken ct) =>
{
    var n = await db.Notifications.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id, ct);
    return n is null ? Results.NotFound() : Results.Ok(n);
});

// Try a failed email again
// Check your SMTP settings
app.MapPost("/api/notifications/test", async (TestRequest req, EmailService svc, EmailBrand brand, CancellationToken ct) =>
{
    var samples = EmailTemplates.Samples(brand);
    var pick = samples.FirstOrDefault(s => string.Equals(s.Kind, req.Kind ?? "test", StringComparison.OrdinalIgnoreCase));
    if (pick.T is null) pick = samples.First(s => s.Kind == "test");

    var log = await svc.SendAsync(new EmailRequest(new[] { req.To }, "[Test] " + pick.Subject, null, null, null, pick.T), ct);
    return log.Status == NotifyStatus.Failed
        ? Results.Json(new { id = log.Id, status = log.Status, error = log.Error }, statusCode: 502)
        : Results.Ok(new { id = log.Id, status = log.Status });
});

app.MapGet("/api/notifications/templates", (EmailBrand brand) =>
    EmailTemplates.Samples(brand).Select(s => new
    {
        kind = s.Kind,
        label = EmailTemplates.Kinds[s.Kind].Label,
        color = EmailTemplates.Kinds[s.Kind].Color,
        subject = s.Subject,
        html = EmailTemplates.Render(brand, s.Subject, s.T)
    }));

app.Run();