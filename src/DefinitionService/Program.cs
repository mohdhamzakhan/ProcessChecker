using DefinitionService;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using ProcessChecker.Contracts;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddDockerSecrets();
builder.Services.AddDbContext<DefinitionDb>(o => o.UseOracle(builder.Configuration.GetConnectionString("Default"),
    x => x.MigrationsHistoryTable(DbMigrator.HistoryTable("DEFINITION"), DbObjects.Schema)));
builder.Services.AddScoped<DefinitionValidator>();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));
builder.Services.AddHttpClient("engine", c =>
{
    c.BaseAddress = new Uri(builder.Configuration["Services:Engine"] ?? "http://localhost:5002/");
    c.Timeout = TimeSpan.FromSeconds(15);
});

var app = builder.Build();
SecretCheck.Run(app.Configuration, app.Environment, app.Logger,
    ("Gateway:Key", 24), ("ConnectionStrings:Default", 10));
app.UseCors();
app.UseSwagger();
app.UseSwaggerUI();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<DefinitionDb>();
    await db.Database.OpenConnectionAsync();
    try
    {
        var conn = db.Database.GetDbConnection();
        if (!await DbObjects.TableExistsAsync(conn, "PC_DEFINITIONS"))
            db.Database.GetService<IRelationalDatabaseCreator>().CreateTables();
        else if (!await DbObjects.ColumnExistsAsync(conn, "PC_DEFINITIONS", "IS_ARCHIVED"))
            await db.Database.ExecuteSqlRawAsync($"ALTER TABLE {DbObjects.Schema}.PC_DEFINITIONS ADD (IS_ARCHIVED NUMBER(1) DEFAULT 0 NOT NULL)");
    }
    finally { await db.Database.CloseConnectionAsync(); }
}

var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);

DefinitionResponse ToResponse(DefinitionEntity e) => new(
    e.Id, e.Key, e.Name, e.Version, e.IsActive, e.CreatedAt,
    JsonSerializer.Deserialize<ProcessDefinitionDto>(e.JsonBody, json)!, e.IsArchived);


// Create a definition. Same key again = new version.
app.MapPost("/api/definitions", async (
    ProcessDefinitionDto dto, DefinitionDb db, DefinitionValidator validator) =>
{
    var errors = validator.Validate(dto);
    if (errors.Count > 0)
        return Results.BadRequest(new { errors });

    var current = await db.Definitions.Where(x => x.Key == dto.Key)
    .OrderByDescending(x => x.Version).FirstOrDefaultAsync();
    if (current?.IsArchived == true)
        return Results.Conflict(new { error = $"The process '{dto.Key}' is archived. Restore it first, or use another key." });

    var lastVersion = await db.Definitions
        .Where(x => x.Key == dto.Key)
        .MaxAsync(x => (int?)x.Version) ?? 0;

    var entity = new DefinitionEntity
    {
        Key = dto.Key,
        Name = dto.Name,
        Version = lastVersion + 1,
        JsonBody = JsonSerializer.Serialize(dto, json)
    };

    db.Definitions.Add(entity);
    await db.SaveChangesAsync();

    return Results.Created($"/api/definitions/{entity.Key}", ToResponse(entity));
});

app.MapGet("/api/definitions", async (HttpContext http, DefinitionDb db, bool? includeArchived, bool? startable) =>
{
    var latest = await db.Definitions
        .Where(d => d.Version == db.Definitions.Where(x => x.Key == d.Key).Max(x => x.Version))
        .Where(d => includeArchived == true || !d.IsArchived)
        .OrderBy(d => d.Name)
        .ToListAsync();

    IEnumerable<DefinitionResponse> items = latest.Select(ToResponse);
    if (startable == true && !http.IsAdmin())            // the Processes page: only what this person may start
        items = items.Where(r => r.IsActive && !r.IsArchived && http.CanStart(r.Definition.StartableBy));
    return items.ToList();
});

// List the latest version of every process
//app.MapGet("/api/definitions", async (DefinitionDb db, bool? includeArchived) =>
//{
//    var latest = await db.Definitions
//        .Where(d => d.Version == db.Definitions.Where(x => x.Key == d.Key).Max(x => x.Version))
//        .Where(d => includeArchived == true || !d.IsArchived)
//        .OrderBy(d => d.Name)
//        .ToListAsync();

//    return latest.Select(ToResponse);
//});

// Latest version of one process
app.MapGet("/api/definitions/{key}", async (string key, DefinitionDb db) =>
{
    var e = await db.Definitions
        .Where(x => x.Key == key)
        .OrderByDescending(x => x.Version)
        .FirstOrDefaultAsync();

    return e is null ? Results.NotFound() : Results.Ok(ToResponse(e));
});

// All versions of one process
app.MapGet("/api/definitions/{key}/versions", async (string key, DefinitionDb db) =>
{
    var list = await db.Definitions
        .Where(x => x.Key == key)
        .OrderByDescending(x => x.Version)
        .ToListAsync();

    return list.Count == 0 ? Results.NotFound() : Results.Ok(list.Select(ToResponse));
});

// A specific version (the Engine uses this so running instances keep their version)
app.MapGet("/api/definitions/{key}/versions/{version:int}",
    async (string key, int version, DefinitionDb db) =>
    {
        var e = await db.Definitions
            .FirstOrDefaultAsync(x => x.Key == key && x.Version == version);

        return e is null ? Results.NotFound() : Results.Ok(ToResponse(e));
    });

// Lookup by id
app.MapGet("/api/definitions/by-id/{id:guid}", async (Guid id, DefinitionDb db) =>
{
    var e = await db.Definitions.FindAsync(id);
    return e is null ? Results.NotFound() : Results.Ok(ToResponse(e));
});

// Enable / disable a process (all versions)
app.MapPatch("/api/definitions/{key}/active", async (string key, bool value, DefinitionDb db) =>
{
    var list = await db.Definitions.Where(x => x.Key == key).ToListAsync();
    if (list.Count == 0) return Results.NotFound();

    list.ForEach(x => x.IsActive = value);
    await db.SaveChangesAsync();
    return Results.NoContent();
});

// Lets the React designer know what is supported
app.MapGet("/api/meta", () => new
{
    stepTypes = StepTypes.All,
    fieldTypes = FieldTypes.All,
    triggerTypes = new[] { TriggerTypes.Manual, TriggerTypes.DatabasePoll }
});

async Task<UsageInfo?> LoadUsage(string key, IHttpClientFactory factory, IConfiguration config, CancellationToken ct)
{
    try
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"api/processes/{Uri.EscapeDataString(key)}/usage");
        req.Headers.TryAddWithoutValidation(InternalAuth.KeyHeader, config["Gateway:Key"] ?? "");
        req.Headers.TryAddWithoutValidation(InternalAuth.RoleHeader, "Admin");
        req.Headers.TryAddWithoutValidation(InternalAuth.UserHeader, "system@processchecker");
        using var res = await factory.CreateClient("engine").SendAsync(req, ct);
        return res.IsSuccessStatusCode ? await res.Content.ReadFromJsonAsync<UsageInfo>(json, ct) : null;
    }
    catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException) { return null; }
}

// how many requests a process has (to decide whether it may be deleted)
app.MapGet("/api/definitions/{key}/usage", async (
    HttpContext http, string key, DefinitionDb db, IHttpClientFactory f, IConfiguration cfg, CancellationToken ct) =>
{
    if (!http.IsAdmin()) return Results.Json(new { error = "Only an admin can do this." }, statusCode: 403);
    if (!await db.Definitions.AnyAsync(x => x.Key == key, ct)) return Results.NotFound();
    var u = await LoadUsage(key, f, cfg, ct);
    return u is null
        ? Results.Json(new { error = "The requests of this process could not be counted. Is EngineService running?" }, statusCode: 502)
        : Results.Ok(u);
});

// hide a process (or bring it back). An archived process cannot be started and does not start by itself.
app.MapPatch("/api/definitions/{key}/archive", async (string key, bool value, DefinitionDb db) =>
{
    var list = await db.Definitions.Where(x => x.Key == key).ToListAsync();
    if (list.Count == 0) return Results.NotFound();
    foreach (var d in list)
    {
        d.IsArchived = value;
        if (value) d.IsActive = false;          // restoring leaves it disabled: switch it on when you are ready
    }
    await db.SaveChangesAsync();
    return Results.NoContent();
});

// delete for good: only when no request of the process is still open
app.MapDelete("/api/definitions/{key}", async (
    HttpContext http, string key, DefinitionDb db, IHttpClientFactory f, IConfiguration cfg, CancellationToken ct) =>
{
    if (!http.IsAdmin()) return Results.Json(new { error = "Only an admin can do this." }, statusCode: 403);
    var list = await db.Definitions.Where(x => x.Key == key).ToListAsync(ct);
    if (list.Count == 0) return Results.NotFound();

    var u = await LoadUsage(key, f, cfg, ct);
    if (u is null)      // cannot check: do not delete
        return Results.Json(new { error = "The requests of this process could not be checked, so nothing was deleted. Is EngineService running?" }, statusCode: 502);
    if (u.Open > 0)
        return Results.Conflict(new { error = $"{u.Open} request(s) of this process are still open. Cancel or finish them first, or archive the process instead." });

    db.Definitions.RemoveRange(list);
    await db.SaveChangesAsync(ct);
    return Results.Ok(new { deletedVersions = list.Count, keptRequests = u.Total });
});

app.Run();


public record UsageInfo(int Total, int Open);
public record DefinitionResponse(
    Guid Id, string Key, string Name, int Version,
    bool IsActive, DateTime CreatedAt, ProcessDefinitionDto Definition, bool IsArchived);