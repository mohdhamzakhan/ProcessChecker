using System.Text.Json;
using ProcessChecker.Contracts;

namespace EngineService;

public static class Mapper
{
    private static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web);

    public static InstanceSummary ToSummary(ProcessInstance i)
    {
        var steps = i.Steps.OrderBy(s => s.OrderNo).ToList();
        var live = steps.Where(s => s.Status is StepState.InProgress or StepState.Failed).ToList();
        var name = live.Count == 0 ? null : live.Count == 1 ? live[0].StepName : $"{live[0].StepName} (+{live.Count - 1})";
        var due = live.Where(s => s.Status == StepState.InProgress).Select(s => s.DueAt).Min();

        return new InstanceSummary(
            i.Id, i.ProcessKey, i.ProcessName, i.ProcessVersion, i.Title, i.Status,
            i.StartedBy, i.CreatedAt, i.CompletedAt,
            steps.Count, steps.Count(s => s.Status is StepState.Completed or StepState.Skipped), name, due);
    }

    private static FieldDefinition PublicField(FieldDefinition f) =>
    f.Lookup is null ? f : new FieldDefinition
    {
        Name = f.Name,
        Label = f.Label,
        Type = f.Type,
        Required = f.Required,
        Width = f.Width,
        Help = f.Help,
        Placeholder = f.Placeholder,
        ShowIf = f.ShowIf
    };

    public static InstanceDetail ToDetail(ProcessInstance i)
    {
        var def = JsonSerializer.Deserialize<ProcessDefinitionDto>(i.DefinitionJson, J)!;

        var steps = i.Steps.OrderBy(s => s.OrderNo).Select(s =>
        {
            var sd = def.Steps.FirstOrDefault(x => x.Key == s.StepKey);
            var isForm = s.StepType == StepTypes.Form;
            var assigned = TaskMailer.Split(s.Assignees);

            return new StepView(
                s.Id, s.StepKey, s.StepName, s.StepType, s.OrderNo, s.Status,
                s.ActionBy, s.StartedAt, s.CompletedAt, s.Error,
                ParseElement(s.OutputJson),
                isForm && sd != null ? PublicFields(sd.Fields) : null,
                isForm ? sd?.AllowUpload : null,
                s.Approvals.Count == 0
                    ? null
                    : s.Approvals.Select(a => new ApprovalView(a.Approver, a.Decision, a.Note, a.DecidedAt, a.DecidedBy)).ToList(),
                assigned.Count == 0 ? null : assigned,
                s.DueAt,
                s.EscalatedAt);
        }).ToList();

        var data = DataBag.FromJson(i.DataJson).All.ToDictionary(k => k.Key, k => k.Value);
        return new InstanceDetail(ToSummary(i), data, steps, TaskMailer.Split(i.Observers), TaskMailer.Split(i.Requester));
    }
    private static List<FieldDefinition> PublicFields(List<FieldDefinition> all) =>
     all.Select((f, i) => PublicField(f, all.Take(i).Select(x => x.Name).ToList())).ToList();

    private static FieldDefinition PublicField(FieldDefinition f, List<string> above)
    {
        // dependent dropdowns from a database: send the levels, not the data source or the query
        if (f.Type == "cascade" && f.TreeSource != null)
            return new FieldDefinition
            {
                Name = f.Name,
                Label = f.Label,
                Type = f.Type,
                Required = f.Required,
                Width = f.Width,
                Help = f.Help,
                Placeholder = f.Placeholder,
                ShowIf = f.ShowIf,
                Levels = f.Levels,
                RemoteTree = true
            };

        if (f.Lookup is null) return f;
        return new FieldDefinition
        {
            Name = f.Name,
            Label = f.Label,
            Type = f.Type,
            Required = f.Required,
            Width = f.Width,
            Help = f.Help,
            Placeholder = f.Placeholder,
            ShowIf = f.ShowIf,
            DependsOn = Lookups.ParamNames(f.Lookup.Query)
                .Where(n => above.Contains(n, StringComparer.OrdinalIgnoreCase)).ToList()
        };
    }
    private static JsonElement? ParseElement(string? json) =>
        string.IsNullOrWhiteSpace(json) ? null : JsonSerializer.Deserialize<JsonElement>(json);
}