using System.Text.Json;
using System.Text.RegularExpressions;
using ProcessChecker.Contracts;

namespace EngineService;

public record LookupOption(string Value, string Label);
public record LookupResult(List<LookupOption> Options, List<Dictionary<string, JsonElement>> Rows, bool Truncated);

/// A dropdown whose choices come from a data source (for example the list of suppliers).
public static class Lookups
{
    private const int Max = 500;
    private static readonly Regex Literal = new("'(?:[^']|'')*'", RegexOptions.Compiled);
    private static readonly Regex Param = new(@"(?<!:):([A-Za-z_]\w*)", RegexOptions.Compiled);

    public static async Task<LookupResult> LoadAsync(ConnectorClient conn, LookupDefinition src, DataBag data, CancellationToken ct)
    {
        // :name in the query is filled from the request data, like in a Fetch data step
        var ps = new Dictionary<string, JsonElement>();
        foreach (var n in Param.Matches(Literal.Replace(src.Query, "''")).Select(m => m.Groups[1].Value)
                     .Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var v = data.Get(n);
            if (v == null) throw new InvalidOperationException($"The list needs a value for :{n}, which is not known yet.");
            ps[n] = v.Value;
        }

        var schema = string.IsNullOrWhiteSpace(src.Schema) ? "" : data.Render(src.Schema).Trim();
        var res = await conn.QueryAsync(src.Connection, src.Query, ps.Count > 0 ? ps : null, Max + 1,
            schema.Length > 0 ? schema : null, ct);

        var truncated = res.Rows.Count > Max;
        var rows = res.Rows.Take(Max)
            .Select(r => new Dictionary<string, JsonElement>(r, StringComparer.OrdinalIgnoreCase)).ToList();

        var valueCol = src.ValueColumn.Trim();
        var labelCol = (src.LabelColumn ?? "").Trim();
        if (rows.Count > 0 && !rows[0].ContainsKey(valueCol))
            throw new InvalidOperationException(
                $"The query has no column called {valueCol}. Its columns are: {string.Join(", ", rows[0].Keys)}.");

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var options = new List<LookupOption>();
        foreach (var r in rows)
        {
            var value = DataBag.Text(r[valueCol]).Trim();
            if (value.Length == 0 || !seen.Add(value)) continue;
            var label = labelCol.Length > 0 && r.TryGetValue(labelCol, out var l) ? DataBag.Text(l).Trim() : value;
            options.Add(new LookupOption(value, label.Length > 0 ? label : value));
        }
        return new LookupResult(options, rows, truncated);
    }
}