using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace EngineService;

/// While someone is out of office, a new task for them goes to their colleague, by the most specific rule that fits.
public class AwayService
{
    private static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web);
    private readonly EngineDb _db;
    public AwayService(EngineDb db) => _db = db;

    public static List<AwayScope> ReadScopes(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new List<AwayScope>();
        try { return JsonSerializer.Deserialize<List<AwayScope>>(json, J) ?? new List<AwayScope>(); }
        catch (JsonException) { return new List<AwayScope>(); }
    }

    /// 0 = does not apply, 1 = everything, 2 = the whole process, 3 = this exact step.
    public static int Rank(List<AwayScope> scopes, string process, string step)
    {
        if (scopes.Count == 0) return 1;
        var best = 0;
        foreach (var s in scopes)
        {
            if (!string.Equals(s.Process, process, StringComparison.OrdinalIgnoreCase)) continue;
            if (string.IsNullOrWhiteSpace(s.Step)) best = Math.Max(best, 2);
            else if (string.Equals(s.Step, step, StringComparison.OrdinalIgnoreCase)) best = Math.Max(best, 3);
        }
        return best;
    }

    /// The rule that decides for this place, or null.
    public static AwayRule? Best(IEnumerable<AwayRule> rules, string process, string step) =>
        rules.Select(r => (Rule: r, Rank: Rank(ReadScopes(r.Scopes), process, step)))
             .Where(x => x.Rank > 0)
             .OrderByDescending(x => x.Rank).ThenByDescending(x => x.Rule.CreatedAt)
             .Select(x => x.Rule).FirstOrDefault();

    public async Task<(List<string> Result, List<string> Notes)> ApplyAsync(
        List<string> identities, string processKey, string stepKey, CancellationToken ct)
    {
        var emails = identities.Where(x => !x.StartsWith("group:")).ToList();
        if (emails.Count == 0) return (identities, new List<string>());

        var now = DateTime.UtcNow;
        var rules = await _db.AwayRules.AsNoTracking()
            .Where(a => a.Active && a.FromAt <= now && a.ToAt >= now && emails.Contains(a.Email))
            .ToListAsync(ct);
        if (rules.Count == 0) return (identities, new List<string>());

        var map = rules.GroupBy(r => r.Email)
            .Select(g => (Email: g.Key, Rule: Best(g, processKey, stepKey)))
            .Where(x => x.Rule != null)
            .ToDictionary(x => x.Email, x => x.Rule!.DelegateTo);

        var result = new List<string>();
        var notes = new List<string>();
        foreach (var id in identities)
        {
            if (map.TryGetValue(id, out var to))
            {
                notes.Add($"{id} is out of office, so {to} was used");
                if (!result.Contains(to)) result.Add(to);
            }
            else if (!result.Contains(id)) result.Add(id);
        }
        return (result, notes);
    }
}