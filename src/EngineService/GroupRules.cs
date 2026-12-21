namespace EngineService;

/// A list entry can be "group:sales", or "group:sales!a@x.com!b@x.com" (the group without those two people).
public static class GroupRules
{
    /// Does the entry let a person with these identities in? (the caller's email, user name and "group:name" for each group)
    public static bool Matches(string entry, IReadOnlyCollection<string> identities)
    {
        var parts = (entry ?? "").Split('!');
        if (!identities.Contains(parts[0])) return false;
        return !parts.Skip(1).Any(identities.Contains);       // someone removed from the group is not let in
    }

    /// "group:sales!a@x.com" -> "group:sales"
    public static string Head(string entry) => (entry ?? "").Split('!')[0];
}