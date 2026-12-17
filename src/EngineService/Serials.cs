using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;

namespace EngineService;

/// Hands out the numbers of a running series. Safe when many requests start at the same moment.
public static class Serials
{
    private static readonly Regex Token = new(@"\{(yyyy|yy|MM|dd|fy4|fy)\}", RegexOptions.Compiled);
    /// The financial year of a date: the first and second calendar year it spans.
    public static (int From, int To) FiscalYear(DateTime when, int startMonth)
    {
        startMonth = Math.Clamp(startMonth, 1, 12);
        var from = when.Month >= startMonth ? when.Year : when.Year - 1;
        return (from, startMonth == 1 ? from : from + 1);
    }
    public static string Fill(string? text, DateTime when, int fiscalStartMonth = 4)
    {
        var (a, b) = FiscalYear(when, fiscalStartMonth);
        string Yy(int y) => (y % 100).ToString("00", CultureInfo.InvariantCulture);
        return Token.Replace(text ?? "", m => m.Groups[1].Value switch
        {
            "yyyy" => when.ToString("yyyy", CultureInfo.InvariantCulture),
            "yy" => when.ToString("yy", CultureInfo.InvariantCulture),
            "MM" => when.ToString("MM", CultureInfo.InvariantCulture),
            "dd" => when.ToString("dd", CultureInfo.InvariantCulture),
            "fy4" => a == b ? a.ToString(CultureInfo.InvariantCulture) : $"{a}-{Yy(b)}",
            _ => a == b ? Yy(a) : $"{Yy(a)}-{Yy(b)}",                 // fy
        });
    }

    public static string Format(string prefix, string suffix, long value, int digits) =>
        prefix + value.ToString("D" + Math.Clamp(digits, 1, 12), CultureInfo.InvariantCulture) + suffix;

    /// The next number of this series, written to the database at once (a new connection, so a rollback elsewhere does not lose it).
    public static async Task<long> NextAsync(DbContextOptions<EngineDb> options, string scopeKey, long first, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 12; attempt++)
        {
            await using var db = new EngineDb(options);
            var c = await db.Counters.FirstOrDefaultAsync(x => x.ScopeKey == scopeKey, ct);
            try
            {
                if (c is null)
                {
                    db.Counters.Add(new SerialCounter { ScopeKey = scopeKey, LastValue = first });
                    await db.SaveChangesAsync(ct);
                    return first;
                }
                // one UPDATE with a condition: when two requests race, one of them tries again
                var next = Math.Max(c.LastValue + 1, first);
                var rows = await db.Counters
                    .Where(x => x.Id == c.Id && x.LastValue == c.LastValue)
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.LastValue, next).SetProperty(x => x.UpdatedAt, DateTime.Now), ct);
                if (rows == 1) return next;
            }
            catch (DbUpdateException) { /* the first number was taken by another request just now: try again */ }
            await Task.Delay(Random.Shared.Next(15, 80), ct);
        }
        throw new InvalidOperationException("Could not get the next number: too many requests at the same moment. Retry the step.");
    }
}