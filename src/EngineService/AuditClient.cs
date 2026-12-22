namespace EngineService;

public class AuditClient
{
    private readonly HttpClient _http;
    private readonly string _key;
    public AuditClient(HttpClient http, IConfiguration cfg) { _http = http; _key = cfg["Gateway:Key"] ?? ""; }

    /// Best effort: a failed log call never stops the work.
    public async Task LogAsync(string action, string? target, string? detail = null)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, "internal/audit")
            { Content = JsonContent.Create(new { action, target, detail }) };
            req.Headers.TryAddWithoutValidation(ProcessChecker.Contracts.InternalAuth.KeyHeader, _key);
            using var _ = await _http.SendAsync(req);
        }
        catch { }
    }
}