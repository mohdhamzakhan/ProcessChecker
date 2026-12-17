namespace EngineService;

/// "Now" in the time zone set in Display:TimeZone (the database stores UTC).
public static class DisplayClock
{
    public static DateTime Now(IConfiguration cfg)
    {
        var id = cfg["Display:TimeZone"];
        if (!string.IsNullOrWhiteSpace(id))
        {
            try { return TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, TimeZoneInfo.FindSystemTimeZoneById(id)); }
            catch { /* an unknown name: use UTC */ }
        }
        return DateTime.UtcNow;
    }
}