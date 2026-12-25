using Microsoft.EntityFrameworkCore;
using ProcessChecker.Contracts;
using System.Text.Json;
using static EngineService.Access;

namespace EngineService;

public class WorkflowEngine
{
    private static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web);

    private readonly EngineDb _db;
    private readonly DefinitionClient _defs;
    private readonly Dictionary<string, IStepHandler> _handlers;
    private readonly TaskMailer _tasks;
    private readonly EventMailer _events;
    private readonly AwayService _away;
    private readonly ILogger<WorkflowEngine> _log;

    public WorkflowEngine(EngineDb db, DefinitionClient defs, IEnumerable<IStepHandler> handlers,
         TaskMailer tasks, EventMailer events, AwayService away, ILogger<WorkflowEngine> log)
    {
        _db = db; _defs = defs; _tasks = tasks; _events = events; _away = away; _log = log;
        _handlers = handlers.ToDictionary(h => h.Type);
    }

    // ---------------------------------------------------------------- start
    public async Task<ProcessInstance> StartAsync(StartRequest req, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(req.ProcessKey))
            throw new EngineException(400, "processKey is required.");

        var info = await _defs.GetLatestAsync(req.ProcessKey, ct)
                   ?? throw new EngineException(404, $"Process '{req.ProcessKey}' was not found.");

        return await StartAsync(info, DataBag.FromDictionary(req.Data), req.StartedBy, req.Title, null, ct);
    }

    public async Task<ProcessInstance> StartAsync(
        DefinitionInfo info, DataBag data, string? startedBy, string? title,
        string? sourceKey, CancellationToken ct)
    {
        if (!info.IsActive)
            throw new EngineException(409, $"Process '{info.Key}' is disabled.");

        var def = info.Definition;
        var finalTitle = string.IsNullOrWhiteSpace(title)
            ? $"{info.Name} {DateTime.Now:yyyy-MM-dd HH:mm}"
            : title.Trim();
        if (finalTitle.Length > 300) finalTitle = finalTitle[..300];

        var inst = new ProcessInstance
        {
            ProcessKey = info.Key,
            ProcessName = info.Name,
            ProcessVersion = info.Version,
            Title = finalTitle,
            StartedBy = startedBy,
            SourceKey = sourceKey,
            DefinitionJson = JsonSerializer.Serialize(def, J),
            DataJson = data.ToJson()
        };

        var observers = TaskMailer.Parse(def.Observers.Select(o => data.Render(o)));
        inst.Observers = TaskMailer.Join(observers);

        var order = 0;
        foreach (var s in def.Steps)
            inst.Steps.Add(new StepInstance { StepKey = s.Key, StepName = s.Name, StepType = s.Type, OrderNo = order++ });

        _db.Instances.Add(inst);
        if (sourceKey != null)
            _db.TriggerSeenRows.Add(new TriggerSeen { ProcessKey = info.Key, SourceKey = sourceKey, InstanceId = inst.Id });
        await SyncParticipantsAsync(inst, ct);
        await _db.SaveChangesAsync(ct);

        await AdvanceAsync(inst, def, data, ct);
        await _tasks.NotifyObserversAsync(inst, observers, startedBy, ct);
        await AfterAsync(inst, ct);
        return inst;
    }

    // ---------------------------------------------------------------- act
    public async Task ActAsync(Guid id, string stepKey, StepAction action, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        if (inst.Status != InstanceStatus.Running)
            throw new EngineException(409, $"This request is {inst.Status} and cannot be changed.");

        var step = inst.Steps.FirstOrDefault(s => s.StepKey == stepKey)
                   ?? throw new EngineException(404, $"Step '{stepKey}' was not found.");
        if (step.Status != StepState.InProgress)
            throw new EngineException(409, "This step is not waiting for input.");

        if (step.StepType is StepTypes.Form or StepTypes.Upload)
        {
            var assigned = TaskMailer.Split(step.Assignees);
            if (assigned.Count > 0 && !action.IsAdmin)
            {
                // the caller's email, user name and groups
                var who = action.Who ?? new[] { (action.By ?? "").Trim().ToLowerInvariant() };
                if (!assigned.Any(a => GroupRules.Matches(a, who)))
                    throw new EngineException(403, "This task is assigned to other people.");
            }
        }

        var def = ReadDefinition(inst);
        var sd = def.Steps.First(s => s.Key == stepKey);
        var data = DataBag.FromJson(inst.DataJson);

        var result = await Handler(sd.Type).ActAsync(NewContext(inst, step, sd, data), action, ct);
        Apply(inst, step, result);
        await AdvanceAsync(inst, def, data, ct);

        if (action.Files is { Count: > 0 })
            await _events.FileUploadedAsync(inst, step.StepName, action.Files, action.By, ct);
        await AfterAsync(inst, ct);
    }

    public async Task RetryAsync(Guid id, string stepKey, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        var step = inst.Steps.FirstOrDefault(s => s.StepKey == stepKey)
                   ?? throw new EngineException(404, $"Step '{stepKey}' was not found.");
        if (step.Status != StepState.Failed)
            throw new EngineException(409, "Only failed steps can be retried.");

        step.Status = StepState.Pending;
        step.Error = null;
        inst.Status = InstanceStatus.Running;

        await AdvanceAsync(inst, ReadDefinition(inst), DataBag.FromJson(inst.DataJson), ct);
        await AfterAsync(inst, ct);
    }

    public async Task CancelAsync(Guid id, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        if (inst.Status is not (InstanceStatus.Running or InstanceStatus.Failed))
            throw new EngineException(409, $"A {inst.Status} request cannot be cancelled.");

        inst.Status = InstanceStatus.Cancelled;
        inst.CompletedAt = DateTime.Now;
        SkipOpen(inst, null, "the request was cancelled");
        await SaveAsync(inst, ct);
        await AfterAsync(inst, ct);
    }

    public async Task ReassignAsync(Guid id, string stepKey, IEnumerable<string> raw, string? by, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        if (inst.Status != InstanceStatus.Running)
            throw new EngineException(409, $"This request is {inst.Status} and cannot be changed.");

        var step = inst.Steps.FirstOrDefault(s => s.StepKey == stepKey)
                   ?? throw new EngineException(404, $"Step '{stepKey}' was not found.");
        if (step.Status != StepState.InProgress)
            throw new EngineException(409, "Only a step that is waiting can be assigned.");

        var list = TaskMailer.Parse(raw);
        if (list.Count == 0)
            throw new EngineException(400, "Choose at least one person (a valid email address).");

        switch (step.StepType)
        {
            case StepTypes.Approval:
                {
                    var fresh = list.Where(x => !step.Approvals.Any(p => p.Approver == x && p.Decision != null)).ToList();
                    if (fresh.Count == 0)
                        throw new EngineException(400, "Everyone you listed has already decided on this step.");

                    foreach (var old in step.Approvals.Where(a => a.Decision == null).ToList())
                        _db.Approvals.Remove(old);
                    foreach (var a in fresh)
                        step.Approvals.Add(new StepApproval { StepInstanceId = step.Id, Approver = a });
                    break;
                }

            case StepTypes.Form:
            case StepTypes.Upload:
                step.Assignees = TaskMailer.Join(list);
                break;

            default:
                throw new EngineException(400, "This kind of step has nobody to assign.");
        }

        await SaveAsync(inst, ct);
        await _tasks.NotifyAsync(inst, step, list, by, ct);     // after the change is saved
    }

    public async Task DelegateAsync(Guid id, string stepKey, string? to, string by, IReadOnlyList<string> who, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        if (inst.Status != InstanceStatus.Running)
            throw new EngineException(409, $"This request is {inst.Status} and cannot be changed.");

        var step = inst.Steps.FirstOrDefault(s => s.StepKey == stepKey)
                   ?? throw new EngineException(404, $"Step '{stepKey}' was not found.");
        if (step.Status != StepState.InProgress)
            throw new EngineException(409, "Only a step that is waiting can be handed over.");

        var target = TaskMailer.Parse(new[] { to }).FirstOrDefault()
                     ?? throw new EngineException(400, "Choose a person: a valid email address or a group.");
        if (who.Contains(target))
            throw new EngineException(400, "You cannot hand a task over to yourself.");

        var direct = who.Where(w => !w.StartsWith("group:")).ToHashSet();
        var now = DateTime.Now;

        switch (step.StepType)
        {
            case StepTypes.Approval:
                {
                    var mine = step.Approvals.Where(a => a.Decision == null && direct.Contains(a.Approver)).ToList();
                    var viaGroup = step.Approvals.Any(a => a.Decision == null && GroupRules.Matches(a.Approver, who));
                    if (mine.Count == 0 && !viaGroup)
                        throw new EngineException(403, "This task is not yours to hand over.");

                    foreach (var m in mine) { m.Decision = "Delegated"; m.DecidedAt = now; m.Note = $"Handed over to {target}"; }
                    if (!step.Approvals.Any(a => a.Decision == null && a.Approver == target))
                        step.Approvals.Add(new StepApproval { StepInstanceId = step.Id, Approver = target });
                    break;
                }
            case StepTypes.Form:
            case StepTypes.Upload:
                {
                    var assigned = TaskMailer.Split(step.Assignees);
                    if (!assigned.Any(a => GroupRules.Matches(a, who)))
                        throw new EngineException(403, "This task is not yours to hand over.");

                    var next = assigned.Where(a => !direct.Contains(a)).ToList();   // your own entry goes
                    if (!next.Contains(target)) next.Add(target);
                    step.Assignees = TaskMailer.Join(next);
                    break;
                }
            default:
                throw new EngineException(400, "This kind of step cannot be handed over.");
        }

        await SaveAsync(inst, ct);
        await _tasks.NotifyAsync(inst, step, new[] { target }, by, ct);
    }

    // ---------------------------------------------------------------- core loop
    private async Task AdvanceAsync(ProcessInstance inst, ProcessDefinitionDto def, DataBag data, CancellationToken ct)
    {
        var graph = new Graph(def);

        for (var guard = 0; inst.Status == InstanceStatus.Running && guard < 2000; guard++)
        {
            var sd = graph.NextReady(inst);
            if (sd == null) break;
            var step = inst.Steps.First(s => s.StepKey == sd.Key);

            var why = BranchBlocked(sd, def, data, inst);
            if (why == null)
            {
                var check = Conditions.Evaluate(sd.RunIf, data);
                if (!check.Pass) why = check.Why;
            }
            if (why != null)
            {
                step.Status = StepState.Skipped;
                step.StartedAt = step.CompletedAt = DateTime.Now;
                step.OutputJson = JsonSerializer.Serialize(new { skipped = true, reason = why }, J);
                continue;
            }

            step.Status = StepState.InProgress;
            step.StartedAt = DateTime.Now;

            StepResult result;
            try { result = await Handler(sd.Type).StartAsync(NewContext(inst, step, sd, data), ct); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _log.LogError(ex, "Step {Step} of {Id} crashed", step.StepKey, inst.Id);
                result = StepResult.Fail(ex.Message);
            }

            Apply(inst, step, result);

            if (result.Outcome == StepOutcome.Waiting)
            {
                // deadline and reminders start counting now; other paths of a Parallel block may start too
                if (sd.DueHours is > 0) step.DueAt = step.StartedAt!.Value.AddHours(sd.DueHours.Value);
                step.RemindHours = sd.RemindEveryHours is > 0 ? sd.RemindEveryHours : null;
                step.EscalatedAt = null;
                step.EscalateAt = step.DueAt != null && sd.Escalation is { } esc
                                  && esc.Action is "forward" or "reject" or "notify"
                    ? step.DueAt.Value.AddHours(Math.Max(0, esc.AfterHours))
                    : null;
                continue;
            }
            if (result.Outcome is not (StepOutcome.Completed or StepOutcome.Skipped)) break;     // failed, rejected or ended
        }

        if (inst.Status == InstanceStatus.Running && inst.Steps.All(s => Graph.Terminal(s.Status)))
        {
            inst.Status = InstanceStatus.Completed;
            inst.CompletedAt = DateTime.Now;
        }

        inst.DataJson = data.ToJson();
        inst.Requester = Requesters.Resolve(def, data) ?? inst.Requester;
        await SaveAsync(inst, ct);
    }

    /// Runs the escalation of one waiting step once its time has come. False when there was nothing to do.
    public async Task<bool> EscalateAsync(Guid instanceId, string stepKey, CancellationToken ct)
    {
        var inst = await LoadAsync(instanceId, ct);
        var step = inst.Steps.FirstOrDefault(s => s.StepKey == stepKey);
        var now = DateTime.Now;
        if (step is null || inst.Status != InstanceStatus.Running || step.Status != StepState.InProgress
            || step.EscalatedAt != null || step.EscalateAt == null || step.EscalateAt > now)
            return false;

        var esc = ReadDefinition(inst).Steps.FirstOrDefault(s => s.Key == stepKey)?.Escalation;
        step.EscalatedAt = now;                          // only once, even if the email below fails
        if (esc is null) { await SaveAsync(inst, ct); return false; }

        var data = DataBag.FromJson(inst.DataJson);
        var isApproval = step.StepType == StepTypes.Approval;
        var originals = isApproval
            ? step.Approvals.Where(a => a.Decision == null).Select(a => a.Approver).ToList()
            : TaskMailer.Split(step.Assignees);

        var (targets, _) = await _away.ApplyAsync(TaskMailer.Parse(esc.To.Select(t => data.Render(t))), inst.ProcessKey, stepKey, ct);
        var action = esc.Action;

        if (action == "forward")
        {
            // a person already on the step is not added again; if nobody new is left it becomes a notice
            var fresh = isApproval
                ? targets.Where(t => !step.Approvals.Any(a => a.Approver == t)).ToList()
                : targets.Where(t => !originals.Contains(t)).ToList();

            if (fresh.Count == 0) action = "notify";
            else
            {
                targets = fresh;
                if (isApproval)
                {
                    foreach (var a in step.Approvals.Where(a => a.Decision == null).ToList())
                    {
                        a.Decision = "Escalated";
                        a.DecidedAt = now;
                        a.Note = "Escalated to " + string.Join(", ", fresh);
                    }
                    foreach (var t in fresh)
                        step.Approvals.Add(new StepApproval { StepInstanceId = step.Id, Approver = t });
                }
                else step.Assignees = TaskMailer.Join(fresh);
            }
        }
        else if (action == "reject")
        {
            foreach (var a in step.Approvals.Where(a => a.Decision == null).ToList())
            {
                a.Decision = "Expired";
                a.DecidedAt = now;
                a.Note = "No answer by the deadline";
            }
            step.ActionBy = "system:escalation";
            var reason = string.IsNullOrWhiteSpace(esc.Message)
                ? "No answer by the deadline, so the request was rejected automatically."
                : data.Render(esc.Message);
            data.Set($"{step.StepKey}.decision", "Expired");
            inst.DataJson = data.ToJson();
            Apply(inst, step, StepResult.Reject(new { escalated = true, action = "reject", reason }));
        }
        // "notify": nothing changes on the step

        await SaveAsync(inst, ct);

        var extra = string.IsNullOrWhiteSpace(esc.Message) ? null : data.Render(esc.Message);
        await _tasks.SendEscalationAsync(inst, step, action, targets, originals, extra, ct);
        if (action == "reject") await AfterAsync(inst, ct);
        return true;
    }

    /// null = the step may run. Otherwise why it is skipped: a path that was not taken, or a skipped block.
    private static string? BranchBlocked(StepDefinition sd, ProcessDefinitionDto def, DataBag data, ProcessInstance inst)
    {
        var cur = sd;
        for (var guard = 0; cur.Branch != null && guard < 20; guard++)
        {
            var owner = def.Steps.FirstOrDefault(s => s.Key == cur.Branch.Of);
            if (owner == null) return $"its block '{cur.Branch.Of}' no longer exists";

            if (inst.Steps.FirstOrDefault(s => s.StepKey == owner.Key)?.Status == StepState.Skipped)
                return $"the block '{owner.Name}' was skipped";

            if (owner.Type == StepTypes.Decision)
            {
                var result = data.GetString($"{owner.Key}.result");
                if (string.IsNullOrEmpty(result)) return $"the decision '{owner.Name}' was not reached";
                if (!string.Equals(result, cur.Branch.Path, StringComparison.OrdinalIgnoreCase))
                    return $"the decision '{owner.Name}' went the {(result == "then" ? "If true" : "Else")} way";
            }
            cur = owner;
        }
        return null;
    }

    private Task AfterAsync(ProcessInstance inst, CancellationToken ct) =>
        inst.Status is InstanceStatus.Completed or InstanceStatus.Rejected or InstanceStatus.Cancelled
            ? _events.EndedAsync(inst, ct)
            : Task.CompletedTask;
    /// Works out the requester again for every request of a process, using the latest saved settings.
    public async Task<int> ResolveRequestersAsync(ProcessDefinitionDto def, string processKey, CancellationToken ct)
    {
        var list = await _db.Instances.Include(i => i.Steps).ThenInclude(s => s.Approvals)
            .Where(i => i.ProcessKey == processKey).ToListAsync(ct);
        var n = 0;
        foreach (var inst in list)
        {
            var req = Requesters.Resolve(def, DataBag.FromJson(inst.DataJson));
            if (req == null || req == inst.Requester) continue;
            inst.Requester = req;
            n++;
            await SyncParticipantsAsync(inst, ct);
        }
        await _db.SaveChangesAsync(ct);
        return n;
    }

    private static void Apply(ProcessInstance inst, StepInstance step, StepResult r)
    {
        var now = DateTime.Now;
        if (r.Output != null) step.OutputJson = JsonSerializer.Serialize(r.Output, J);

        switch (r.Outcome)
        {
            case StepOutcome.Completed:
                step.Status = StepState.Completed;
                step.Error = null;
                step.CompletedAt = now;
                break;

            case StepOutcome.Rejected:
                step.Status = StepState.Rejected;
                step.CompletedAt = now;
                inst.Status = InstanceStatus.Rejected;
                inst.CompletedAt = now;
                SkipOpen(inst, step, $"the request was rejected at \"{step.StepName}\"");
                break;

            case StepOutcome.Failed:
                step.Status = StepState.Failed;
                step.Error = r.Error is { Length: > 1000 } ? r.Error[..1000] : r.Error;
                inst.Status = InstanceStatus.Failed;
                break;

            case StepOutcome.Skipped:
                step.Status = StepState.Skipped;
                step.Error = null;
                step.CompletedAt = now;
                break;

            case StepOutcome.Ended:
                {
                    step.Status = StepState.Completed;
                    step.Error = null;
                    step.CompletedAt = now;
                    inst.Status = r.EndStatus is InstanceStatus.Rejected or InstanceStatus.Cancelled
                        ? r.EndStatus : InstanceStatus.Completed;
                    inst.CompletedAt = now;

                    var why = $"the request ended at \"{step.StepName}\"";
                    foreach (var rest in inst.Steps.Where(x => x != step
                                 && (x.Status == StepState.Pending || x.Status == StepState.InProgress)))
                    {
                        rest.Status = StepState.Skipped;
                        rest.StartedAt ??= now;
                        rest.CompletedAt = now;
                        rest.OutputJson = JsonSerializer.Serialize(new { skipped = true, reason = why }, J);
                    }
                    break;
                }
        }
    }

    // ---------------------------------------------------------------- helpers
    private IStepHandler Handler(string type) =>
        _handlers.TryGetValue(type, out var h)
            ? h
            : throw new EngineException(500, $"No handler is registered for step type '{type}'.");

    private static StepContext NewContext(ProcessInstance i, StepInstance s, StepDefinition d, DataBag data) =>
        new() { Instance = i, Step = s, Def = d, Data = data };

    private static ProcessDefinitionDto ReadDefinition(ProcessInstance i) =>
        JsonSerializer.Deserialize<ProcessDefinitionDto>(i.DefinitionJson, J)!;

    private async Task<ProcessInstance> LoadAsync(Guid id, CancellationToken ct) =>
        await _db.Instances.Include(i => i.Steps).ThenInclude(s => s.Approvals)
            .FirstOrDefaultAsync(i => i.Id == id, ct)
        ?? throw new EngineException(404, "Request not found.");

    private async Task SaveAsync(ProcessInstance inst, CancellationToken ct)
    {
        inst.RowVer++;
        try
        {
            await SyncParticipantsAsync(inst, ct);
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw new EngineException(409, "Someone else just changed this request. Reload and try again.");
        }
    }

    /// Adds a row for everyone who now takes part in the request (never removes: past assignees keep access).
    private async Task SyncParticipantsAsync(ProcessInstance inst, CancellationToken ct)
    {
        var rows = await _db.Participants.Where(p => p.InstanceId == inst.Id)
            .Select(p => new { p.Email, p.Role }).ToListAsync(ct);
        var have = rows.Select(r => r.Email + "|" + r.Role).ToHashSet();

        foreach (var (email, role) in ParticipantRules.Wanted(inst).Distinct())
            if (have.Add(email + "|" + role))
                _db.Participants.Add(new Participant { InstanceId = inst.Id, Email = email, Role = role });
    }

    public async Task SetObserversAsync(Guid id, IEnumerable<string> raw, string? by, CancellationToken ct)
    {
        var inst = await LoadAsync(id, ct);
        var list = TaskMailer.Parse(raw);
        var added = list.Except(TaskMailer.Split(inst.Observers)).ToList();
        inst.Observers = TaskMailer.Join(list);

        var current = await _db.Participants
            .Where(p => p.InstanceId == id && p.Role == PartRole.Observer).ToListAsync(ct);
        _db.Participants.RemoveRange(current.Where(p => !list.Contains(p.Email)));

        await SaveAsync(inst, ct);
        await _tasks.NotifyObserversAsync(inst, added, by, ct);
    }
    private static void SkipOpen(ProcessInstance inst, StepInstance? except, string why)
    {
        var now = DateTime.Now;
        foreach (var rest in inst.Steps.Where(x => x != except
                     && (x.Status == StepState.Pending || x.Status == StepState.InProgress)))
        {
            rest.Status = StepState.Skipped;
            rest.StartedAt ??= now;
            rest.CompletedAt = now;
            rest.OutputJson = JsonSerializer.Serialize(new { skipped = true, reason = why }, J);
        }
    }
}