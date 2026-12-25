using Microsoft.EntityFrameworkCore;
using ProcessChecker.Contracts;
using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using static EngineService.Access;

namespace EngineService;

public enum StepOutcome { Waiting, Completed, Rejected, Failed, Ended, Skipped }

public record StepResult(StepOutcome Outcome, object? Output = null, string? Error = null, string? EndStatus = null)
{
    public static StepResult Wait(object? output = null) => new(StepOutcome.Waiting, output);
    public static StepResult Done(object? output = null) => new(StepOutcome.Completed, output);
    public static StepResult Reject(object? output = null) => new(StepOutcome.Rejected, output);
    public static StepResult Skip(string reason) => new(StepOutcome.Skipped, new { skipped = true, reason });
    public static StepResult Fail(string error) => new(StepOutcome.Failed, null, error);
    public static StepResult End(string status, object? output = null) => new(StepOutcome.Ended, output, null, status);
}

public class StepContext
{
    public required ProcessInstance Instance { get; init; }
    public required StepInstance Step { get; init; }
    public required StepDefinition Def { get; init; }
    public required DataBag Data { get; init; }
}

/// One class per step type. To add a new step type: implement this and register it in Program.cs.
public interface IStepHandler
{
    string Type { get; }

    /// Runs when the step becomes active. Return Wait for steps that need a person.
    Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct);

    /// Runs when a person acts on a waiting step (approve, reject, submit, upload).
    Task<StepResult> ActAsync(StepContext ctx, StepAction action, CancellationToken ct) =>
        throw new EngineException(400, $"A {Type} step does not accept '{action.Name}'.");
}

// ------------------------------------------------------------ Approval
public class ApprovalHandler : IStepHandler
{
    private readonly NotificationClient _mail;
    private readonly IdentityResolver _ids;
    private readonly AwayService _away;
    private readonly IConfiguration _cfg;
    private readonly ILogger<ApprovalHandler> _log;
    private readonly DisplayTime _time;

    public ApprovalHandler(NotificationClient mail, IdentityResolver ids, AwayService away, DisplayTime time,
        IConfiguration cfg, ILogger<ApprovalHandler> log)
    { _mail = mail; _ids = ids; _away = away; _time = time; _cfg = cfg; _log = log; }

    public string Type => StepTypes.Approval;

    public async Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        // approvers: the same for everybody, or chosen by the department
        var source = ctx.Def.Approvers;
        var dept = "";
        if (ctx.Def.ByDepartment.Count > 0)
        {
            var field = string.IsNullOrWhiteSpace(ctx.Def.DepartmentField) ? "department" : ctx.Def.DepartmentField.Trim();
            dept = (ctx.Data.GetString(field) ?? "").Trim();
            var hit = ctx.Def.ByDepartment.FirstOrDefault(x =>
                string.Equals((x.Department ?? "").Trim(), dept, StringComparison.OrdinalIgnoreCase));

            if (hit != null)
            {
                if (hit.Skip)
                    return StepResult.Skip($"No approval is needed at this level for the department '{dept}'.");
                source = hit.Approvers;
            }
            else if (source.Count == 0)     // no entry for this department and nothing to fall back on
            {
                return StepResult.Fail(dept.Length == 0
                    ? "The department of this request is not known, so the approvers could not be chosen."
                    : $"No approvers are set for the department '{dept}'.");
            }
        }

        var parsed = TaskMailer.Parse(source.Select(a => ctx.Data.Render(a)));
        if (parsed.Count == 0)
            return StepResult.Fail("No approvers could be resolved from the definition/data.");

        var (approvers, awayNotes) = await _away.ApplyAsync(parsed, ctx.Instance.ProcessKey, ctx.Step.StepKey, ct);
        foreach (var a in approvers)
            ctx.Step.Approvals.Add(new StepApproval { StepInstanceId = ctx.Step.Id, Approver = a });

        string? notifyError = null;
        try
        {
            var emails = await _ids.ToEmailsAsync(approvers, ct);
            if (emails.Count > 0)
            {
                var due = ctx.Def.DueHours is > 0 ? DateTime.Now.AddHours(ctx.Def.DueHours.Value) : (DateTime?)null;
                var rows = new List<MailDetail> { new("Process", ctx.Instance.ProcessName), new("Step", ctx.Step.StepName) };
                if (dept.Length > 0) rows.Add(new("Department", dept));
                if (!string.IsNullOrWhiteSpace(ctx.Instance.StartedBy) && ctx.Instance.StartedBy != "system:poll")
                    rows.Add(new("Requested by", ctx.Instance.StartedBy));
                if (due != null) rows.Add(new("Please decide by", _time.Format(due)));

                var tpl = new MailTemplate
                {
                    Kind = "approval",
                    Title = ctx.Instance.Title,
                    Intro = "Your approval is needed on this request.",
                    Details = rows,
                    ButtonLabel = "Review and decide",
                    ButtonUrl = $"{(_cfg["Web:BaseUrl"] ?? "").TrimEnd('/')}/instances/{ctx.Instance.Id}"
                };
                await _mail.SendTemplateAsync(emails, $"Approval needed: {ctx.Instance.Title}", tpl, ct);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            notifyError = ex.Message;      // never block: approvers can still act in the UI
            _log.LogWarning("Approval email failed for {Id}: {Msg}", ctx.Instance.Id, ex.Message);
        }
        return StepResult.Wait(new { approvers, notifyError, away = awayNotes, department = dept.Length > 0 ? dept : null });
    }

    public Task<StepResult> ActAsync(StepContext ctx, StepAction a, CancellationToken ct)
    {
        if (a.Name is not ("approve" or "reject"))
            throw new EngineException(400, "Use 'approve' or 'reject'.");

        var by = a.By?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(by))
            throw new EngineException(400, "'by' (your email) is required.");

        var who = new HashSet<string>((a.Who ?? Array.Empty<string>()).Select(x => x.ToLowerInvariant())) { by };

        if (ctx.Step.Approvals.Any(x => x.DecidedBy == by))
            throw new EngineException(409, "You have already decided on this step.");

        var row = ctx.Step.Approvals.FirstOrDefault(x => x.Decision == null && x.Approver == by)
          ?? ctx.Step.Approvals.FirstOrDefault(x => x.Decision == null && GroupRules.Matches(x.Approver, who));
        if (row == null)
            throw ctx.Step.Approvals.Any(x => GroupRules.Matches(x.Approver, who))
                ? new EngineException(409, "This approval has already been given or handed over.")
                : new EngineException(403, "You are not an approver for this step.");

        row.Decision = a.Name == "approve" ? "Approved" : "Rejected";
        row.Note = a.Note;
        row.DecidedAt = DateTime.Now;
        row.DecidedBy = by;
        ctx.Step.ActionBy = by;

        var output = new { decision = row.Decision, by, note = a.Note };

        if (a.Name == "reject")
        {
            ctx.Data.Set($"{ctx.Step.StepKey}.decision", "Rejected");
            ctx.Data.Set($"{ctx.Step.StepKey}.approver", by);
            return Task.FromResult(StepResult.Reject(output));
        }

        if (ctx.Def.RequireAll && ctx.Step.Approvals.Any(x => x.Decision == null))
            return Task.FromResult(StepResult.Wait());

        ctx.Data.Set($"{ctx.Step.StepKey}.decision", "Approved");
        ctx.Data.Set($"{ctx.Step.StepKey}.approver", by);
        return Task.FromResult(StepResult.Done(output));
    }
}

// ------------------------------------------------------------ Form
public class FormHandler : IStepHandler
{
    private static readonly Regex TimeRx = new(@"^(?<h>[01]?\d|2[0-3]):(?<m>[0-5]\d)(:[0-5]\d)?$", RegexOptions.Compiled);
    private readonly TaskMailer _tasks;
    private readonly ConnectorClient _conn;
    public FormHandler(TaskMailer tasks, ConnectorClient conn) { _tasks = tasks; _conn = conn; }

    public string Type => StepTypes.Form;

    private static readonly string[] StandardTypes = { ".pdf", ".png", ".jpg", ".jpeg", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".txt" };

    private static List<FileRef> GetFiles(Dictionary<string, JsonElement> v, string key)
    {
        var list = new List<FileRef>();
        if (!v.TryGetValue(key, out var el) || el.ValueKind != JsonValueKind.Array) return list;
        foreach (var x in el.EnumerateArray())
        {
            if (x.ValueKind != JsonValueKind.Object) continue;
            var id = x.TryGetProperty("fileId", out var a) ? a.GetString() : null;
            var name = x.TryGetProperty("fileName", out var b) ? b.GetString() : null;
            if (!string.IsNullOrWhiteSpace(id)) list.Add(new FileRef(id!.Trim(), name?.Trim()));
        }
        return list;
    }

    private static bool Allowed(FieldDefinition f, string? fileName)
    {
        var ext = Path.GetExtension(fileName ?? "").ToLowerInvariant();
        var accepted = (f.Accept ?? "").Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(t => t.Trim().ToLowerInvariant()).ToList();
        if (accepted.Count == 0) accepted = StandardTypes.ToList();
        return ext.Length > 0 && accepted.Contains(ext);
    }
    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct) =>
        _tasks.StartAssignedAsync(ctx, ct);

    private static string Get(Dictionary<string, JsonElement> v, string key) =>
        v.TryGetValue(key, out var el) ? DataBag.Text(el).Trim() : "";

    // a checkbox list arrives as an array (a plain "A, B" text is accepted too)
    private static List<string> GetList(Dictionary<string, JsonElement> v, string key)
    {
        if (!v.TryGetValue(key, out var el)) return new List<string>();
        if (el.ValueKind == JsonValueKind.Array)
            return el.EnumerateArray().Select(x => DataBag.Text(x).Trim()).Where(x => x.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var t = DataBag.Text(el).Trim();
        return t.Length == 0 ? new List<string>()
            : t.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
    }

    private static bool TryDay(string text, out DateTime day)
    {
        var ok = DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.None, out var dt);
        day = dt.Date;
        return ok;
    }

    private static decimal? ToNumber(object? v)
    {
        if (v is decimal d) return d;
        if (v is int i) return i;
        if (v is long l) return l;
        if (v is double db) return (decimal)db;
        if (v is string s && decimal.TryParse(s.Trim(), NumberStyles.Number, CultureInfo.InvariantCulture, out var p)) return p;
        return null;
    }

    public async Task<StepResult> ActAsync(StepContext ctx, StepAction a, CancellationToken ct)
    {
        if (a.Name != "submit")
            throw new EngineException(400, "Use 'submit' for a Form step.");

        var errors = new List<string>();
        var clean = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        var values = new Dictionary<string, JsonElement>(
            a.Values ?? new Dictionary<string, JsonElement>(), StringComparer.OrdinalIgnoreCase);

        // what the show/hide rules see: everything collected so far, plus what is being submitted
        var scope = DataBag.FromJson(ctx.Data.ToJson());
        var hiddenNames = new List<string>();
        var formFiles = new List<FileRef>();
        var sectionHidden = false;

        void Put(string key, object? value) { clean[key] = value; scope.Set(key, value); }
        bool Shown(RunIfDefinition? rule) =>
            rule is not { Conditions.Count: > 0 } || Conditions.Evaluate(rule, scope).Pass;

        foreach (var f in ctx.Def.Fields)
        {
            if (f.Type == "heading")
            {
                sectionHidden = !Shown(f.ShowIf);       // a hidden title hides its whole section
                continue;
            }

            // a hidden field is not asked, not checked and saved as blank
            if (sectionHidden || !Shown(f.ShowIf))
            {
                hiddenNames.Add(f.Name);
                switch (f.Type)
                {
                    case "calc": break;                 // saved as blank below
                    case "file": Put(f.Name, ""); break;
                    case "cascade":
                        foreach (var lv in f.Levels) Put(lv.Name, "");
                        Put(f.Name, "");
                        break;
                    case "checkbox": Put(f.Name, false); break;
                    case "daterange":
                        Put(f.Name + "_from", ""); Put(f.Name + "_to", ""); Put(f.Name + "_days", ""); Put(f.Name, "");
                        break;
                    default: Put(f.Name, ""); break;
                }
                continue;
            }

            if (f.Type == "calc") continue;
            var label = string.IsNullOrWhiteSpace(f.Label) ? f.Name : f.Label;

            if (f.Type == "daterange")
            {
                var fromText = Get(values, f.Name + "_from");
                var toText = Get(values, f.Name + "_to");
                if (fromText.Length == 0 && toText.Length == 0)
                {
                    if (f.Required) errors.Add($"{label}: choose the first and the last day.");
                    else { Put(f.Name + "_from", ""); Put(f.Name + "_to", ""); Put(f.Name + "_days", ""); Put(f.Name, ""); }
                    continue;
                }
                if (fromText.Length == 0 || toText.Length == 0) { errors.Add($"{label}: give both the first and the last day."); continue; }
                if (!TryDay(fromText, out var d1) || !TryDay(toText, out var d2)) { errors.Add($"{label}: the dates are not valid."); continue; }
                if (d2 < d1) { errors.Add($"{label}: the last day cannot be before the first day."); continue; }

                var from = d1.ToString("yyyy-MM-dd");
                var to = d2.ToString("yyyy-MM-dd");
                Put(f.Name + "_from", from);
                Put(f.Name + "_to", to);
                Put(f.Name + "_days", (d2 - d1).Days + 1);
                Put(f.Name, $"{from} to {to}");
                continue;
            }

            if (f.Type == "file")
            {
                var files = GetFiles(values, f.Name);
                var max = Math.Clamp(f.MaxFiles ?? 1, 1, 10);

                if (files.Count == 0 && f.Required) { errors.Add($"{label}: upload a file."); continue; }
                if (files.Count > max) { errors.Add($"{label}: at most {max} file{(max == 1 ? "" : "s")} can be added."); continue; }
                if (files.Any(x => !Guid.TryParse(x.FileId, out _))) { errors.Add($"{label}: a file was not uploaded correctly."); continue; }
                var bad = files.FirstOrDefault(x => !Allowed(f, x.FileName));
                if (bad != null)
                {
                    errors.Add($"{label}: '{bad.FileName}' is not an allowed file type.");
                    continue;
                }

                formFiles.AddRange(files);                            // they are shown as files of this step, and attached to emails
                Put(f.Name, string.Join(", ", files.Select(x => x.FileName ?? x.FileId)));
                Put(f.Name + "_files", files.Count);
                continue;
            }

            if (f.Type == "checklist")
            {
                var picked = new List<string>();
                foreach (var item in GetList(values, f.Name))
                {
                    var o = f.Options.FirstOrDefault(x => x.Equals(item, StringComparison.OrdinalIgnoreCase));
                    if (o == null) errors.Add($"{label}: '{item}' is not one of the choices.");
                    else if (!picked.Contains(o)) picked.Add(o);
                }
                if (picked.Count == 0 && f.Required) errors.Add($"{label}: choose at least one.");
                Put(f.Name, string.Join(", ", picked));
                continue;
            }

            if (f.Type == "cascade")
            {
                // the choices: typed in the process, or read from the database right now
                List<TreeNode> root;
                if (f.TreeSource != null)
                {
                    try { root = (await Lookups.LoadTreeAsync(_conn, f.TreeSource, f.Levels.Count, scope, ct)).Tree; }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        errors.Add($"{label}: the choices could not be checked. {ex.Message}");
                        continue;
                    }
                }
                else root = f.Tree;

                var picked = new List<string>();
                var nodes = root;
                var stop = false;       // a level was left empty, or the path reached its end: deeper levels must stay empty
                foreach (var lv in f.Levels)
                {
                    var given = Get(values, lv.Name);
                    var lvLabel = string.IsNullOrWhiteSpace(lv.Label) ? lv.Name : lv.Label;

                    if (given.Length == 0)
                    {
                        if (!stop && nodes.Count > 0 && f.Required) errors.Add($"{label}: choose {lvLabel}.");
                        stop = true;
                        Put(lv.Name, "");
                        continue;
                    }
                    if (stop) { errors.Add($"{label}: {lvLabel} is not available for this choice."); Put(lv.Name, ""); continue; }

                    var node = nodes.FirstOrDefault(n => n.Name.Equals(given, StringComparison.OrdinalIgnoreCase));
                    if (node == null)
                    {
                        errors.Add($"{label}: '{given}' is not a choice for {lvLabel}.");
                        stop = true; Put(lv.Name, ""); continue;
                    }
                    Put(lv.Name, node.Name);
                    picked.Add(node.Name);
                    nodes = node.Children;
                    if (nodes.Count == 0) stop = true;      // the end of this branch
                }
                Put(f.Name, string.Join(" > ", picked));
                continue;
            }
            var text = Get(values, f.Name);

            if (f.Type == "checkbox")
            {
                var ticked = text.ToLowerInvariant() is "true" or "1" or "yes" or "on";
                if (f.Required && !ticked) errors.Add($"{label} must be ticked.");
                Put(f.Name, ticked);
                continue;
            }

            if (text.Length == 0)
            {
                if (f.Required) errors.Add($"{label} is required.");
                else Put(f.Name, "");
                continue;
            }

            switch (f.Type)
            {
                case "number":
                    if (decimal.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var num)) Put(f.Name, num);
                    else errors.Add($"{label} must be a number.");
                    break;

                case "date":
                    if (TryDay(text, out var day)) Put(f.Name, day.ToString("yyyy-MM-dd"));
                    else errors.Add($"{label} must be a valid date.");
                    break;

                case "time":
                    var tm = TimeRx.Match(text);
                    if (tm.Success) Put(f.Name, $"{int.Parse(tm.Groups["h"].Value):00}:{tm.Groups["m"].Value}");
                    else errors.Add($"{label} must be a time such as 14:30.");
                    break;

                case "select":
                case "radio":
                    var match = f.Options.FirstOrDefault(o => o.Equals(text, StringComparison.OrdinalIgnoreCase));
                    if (match == null) errors.Add($"{label} must be one of: {string.Join(", ", f.Options)}.");
                    else Put(f.Name, match);
                    break;

                default:
                    Put(f.Name, text);
                    break;
            }
        }

        // calculations are worked out here, never taken from the browser
        var numberFields = ctx.Def.Fields.Where(x => x.Type == "number")
            .Select(x => x.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var f in ctx.Def.Fields.Where(x => x.Type == "calc"))
        {
            if (hiddenNames.Contains(f.Name, StringComparer.OrdinalIgnoreCase)) { clean[f.Name] = ""; continue; }

            var result = Calc.Evaluate(f.Formula, name =>
            {
                if (clean.TryGetValue(name, out var cv))
                {
                    if (cv is string cs && cs.Length == 0 && numberFields.Contains(name)) return 0m;   // an empty number counts as 0
                    return ToNumber(cv);
                }
                return ToNumber(ctx.Data.GetString(name));
            });
            var places = Math.Clamp(f.Decimals ?? 2, 0, 6);
            clean[f.Name] = result is null ? (object)"" : decimal.Round(result.Value, places, MidpointRounding.AwayFromZero);
        }
        // lists from a data source: the choice must really be in the list, and the columns asked for are saved too
        foreach (var f in ctx.Def.Fields.Where(x => x.Type == "lookup" && x.Lookup != null))
        {
            if (hiddenNames.Contains(f.Name, StringComparer.OrdinalIgnoreCase)) continue;
            var chosen = clean.TryGetValue(f.Name, out var cv) ? cv?.ToString() ?? "" : "";
            if (chosen.Length == 0) continue;                 // nothing chosen (a required list is reported above)
            var label = string.IsNullOrWhiteSpace(f.Label) ? f.Name : f.Label;
            var valueCol = f.Lookup!.ValueColumn.Trim();

            try
            {
                var res = await Lookups.LoadAsync(_conn, f.Lookup, scope, ct);
                var row = res.Rows.FirstOrDefault(r =>
                    r.TryGetValue(valueCol, out var v) && DataBag.Text(v).Trim().Equals(chosen, StringComparison.OrdinalIgnoreCase));
                if (row is null) { errors.Add($"{label}: '{chosen}' is not in the list."); continue; }

                Put(f.Name, DataBag.Text(row[valueCol]).Trim());
                foreach (var c in f.Lookup.Columns.Select(x => x.Trim()).Where(x => x.Length > 0))
                    if (row.TryGetValue(c, out var cell)) Put($"{f.Name}_{c}", DataBag.Text(cell).Trim());
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                errors.Add($"{label}: the list could not be checked. {ex.Message}");
            }
        }

        if (a.Files is { Count: > 0 })
        {
            if (!ctx.Def.AllowUpload)
                errors.Add("This form does not accept attachments.");
            else if (a.Files.Any(x => string.IsNullOrWhiteSpace(x.FileId)))
                errors.Add("Every attachment needs a fileId.");
        }

        if (errors.Count > 0)
            throw new EngineException(400, "Form validation failed.", errors);

        foreach (var (name, value) in clean)
        {
            ctx.Data.Set(name, value);
            ctx.Data.Set($"{ctx.Step.StepKey}.{name}", value);
        }
        ctx.Step.ActionBy = a.By;

        var allFiles = (a.Files ?? new List<FileRef>()).Concat(formFiles).ToList();
        return StepResult.Done(new { values = clean, files = allFiles, hidden = hiddenNames });
    }
}

// ------------------------------------------------------------ Upload
public class UploadHandler : IStepHandler
{
    private readonly TaskMailer _tasks;
    public UploadHandler(TaskMailer tasks) => _tasks = tasks;

    public string Type => StepTypes.Upload;

    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct) =>
        _tasks.StartAssignedAsync(ctx, ct);

    public Task<StepResult> ActAsync(StepContext ctx, StepAction a, CancellationToken ct)
    {
        if (a.Name != "upload")
            throw new EngineException(400, "Use 'upload' for an Upload step.");
        if (a.Files == null || a.Files.Count == 0 || a.Files.Any(f => string.IsNullOrWhiteSpace(f.FileId)))
            throw new EngineException(400, "At least one file (with fileId) is required.");

        ctx.Step.ActionBy = a.By;
        ctx.Data.Set($"{ctx.Step.StepKey}.file", a.Files[0].FileName ?? a.Files[0].FileId);
        return Task.FromResult(StepResult.Done(new { files = a.Files }));
    }
}

// ------------------------------------------------------------ Dispatch + Notify (email)
public abstract class EmailStepHandler : IStepHandler
{
    private readonly NotificationClient _mail;
    private readonly DocumentClient _docs;
    private readonly IConfiguration _cfg;

    protected EmailStepHandler(NotificationClient mail, DocumentClient docs, IConfiguration cfg)
    { _mail = mail; _docs = docs; _cfg = cfg; }

    public abstract string Type { get; }
    protected abstract string DefaultKind { get; }
    protected abstract MailTemplate DefaultTemplate(StepContext ctx);   // used when the step has no message of its own

    private string KindOf(string? style) => style switch
    { "success" => "success", "warning" => "warning", "alert" => "alert", "info" => "info", _ => DefaultKind };

    public async Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var to = ctx.Data.Render(ctx.Def.SendTo)
            .Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        if (to.Count == 0) return StepResult.Fail("SendTo resolved to no recipients.");

        var subject = ctx.Data.Render(string.IsNullOrWhiteSpace(ctx.Def.Subject) ? ctx.Def.Name : ctx.Def.Subject);

        List<MailFile>? files = null;
        if (ctx.Def.AttachFiles)
        {
            try { files = await CollectFilesAsync(ctx, ct); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            { return StepResult.Fail("Could not attach the files: " + ex.Message); }
        }

        MailTemplate tpl;
        if (string.IsNullOrWhiteSpace(ctx.Def.Body))
            tpl = DefaultTemplate(ctx);
        else
            tpl = new MailTemplate { Title = subject, Message = ctx.Data.Render(ctx.Def.Body) };
        tpl.Kind = KindOf(ctx.Def.EmailStyle);

        if (files is { Count: > 0 }) tpl.Note = "Attached: " + string.Join(", ", files.Select(f => f.FileName));
        if (!string.IsNullOrWhiteSpace(ctx.Def.ButtonLabel))
        {
            tpl.ButtonLabel = ctx.Data.Render(ctx.Def.ButtonLabel);
            tpl.ButtonUrl = $"{(_cfg["Web:BaseUrl"] ?? "").TrimEnd('/')}/instances/{ctx.Instance.Id}";
        }

        try { await _mail.SendTemplateAsync(to, subject, tpl, ct, files); }
        catch (Exception ex) when (ex is not OperationCanceledException) { return StepResult.Fail(ex.Message); }

        return StepResult.Done(new { to, subject, attached = files?.Select(f => f.FileName).ToList() });
    }

    private async Task<List<MailFile>> CollectFilesAsync(StepContext ctx, CancellationToken ct)
    {
        var limit = _cfg.GetValue("Attachments:MaxTotalMb", 15) * 1024L * 1024L;
        var only = ctx.Def.AttachFrom.Count > 0 ? ctx.Def.AttachFrom.ToHashSet(StringComparer.OrdinalIgnoreCase) : null;

        var refs = new List<(Guid Id, string Name)>();
        foreach (var s in ctx.Instance.Steps.OrderBy(x => x.OrderNo))
        {
            if (s.Status != StepState.Completed || string.IsNullOrEmpty(s.OutputJson)) continue;
            if (only != null && !only.Contains(s.StepKey)) continue;

            using var doc = JsonDocument.Parse(s.OutputJson);
            if (!doc.RootElement.TryGetProperty("files", out var arr) || arr.ValueKind != JsonValueKind.Array) continue;
            foreach (var f in arr.EnumerateArray())
            {
                var id = f.TryGetProperty("fileId", out var fid) ? fid.GetString() : null;
                var name = f.TryGetProperty("fileName", out var fn) ? fn.GetString() : null;
                if (Guid.TryParse(id, out var g) && !refs.Any(r => r.Id == g)) refs.Add((g, name ?? g.ToString("N")));
            }
        }
        if (refs.Count > 10) throw new InvalidOperationException($"There are {refs.Count} files; at most 10 can be attached.");

        var list = new List<MailFile>();
        long total = 0;
        foreach (var (id, name) in refs)
        {
            var (bytes, type) = await _docs.GetAsync(id, limit, ct);
            total += bytes.LongLength;
            if (total > limit) throw new InvalidOperationException($"The files together are larger than {limit / 1024 / 1024} MB.");
            list.Add(new MailFile(name, type, bytes));
        }
        return list;
    }
}

public class DispatchHandler : EmailStepHandler
{
    public DispatchHandler(NotificationClient mail, DocumentClient docs, IConfiguration cfg) : base(mail, docs, cfg) { }
    public override string Type => StepTypes.Dispatch;
    protected override string DefaultKind => "dispatch";

    protected override MailTemplate DefaultTemplate(StepContext ctx) => new()
    {
        Title = ctx.Instance.Title,
        Intro = "Please find the details of this request below.",
        Details = ctx.Data.All.Where(k => !k.Key.Contains('.'))
            .OrderBy(k => k.Key, StringComparer.OrdinalIgnoreCase)
            .Select(k => new MailDetail(k.Key, DataBag.Text(k.Value))).ToList()
    };
}

public class NotifyHandler : EmailStepHandler
{
    public NotifyHandler(NotificationClient mail, DocumentClient docs, IConfiguration cfg) : base(mail, docs, cfg) { }
    public override string Type => StepTypes.Notify;
    protected override string DefaultKind => "info";

    protected override MailTemplate DefaultTemplate(StepContext ctx) => new()
    {
        Title = ctx.Instance.Title,
        Intro = $"Update on this request: {ctx.Step.StepName}."
    };
}

// ------------------------------------------------------------ DataFetch
public class DataFetchHandler : IStepHandler
{
    private static readonly Regex Literal = new("'(?:[^']|'')*'", RegexOptions.Compiled);
    private static readonly Regex Param = new(@"(?<!:):([A-Za-z_]\w*)", RegexOptions.Compiled);

    private readonly ConnectorClient _conn;
    public DataFetchHandler(ConnectorClient conn) => _conn = conn;

    public string Type => StepTypes.DataFetch;

    public async Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var query = ctx.Def.Query ?? "";

        // :name tokens in the query are filled from the process data as bind parameters
        var names = Param.Matches(Literal.Replace(query, "''"))
            .Select(m => m.Groups[1].Value)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        var ps = new Dictionary<string, JsonElement>();
        foreach (var n in names)
        {
            var v = ctx.Data.Get(n);
            if (v == null) return StepResult.Fail($"No value for :{n} in the process data.");
            ps[n] = v.Value;
        }

        var rawSchema = ctx.Def.Schema?.Trim() ?? "";
        var schema = ctx.Data.Render(rawSchema).Trim();
        if (rawSchema.Length > 0 && schema.Length == 0)
            return StepResult.Fail($"Schema '{rawSchema}' has no value in the process data.");

        QueryOutput res;
        try
        {
            res = await _conn.QueryAsync(ctx.Def.Connection!, query, ps.Count > 0 ? ps : null, 200,
                schema.Length > 0 ? schema : null, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return StepResult.Fail(ex.Message);
        }

        // First row becomes available to later steps as {{column}} and {{stepKey.column}}
        if (res.Rows.Count > 0)
            foreach (var (col, val) in res.Rows[0])
            {
                ctx.Data.SetElement(col, val);
                ctx.Data.SetElement($"{ctx.Step.StepKey}.{col}", val);
            }

        return StepResult.Done(new { count = res.Rows.Count, truncated = res.Truncated, rows = res.Rows.Take(50) });
    }
}

// ------------------------------------------------------------ Link
public class LinkHandler : IStepHandler
{
    public string Type => StepTypes.Link;

    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var missing = new List<string>();
        var url = ctx.Data.RenderUrl((ctx.Def.Url ?? "").Trim(), missing);

        if (missing.Count > 0)
            return Task.FromResult(StepResult.Fail(
                "No value for: " + string.Join(", ", missing.Select(x => "{{" + x + "}}")) +
                ". The link was not created."));

        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            return Task.FromResult(StepResult.Fail("The result is not a valid http or https address."));

        var label = ctx.Data.Render(
            string.IsNullOrWhiteSpace(ctx.Def.LinkLabel) ? ctx.Def.Name : ctx.Def.LinkLabel).Trim();

        ctx.Data.Set($"{ctx.Step.StepKey}.url", url);          // usable later as {{stepKey.url}}
        return Task.FromResult(StepResult.Done(new { url, label }));
    }
}

// ------------------------------------------------------------ Decision (if / else)
public class DecisionHandler : IStepHandler
{
    public string Type => StepTypes.Decision;

    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var (pass, why) = Conditions.Evaluate(ctx.Def.Condition, ctx.Data);
        var result = pass ? "then" : "else";
        ctx.Data.Set($"{ctx.Step.StepKey}.result", result);       // the lane steps read this
        return Task.FromResult(StepResult.Done(new { result, reason = pass ? "The condition is true." : why }));
    }
}

// ------------------------------------------------------------ End (closes the request)
public class EndHandler : IStepHandler
{
    public string Type => StepTypes.End;

    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var outcome = ctx.Def.Outcome is "Rejected" or "Cancelled" ? ctx.Def.Outcome : "Completed";
        var reason = ctx.Data.Render(ctx.Def.Reason).Trim();
        return Task.FromResult(StepResult.End(outcome, new { ended = true, outcome, reason }));
    }
}

// ------------------------------------------------------------ Parallel (all paths start together)
public class ParallelHandler : IStepHandler
{
    public string Type => StepTypes.Parallel;

    public Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct) =>
        Task.FromResult(StepResult.Done(new { lanes = ctx.Def.Lanes.Select(l => l.Name).ToList() }));
}

// ------------------------------------------------------------ Serial (the next number of a running series)
public class SerialHandler : IStepHandler
{
    private readonly DbContextOptions<EngineDb> _db;
    private readonly IConfiguration _cfg;
    public SerialHandler(DbContextOptions<EngineDb> db, IConfiguration cfg) { _db = db; _cfg = cfg; }

    public string Type => StepTypes.Serial;

    public async Task<StepResult> StartAsync(StepContext ctx, CancellationToken ct)
    {
        var d = ctx.Def;
        var field = string.IsNullOrWhiteSpace(d.SerialField) ? "serial" : d.SerialField.Trim();

        // never take a second number for the same request (a retry of this step, or a restart)
        var existing = ctx.Data.GetString(field);
        if (!string.IsNullOrEmpty(existing)) return StepResult.Done(new { serial = existing, reused = true });

        // the dates are worked out in the server's time zone, so the year changes at local midnight
        var now = DisplayClock.Now(_cfg);
        var fiscal = d.FiscalStartMonth ?? 4;
        var prefix = Serials.Fill(d.Prefix, now, fiscal);
        var suffix = Serials.Fill(d.Suffix, now, fiscal);
        var digits = d.Digits ?? 5;
        var first = d.StartAt ?? 1;

        // one counter for each process and each filled-in prefix and suffix, so {yyyy} or {MM} restarts the series by itself
        var scope = $"{ctx.Instance.ProcessKey}|{prefix}|{suffix}";
        long value;
        try { value = await Serials.NextAsync(_db, scope, first, ct); }
        catch (Exception ex) when (ex is not OperationCanceledException) { return StepResult.Fail(ex.Message); }

        var number = Serials.Format(prefix, suffix, value, digits);
        ctx.Data.Set(field, number);
        ctx.Data.Set($"{ctx.Step.StepKey}.{field}", number);
        if (d.SetTitle) ctx.Instance.Title = number.Length > 300 ? number[..300] : number;

        return StepResult.Done(new { serial = number, number = value });
    }
}