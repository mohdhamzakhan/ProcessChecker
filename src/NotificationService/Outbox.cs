using System.Text.Json;

namespace NotificationService;

public class OutboxOptions
{
    public string Path { get; set; } = "outbox";                       // where the attachments of queued emails are kept
    public int[] RetryMinutes { get; set; } = { 2, 10, 60, 360 };      // waiting time before each automatic retry
    public int LeaseMinutes { get; set; } = 10;                        // an email being sent is reserved this long
    public int BatchSize { get; set; } = 20;
}

/// Keeps the attachments of a queued email on disk until it has been sent.
public class Outbox
{
    public record Entry(string Name, string Type, string File);

    private readonly string _root;

    public Outbox(OutboxOptions o)
    {
        _root = System.IO.Path.GetFullPath(o.Path);
        Directory.CreateDirectory(_root);
    }

    private string Dir(Guid id) => System.IO.Path.Combine(_root, id.ToString("N"));
    private string Manifest(Guid id) => System.IO.Path.Combine(Dir(id), "manifest.json");

    public bool Exists(Guid id) => File.Exists(Manifest(id));

    public async Task SaveAsync(Guid id, IReadOnlyList<MailPart> files, CancellationToken ct)
    {
        var dir = Dir(id);
        Directory.CreateDirectory(dir);
        var entries = new List<Entry>();
        for (var i = 0; i < files.Count; i++)
        {
            var name = $"{i}.dat";
            await File.WriteAllBytesAsync(System.IO.Path.Combine(dir, name), files[i].Bytes, ct);
            entries.Add(new Entry(files[i].Name, files[i].Type, name));
        }
        // written last: when the list exists, all the files are complete
        await File.WriteAllTextAsync(Manifest(id), JsonSerializer.Serialize(entries), ct);
    }

    public async Task<List<MailPart>> LoadAsync(Guid id, CancellationToken ct)
    {
        if (!File.Exists(Manifest(id))) throw new FileNotFoundException("The stored attachments of this email are missing.");
        var entries = JsonSerializer.Deserialize<List<Entry>>(await File.ReadAllTextAsync(Manifest(id), ct)) ?? new();
        var list = new List<MailPart>();
        foreach (var e in entries)
            list.Add(new MailPart(e.Name, e.Type, await File.ReadAllBytesAsync(System.IO.Path.Combine(Dir(id), e.File), ct)));
        return list;
    }

    public void Delete(Guid id)
    {
        try { var d = Dir(id); if (Directory.Exists(d)) Directory.Delete(d, true); } catch { /* cleaned up at the next retention run */ }
    }
}

/// Wakes the worker as soon as a new email is queued.
public class OutboxSignal
{
    private readonly SemaphoreSlim _s = new(0, 1);
    public void Wake() { try { _s.Release(); } catch (SemaphoreFullException) { } }
    public Task<bool> WaitAsync(TimeSpan t, CancellationToken ct) => _s.WaitAsync(t, ct);
}

public class OutboxWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly OutboxSignal _signal;
    private readonly OutboxOptions _o;
    private readonly ILogger<OutboxWorker> _log;

    public OutboxWorker(IServiceScopeFactory scopes, OutboxSignal signal, OutboxOptions o, ILogger<OutboxWorker> log)
    { _scopes = scopes; _signal = signal; _o = o; _log = log; }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    int n;
                    do
                    {
                        using var scope = _scopes.CreateScope();
                        n = await scope.ServiceProvider.GetRequiredService<EmailService>().RunQueueAsync(ct);
                    } while (n >= Math.Max(1, _o.BatchSize) && !ct.IsCancellationRequested);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { _log.LogWarning("Email queue run failed: {Msg}", ex.Message); }

                await _signal.WaitAsync(TimeSpan.FromSeconds(15), ct);
            }
        }
        catch (OperationCanceledException) { }
    }
}