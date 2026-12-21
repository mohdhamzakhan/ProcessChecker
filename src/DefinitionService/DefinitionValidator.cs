using System.Text.RegularExpressions;
using ProcessChecker.Contracts;

namespace DefinitionService;

public class DefinitionValidator
{
    private static readonly Regex KeyRegex = new("^[a-z0-9-]+$", RegexOptions.Compiled);
    private static readonly Regex SchemaRegex = new(@"^[A-Za-z][A-Za-z0-9_$#]{0,127}$", RegexOptions.Compiled);
    private static readonly Regex PlaceholderRegex = new(@"^\{\{\s*[\w.\-]+\s*\}\}$", RegexOptions.Compiled);
    private static readonly Regex UrlStart =
    new(@"^https?://[^/?#{}\s]+(?=[/?#]|$)", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex AssigneeRegex = new(
        @"^([^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+|\{\{\s*[\w.\-]+\s*\}\}|group:[A-Za-z0-9_.\- $]{1,64}(![^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+){0,200})$",
        RegexOptions.Compiled);

    private static readonly Regex LinkUrlStart =
    new(@"^https?://[^/?#{}\s]+(?=[/?#]|$)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly string[] CondOps =
     { "eq", "ne", "gt", "gte", "lt", "lte", "contains", "notcontains", "in", "notin", "empty", "notempty", "has", "nothas" };
    private static readonly Regex CondField = new(@"^[\w.\-]+$", RegexOptions.Compiled);
    private static readonly string[] FileTypes =
    { ".pdf", ".png", ".jpg", ".jpeg", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".txt" };

    private static void CheckFile(FieldDefinition f, string p, List<string> errors)
    {
        if (f.MaxFiles is < 1 or > 10) errors.Add($"{p}: the number of files of '{f.Name}' must be between 1 and 10.");
        if (f.MaxSizeMb is < 1 or > 50) errors.Add($"{p}: the size limit of '{f.Name}' must be between 1 and 50 MB.");
        foreach (var t in (f.Accept ?? "").Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries))
            if (!FileTypes.Contains(t.Trim().ToLowerInvariant()))
                errors.Add($"{p}: '{t}' is not an allowed file type for '{f.Name}'. Allowed: {string.Join(" ", FileTypes)}.");
    }

    private static void CheckConditions(RunIfDefinition? r, string p, List<string> errors)
    {
        if (r is null || r.Conditions.Count == 0) return;

        if (r.Match is not ("all" or "any")) errors.Add($"{p}: the condition match must be 'all' or 'any'.");
        if (r.Conditions.Count > 10) errors.Add($"{p}: at most 10 conditions per step.");

        foreach (var c in r.Conditions)
        {
            if (string.IsNullOrWhiteSpace(c.Field) || !CondField.IsMatch(c.Field.Trim()))
                errors.Add($"{p}: a condition needs a valid field name.");
            if (!CondOps.Contains(c.Op))
                errors.Add($"{p}: unknown condition operator '{c.Op}'.");
            else if (c.Op is not ("empty" or "notempty") && string.IsNullOrWhiteSpace(c.Value))
                errors.Add($"{p}: the condition on '{c.Field}' needs a value.");
            if ((c.Value?.Length ?? 0) > 500) errors.Add($"{p}: a condition value is too long.");
        }
    }

    private static void CheckRunIf(StepDefinition s, string p, List<string> errors) =>
        CheckConditions(s.RunIf, p, errors);

    private static void CheckDepartments(ProcessDefinitionDto d, List<string> errors)
    {
        if (d.Departments.Count > 100) errors.Add("At most 100 departments are allowed.");
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var x in d.Departments)
        {
            var n = (x ?? "").Trim();
            if (n.Length == 0 || n.Length > 100) errors.Add("A department name must be 1 to 100 characters.");
            else if (!seen.Add(n)) errors.Add($"The department '{n}' is listed twice.");
        }
        if (!string.IsNullOrWhiteSpace(d.DepartmentField) && !CondField.IsMatch(d.DepartmentField.Trim()))
            errors.Add("The department field name is not valid.");
    }

    private static void CheckApproval(StepDefinition s, string p, ProcessDefinitionDto d, List<string> errors)
    {
        foreach (var a in s.Approvers)
            if (!AssigneeRegex.IsMatch(a.Trim()))
                errors.Add(p + ": '" + a + "' is not an email address, a group or a {{field}} placeholder.");

        if (s.ByDepartment.Count == 0)
        {
            if (s.Approvers.Count == 0) errors.Add($"{p}: at least one approver is required.");
            return;
        }

        if (d.Departments.Count == 0) errors.Add($"{p}: list the departments of the process first.");
        if (string.IsNullOrWhiteSpace(s.DepartmentField) || !CondField.IsMatch(s.DepartmentField.Trim()))
            errors.Add($"{p}: the department field name is not valid.");

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var e in s.ByDepartment)
        {
            var name = (e.Department ?? "").Trim();
            if (name.Length == 0) { errors.Add($"{p}: a department row has no department."); continue; }
            if (!seen.Add(name)) errors.Add($"{p}: the department '{name}' appears twice.");
            else if (d.Departments.Count > 0 && !d.Departments.Contains(name, StringComparer.OrdinalIgnoreCase))
                errors.Add($"{p}: '{name}' is not one of the departments of the process.");
            if (!e.Skip && e.Approvers.Count == 0)
                errors.Add($"{p}: the department '{name}' needs approvers, or tick 'skip'.");
            foreach (var a in e.Approvers)
                if (!AssigneeRegex.IsMatch(a.Trim()))
                    errors.Add(p + ": '" + a + "' is not an email address, a group or a {{field}} placeholder.");
        }

        // nothing to fall back on: every department must be covered
        if (s.Approvers.Count == 0)
        {
            var missing = d.Departments.Where(x => !seen.Contains(x.Trim())).ToList();
            if (missing.Count > 0)
                errors.Add($"{p}: no approvers for {string.Join(", ", missing)}. Add them, or fill in 'all other departments'.");
        }
    }

    private static void CheckBranch(StepDefinition s, string p, List<StepDefinition> all, List<string> errors)
    {
        var b = s.Branch;
        if (b is null) return;

        var at = all.IndexOf(s);
        var parent = all.FindIndex(x => x.Key == b.Of);
        if (parent < 0 || all[parent].Type is not (StepTypes.Decision or StepTypes.Parallel))
        { errors.Add($"{p}: it belongs to a block that does not exist."); return; }
        if (parent >= at) errors.Add($"{p}: its block must come before it.");

        var owner = all[parent];
        var ok = owner.Type == StepTypes.Decision
            ? b.Path is "then" or "else"
            : owner.Lanes.Any(l => l.Id == b.Path);
        if (!ok) errors.Add($"{p}: it is in a path that does not exist.");
    }
    private static void CheckEscalation(StepDefinition s, string p, List<string> errors)
    {
        var e = s.Escalation;
        if (e is null) return;

        if (s.Type is not (StepTypes.Form or StepTypes.Upload or StepTypes.Approval))
        { errors.Add($"{p}: only Form, Upload and Approval steps can escalate."); return; }
        if (s.DueHours is not > 0) errors.Add($"{p}: escalation needs a deadline (set 'due after' first).");
        if (e.AfterHours is < 0 or > 8760) errors.Add($"{p}: escalate between 0 hours and 1 year after the deadline.");
        if (e.Action is not ("forward" or "reject" or "notify"))
            errors.Add($"{p}: the escalation action must be forward, reject or notify.");

        if (e.Action is "forward" or "notify")
        {
            if (e.To.Count == 0) errors.Add($"{p}: escalation needs at least one person.");
            foreach (var t in e.To)
                if (!AssigneeRegex.IsMatch(t.Trim()))
                    errors.Add(p + ": '" + t + "' is not an email address, a group or a {{field}} placeholder.");
        }
        if ((e.Message?.Length ?? 0) > 500) errors.Add($"{p}: the escalation message is too long (500 characters).");
    }
    private static void CheckSchedule(StepDefinition s, string p, List<string> errors)
    {
        if (s.DueHours is { } d && (d < 1 || d > 8760)) errors.Add($"{p}: the deadline must be between 1 hour and 1 year.");
        if (s.RemindEveryHours is { } r && (r < 1 || r > 720)) errors.Add($"{p}: the reminder interval must be between 1 hour and 30 days.");
    }

    private static void CheckNotify(ProcessDefinitionDto d, List<string> errors)
    {
        if (d.Notifications.Count > 10) errors.Add("At most 10 email rules are allowed.");
        foreach (var n in d.Notifications)
        {
            if (n.On is not ("fileUploaded" or "requestEnded")) errors.Add($"Unknown email rule '{n.On}'.");
            if (!n.ToRequester && !n.ToStarter && n.To.Count == 0) errors.Add($"The email rule '{n.On}' has nobody to send to.");
            foreach (var t in n.To)
                if (!AssigneeRegex.IsMatch(t.Trim()))
                    errors.Add("Email rule '" + n.On + "': '" + t + "' is not an email address, a group or a {{field}} placeholder.");
            if ((n.Message?.Length ?? 0) > 1000) errors.Add("An email rule message is too long (1000 characters).");
        }
    }

    private static void CheckAssignees(StepDefinition s, string p, List<string> errors)
    {
        foreach (var a in s.Assignees)
            if (!AssigneeRegex.IsMatch(a.Trim()))
                errors.Add(p + ": '" + a + "' is not an email address or a {{field}} placeholder.");
    }

    private static void CheckEmailLook(StepDefinition s, string p, List<string> errors)
    {
        if (!string.IsNullOrEmpty(s.EmailStyle) && s.EmailStyle is not ("info" or "success" or "warning" or "alert"))
            errors.Add($"{p}: the email style must be info, success, warning or alert.");
        if ((s.ButtonLabel?.Length ?? 0) > 60) errors.Add($"{p}: the button text is too long (60 characters).");
    }
    public List<string> Validate(ProcessDefinitionDto d)
    {
        var errors = new List<string>();

        if (string.IsNullOrWhiteSpace(d.Key) || !KeyRegex.IsMatch(d.Key))
            errors.Add("Key is required and may only contain a-z, 0-9 and '-'.");
        if (string.IsNullOrWhiteSpace(d.Name))
            errors.Add("Name is required.");



        // Trigger
        if (d.Trigger.Type == TriggerTypes.DatabasePoll)
        {
            if (string.IsNullOrWhiteSpace(d.Trigger.Connection))
                errors.Add("Trigger: Connection is required for DatabasePoll.");
            if (string.IsNullOrWhiteSpace(d.Trigger.Query))
                errors.Add("Trigger: Query is required for DatabasePoll.");
            if (d.Trigger.EveryMinutes < 1)
                errors.Add("Trigger: EveryMinutes must be at least 1.");
        }
        else if (d.Trigger.Type != TriggerTypes.Manual)
        {
            errors.Add($"Trigger: unknown type '{d.Trigger.Type}'.");
        }

        // Steps
        if (d.Steps.Count == 0)
            errors.Add("At least one step is required.");

        var seenKeys = new HashSet<string>();
        foreach (var s in d.Steps)
        {
            var p = $"Step '{s.Key}'";

            if (string.IsNullOrWhiteSpace(s.Key) || !KeyRegex.IsMatch(s.Key))
                errors.Add($"{p}: key is required (a-z, 0-9, '-').");
            else if (!seenKeys.Add(s.Key))
                errors.Add($"{p}: duplicate step key.");

            if (string.IsNullOrWhiteSpace(s.Name))
                errors.Add($"{p}: name is required.");

            foreach (var o in d.Observers)
                if (!AssigneeRegex.IsMatch(o.Trim()))
                    errors.Add("Observer '" + o + "' is not an email address or a {{field}} placeholder.");

            foreach (var r in d.Requesters)
                if (!AssigneeRegex.IsMatch(r.Trim()))
                    errors.Add("Requester '" + r + "' must be an email address or a {{field}} placeholder.");
            if (d.Requesters.Count > 5) errors.Add("At most 5 requester entries are allowed.");

            foreach (var l in d.Links)
                if (!LinkUrlStart.IsMatch((l.Url ?? "").Trim()))
                    errors.Add("Link '" + l.Label + "': the address must start with http:// or https:// and a fixed server name.");

            if (!StepTypes.All.Contains(s.Type))
            {
                errors.Add($"{p}: unknown type '{s.Type}'.");
                continue;
            }

            // inside the "if (d.Trigger.Type == TriggerTypes.DatabasePoll)" block:
            if (CheckSchema(d.Trigger.Schema, false) is { } te) errors.Add("Trigger: " + te);

            // inside "case StepTypes.DataFetch:", after the existing checks:
            if (CheckSchema(s.Schema, true) is { } se) errors.Add($"{p}: {se}");
            CheckRunIf(s, p, errors);
            CheckBranch(s, p, d.Steps, errors);
            CheckNotify(d, errors);
            if (d.StartableBy.Count > 200) errors.Add("At most 200 entries are allowed in 'who can start'.");
            foreach (var x in d.StartableBy)
                if (!StarterRegex.IsMatch((x ?? "").Trim()))
                    errors.Add($"Who can start: '{x}' is not an email address, a user name or a group.");
            CheckEscalation(s, p, errors); 
            CheckEmailLook(s, p, errors);
            CheckSchedule(s, p, errors);
            CheckDepartments(d, errors);
            switch (s.Type)
            {
                case StepTypes.Approval:
                    CheckApproval(s, p, d, errors);
                    break;

                case StepTypes.Parallel:
                    {
                        if (s.Lanes.Count is < 2 or > 6) errors.Add($"{p}: a Parallel step needs 2 to 6 paths.");
                        var laneIds = new HashSet<string>();
                        foreach (var l in s.Lanes)
                        {
                            if (!Regex.IsMatch(l.Id ?? "", "^[a-z0-9]{1,12}$")) errors.Add($"{p}: a path has an invalid id.");
                            else if (!laneIds.Add(l.Id)) errors.Add($"{p}: two paths share the id '{l.Id}'.");
                            if (string.IsNullOrWhiteSpace(l.Name) || l.Name.Length > 60) errors.Add($"{p}: every path needs a name (up to 60 characters).");
                        }
                        break;
                    }

                case StepTypes.Form:
                    ValidateFields(s, p, errors);
                    CheckAssignees(s, p, errors);
                    break;

                case StepTypes.Upload:
                    CheckAssignees(s, p, errors);
                    break;

                case StepTypes.Dispatch:
                    if (string.IsNullOrWhiteSpace(s.SendTo))
                        errors.Add($"{p}: SendTo is required.");
                    break;

                case StepTypes.Notify:
                    if (string.IsNullOrWhiteSpace(s.SendTo))
                        errors.Add($"{p}: SendTo is required.");
                    if (string.IsNullOrWhiteSpace(s.Subject))
                        errors.Add($"{p}: Subject is required.");
                    break;

                case StepTypes.DataFetch:
                    if (string.IsNullOrWhiteSpace(s.Connection))
                        errors.Add($"{p}: Connection is required.");
                    if (string.IsNullOrWhiteSpace(s.Query))
                        errors.Add($"{p}: Query is required.");
                    break;

                case StepTypes.Link:
                    if (string.IsNullOrWhiteSpace(s.Url))
                        errors.Add($"{p}: Url is required.");
                    else if (!UrlStart.IsMatch(s.Url.Trim()))
                        errors.Add($"{p}: Url must start with http:// or https:// and a fixed server name (no placeholder in the server part).");
                    break;

                case StepTypes.Decision:
                    if (s.Condition is null || s.Condition.Conditions.Count == 0)
                        errors.Add($"{p}: an If / Else step needs at least one condition.");
                    else CheckConditions(s.Condition, p, errors);
                    break;
                case StepTypes.Serial:
                    CheckSerial(s, p, d, errors);
                    break;
                case StepTypes.End:
                    if (s.Outcome is not (null or "Completed" or "Rejected" or "Cancelled"))
                        errors.Add($"{p}: the outcome must be Completed, Rejected or Cancelled.");
                    if ((s.Reason?.Length ?? 0) > 500)
                        errors.Add($"{p}: the reason is too long (500 characters).");
                    break;
            }
        }

        return errors;
    }

    private static readonly Regex LevelName = new(@"^[A-Za-z_][A-Za-z0-9_]{0,59}$", RegexOptions.Compiled);
    private static readonly Regex StarterRegex = new(
        @"^([^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+|group:[A-Za-z0-9_.\- $]{1,64}(![^\s@;,{}!]+@[^\s@;,{}!]+\.[^\s@;,{}!]+){0,200}|[A-Za-z0-9_.\-\\]{1,100})$",
        RegexOptions.Compiled);
    private static void CheckCascade(FieldDefinition f, string p, HashSet<string> names, List<string> errors)
    {
        if (f.Levels.Count is < 2 or > 5)
        { errors.Add($"{p}: the dependent dropdowns '{f.Name}' need 2 to 5 levels."); return; }

        foreach (var l in f.Levels)
        {
            if (!LevelName.IsMatch(l.Name ?? "")) errors.Add($"{p}: a level of '{f.Name}' has an invalid name ('{l.Name}').");
            else if (!names.Add(l.Name)) errors.Add($"{p}: the name '{l.Name}' is used twice in this form.");
            if (string.IsNullOrWhiteSpace(l.Label) || l.Label.Length > 60)
                errors.Add($"{p}: every level of '{f.Name}' needs a label (up to 60 characters).");
        }

        if (f.TreeSource != null)
        {
            var s = f.TreeSource;
            if (string.IsNullOrWhiteSpace(s.Connection) || string.IsNullOrWhiteSpace(s.Query))
                errors.Add($"{p}: '{f.Name}' needs a data source and a query.");
            if (s.Query.Length > 2000) errors.Add($"{p}: the query of '{f.Name}' is too long.");
            if (s.Columns.Count != f.Levels.Count || s.Columns.Any(c => !CondField.IsMatch((c ?? "").Trim())))
                errors.Add($"{p}: '{f.Name}' needs one column name for each level.");
            return;
        }

        if (f.Tree.Count == 0) errors.Add($"{p}: '{f.Name}' has no choices.");

        var total = 0;
        void Walk(List<TreeNode> nodes, int depth)
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var n in nodes)
            {
                var name = (n.Name ?? "").Trim();
                if (name.Length == 0 || name.Length > 100) { errors.Add($"{p}: a choice of '{f.Name}' must be 1 to 100 characters."); continue; }
                if (!seen.Add(name)) errors.Add($"{p}: '{name}' is listed twice under the same parent in '{f.Name}'.");
                if (++total > 3000)
                {
                    if (total == 3001) errors.Add($"{p}: '{f.Name}' has more than 3000 choices. Use a table in a database instead.");
                    return;
                }
                if (n.Children.Count > 0)
                {
                    if (depth + 1 >= f.Levels.Count)
                        errors.Add($"{p}: '{name}' has choices below it, but '{f.Name}' has only {f.Levels.Count} levels.");
                    else Walk(n.Children, depth + 1);
                }
            }
        }
        Walk(f.Tree, 0);
    }
    private static string? CheckSchema(string? schema, bool allowPlaceholder)
    {
        if (string.IsNullOrWhiteSpace(schema)) return null;
        var s = schema.Trim();
        if (SchemaRegex.IsMatch(s)) return null;
        if (allowPlaceholder && PlaceholderRegex.IsMatch(s)) return null;
        return "schema '" + s + "' is not valid (letters, numbers, _ $ #" +
               (allowPlaceholder ? ", or a {{field}} placeholder" : "") + ").";
    }
    private static void ValidateFields(StepDefinition s, string p, List<string> errors)
    {
        if (s.Fields.Count == 0)
        {
            errors.Add($"{p}: a Form step needs at least one field.");
            return;
        }

        var names = new HashSet<string>();
        foreach (var f in s.Fields)
        {
            if (string.IsNullOrWhiteSpace(f.Name))
                errors.Add($"{p}: every field needs a name.");
            else if (!names.Add(f.Name))
                errors.Add($"{p}: duplicate field name '{f.Name}'.");

            if (!FieldTypes.All.Contains(f.Type))
                errors.Add($"{p}: field '{f.Name}' has unknown type '{f.Type}'.");

            if (f.Type is "select" or "radio" or "checklist" && f.Options.Count == 0)
                errors.Add($"{p}: the field '{f.Name}' needs options.");
            if (f.Type == "checklist" && f.Options.Any(o => o.Contains(',') || o.Contains(';')))
                errors.Add($"{p}: the options of '{f.Name}' cannot contain commas or semicolons.");
            if (f.ShowIf is { Conditions.Count: > 0 })
                CheckConditions(f.ShowIf, $"{p} (field '{f.Name}')", errors);
            if (f.Type == "calc")
            {
                if (Calc.Validate(f.Formula, out _) is { } why)
                    errors.Add($"{p}: the formula of '{f.Name}' is not valid. {why}");
                if (f.Decimals is < 0 or > 6) errors.Add($"{p}: the decimals of '{f.Name}' must be between 0 and 6.");
                if ((f.Prefix?.Length ?? 0) > 10 || (f.Suffix?.Length ?? 0) > 10)
                    errors.Add($"{p}: the prefix and suffix of '{f.Name}' can be at most 10 characters.");
            }
            if (f.Type == "lookup")
            {
                var l = f.Lookup;
                if (l is null || string.IsNullOrWhiteSpace(l.Connection) || string.IsNullOrWhiteSpace(l.Query) || string.IsNullOrWhiteSpace(l.ValueColumn))
                    errors.Add($"{p}: the list '{f.Name}' needs a data source, a query and the value column.");
                else
                {
                    if (l.Query.Length > 2000) errors.Add($"{p}: the query of '{f.Name}' is too long.");
                    if (!CondField.IsMatch(l.ValueColumn.Trim())) errors.Add($"{p}: the value column of '{f.Name}' is not valid.");
                    if (!string.IsNullOrWhiteSpace(l.LabelColumn) && !CondField.IsMatch(l.LabelColumn.Trim()))
                        errors.Add($"{p}: the label column of '{f.Name}' is not valid.");
                    if (l.Columns.Count > 10 || l.Columns.Any(c => !CondField.IsMatch(c.Trim())))
                        errors.Add($"{p}: 'also keep' of '{f.Name}' must be up to 10 column names.");
                }
            }
            if (f.Width is not (null or "" or "full" or "threequarters" or "twothirds" or "half" or "third" or "quarter"))
                errors.Add($"{p}: the width of '{f.Name}' is not valid.");
            if ((f.Help?.Length ?? 0) > 300) errors.Add($"{p}: the help text of '{f.Name}' is too long (300 characters).");
            if ((f.Placeholder?.Length ?? 0) > 100) errors.Add($"{p}: the hint of '{f.Name}' is too long (100 characters).");
            if (f.Type == "cascade") CheckCascade(f, p, names, errors);
            if (f.Type == "file") CheckFile(f, p, errors);
        }
    }

    private static readonly Regex SerialToken = new(@"\{([^{}]*)\}", RegexOptions.Compiled);

    private static void CheckSerial(StepDefinition s, string p, ProcessDefinitionDto d, List<string> errors)
    {
        foreach (var (text, what) in new[] { (s.Prefix, "prefix"), (s.Suffix, "suffix") })
        {
            var v = text ?? "";
            if (v.Length > 40) errors.Add($"{p}: the {what} is too long (40 characters).");
            if (v.Any(char.IsControl)) errors.Add($"{p}: the {what} contains a character that is not allowed.");
            foreach (System.Text.RegularExpressions.Match m in SerialToken.Matches(v))
                if (m.Groups[1].Value is not ("yyyy" or "yy" or "MM" or "dd" or "fy" or "fy4"))
                    errors.Add($"{p}: '{m.Value}' in the {what} is not a date part. Use {{yyyy}}, {{yy}}, {{MM}}, {{dd}}, {{fy}} or {{fy4}}.");
            if (SerialToken.Replace(v, "").Contains('{') || SerialToken.Replace(v, "").Contains('}'))
                errors.Add($"{p}: the {what} has an unmatched curly bracket.");
        }
        if (s.Digits is < 1 or > 12) errors.Add($"{p}: the number of digits must be between 1 and 12.");
        if (s.StartAt is < 0 or > 999_999_999_999) errors.Add($"{p}: the first number must be between 0 and 999999999999.");
        if (s.FiscalStartMonth is < 1 or > 12) errors.Add($"{p}: the financial year must start in a month from 1 to 12.");
        var field = string.IsNullOrWhiteSpace(s.SerialField) ? "serial" : s.SerialField.Trim();
        if (!LevelName.IsMatch(field)) errors.Add($"{p}: the name '{field}' is not valid (letters, digits and _, starting with a letter).");
        else
        {
            var used = d.Steps.SelectMany(x => x.Fields.Select(f => f.Name)).Concat(
                d.Steps.Where(x => x.Type == StepTypes.Serial && x != s).Select(x => string.IsNullOrWhiteSpace(x.SerialField) ? "serial" : x.SerialField.Trim()));
            if (used.Contains(field, StringComparer.OrdinalIgnoreCase))
                errors.Add($"{p}: the name '{field}' is already used by a field or another numbering step.");
        }
        if (d.Steps.Count(x => x.Type == StepTypes.Serial && x.SetTitle) > 1)
            errors.Add($"{p}: only one numbering step can set the request title.");
    }
}