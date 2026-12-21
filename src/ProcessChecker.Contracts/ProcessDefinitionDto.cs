namespace ProcessChecker.Contracts;

public static class StepTypes
{
    public const string Approval = "Approval";
    public const string Form = "Form";
    public const string Dispatch = "Dispatch";
    public const string Upload = "Upload";
    public const string DataFetch = "DataFetch";
    public const string Notify = "Notify";
    public const string Link = "Link";       // legacy, not offered in the designer
    public const string Decision = "Decision";   // if / else with two paths
    public const string End = "End";        // closes the request on this path
    public const string Parallel = "Parallel";   // several paths at the same time
    public const string Serial = "Serial";   // takes the next number of a running series

    // every type must be listed here, otherwise a process using it is rejected on import
    public static readonly string[] All =
        { Approval, Form, Dispatch, Upload, DataFetch, Notify, Link, Decision, End, Parallel, Serial };
}

public static class FieldTypes
{
    public static readonly string[] All =
    { "text", "textarea", "number", "calc", "date", "daterange", "time",
          "select", "lookup", "cascade", "radio", "checklist", "checkbox", "file", "heading" };
}
public class LevelDefinition
{
    public string Name { get; set; } = "";     // saved as {{name}}, e.g. country
    public string Label { get; set; } = "";    // shown above the dropdown, e.g. Country
}

public class TreeNode
{
    public string Name { get; set; } = "";
    public List<TreeNode> Children { get; set; } = new();
}

public static class TriggerTypes
{
    public const string Manual = "Manual";
    public const string DatabasePoll = "DatabasePoll";
}

public class ProcessDefinitionDto
{
    public string Key { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Description { get; set; }
    public TriggerDefinition Trigger { get; set; } = new();
    public List<StepDefinition> Steps { get; set; } = new();
    public List<LinkDefinition> Links { get; set; } = new();
    public List<string> Observers { get; set; } = new();
    public List<string> Requesters { get; set; } = new();
    public List<NotifyRule> Notifications { get; set; } = new();
    public List<string> Departments { get; set; } = new();
    public string? DepartmentField { get; set; }
    public List<string> StartableBy { get; set; } = new();   // emails, user names or group:name. Empty = everyone may start it
}

public class TriggerDefinition
{
    public string Type { get; set; } = TriggerTypes.Manual;
    public string? Connection { get; set; }
    public string? Schema { get; set; }
    public string? Query { get; set; }
    public string? KeyColumn { get; set; }
    public int EveryMinutes { get; set; } = 5;
}

public class StepDefinition
{
    public string Key { get; set; } = "";
    public string Name { get; set; } = "";
    public string Type { get; set; } = "";

    // Approval
    public List<string> Approvers { get; set; } = new();
    public bool RequireAll { get; set; }

    // Form / Upload
    public List<FieldDefinition> Fields { get; set; } = new();
    public bool AllowUpload { get; set; }
    public List<string> Assignees { get; set; } = new();

    // Dispatch / Notify
    public string? SendTo { get; set; }
    public string? Subject { get; set; }
    public string? Body { get; set; }
    public bool AttachFiles { get; set; }
    public List<string> AttachFrom { get; set; } = new();

    // DataFetch
    public string? Connection { get; set; }
    public string? Schema { get; set; }
    public string? Query { get; set; }

    // Link (legacy)
    public string? Url { get; set; }
    public string? LinkLabel { get; set; }

    // conditions, paths and ending
    public RunIfDefinition? RunIf { get; set; }          // run this step only if...
    public RunIfDefinition? Condition { get; set; }      // Decision: the "if"
    public BranchDefinition? Branch { get; set; }        // set when the step sits in a path of a block
    public List<LaneDefinition> Lanes { get; set; } = new();   // Parallel: its paths
    public string? Outcome { get; set; }                 // End: Completed | Rejected | Cancelled
    public string? Reason { get; set; }

    // deadline, reminders, escalation
    public int? DueHours { get; set; }
    public int? RemindEveryHours { get; set; }
    public EscalationDefinition? Escalation { get; set; }
    public string? EmailStyle { get; set; }     // info | success | warning | alert
    public string? ButtonLabel { get; set; }    // e.g. "Open the request"; empty = no button
    public List<DeptApprovers> ByDepartment { get; set; } = new();   // Approval: approvers chosen by department
    public string? DepartmentField { get; set; }                      // the data field that holds the department

    public string? Prefix { get; set; }         // Serial: text before the number, e.g. TRV-{yyyy}-
    public string? Suffix { get; set; }         // Serial: text after the number
    public int? Digits { get; set; }            // Serial: the number is padded with zeros to this length (1 to 12)
    public long? StartAt { get; set; }          // Serial: the first number (default 1)
    public string? SerialField { get; set; }    // Serial: the name under which it is saved (default serial)
    public bool SetTitle { get; set; }          // Serial: use the number as the request title
    public int? FiscalStartMonth { get; set; }   // Serial: month the financial year starts in, 1 to 12 (default 4)
}

public class FieldDefinition
{
    public string Name { get; set; } = "";
    public string Label { get; set; } = "";
    public string Type { get; set; } = "text";
    public bool Required { get; set; }
    public List<string> Options { get; set; } = new();
    public string? Width { get; set; }          // full | half
    public string? Help { get; set; }           // small text under the field
    public string? Placeholder { get; set; }    // hint inside the box
    public string? Formula { get; set; }    // calc: e.g. quantity * price
    public int? Decimals { get; set; }      // calc: places shown and saved (default 2)
    public string? Prefix { get; set; }     // calc: e.g. Rs
    public string? Suffix { get; set; }     // calc: e.g. per day
    public RunIfDefinition? ShowIf { get; set; }   // show this field (or section) only when these conditions hold
    public LookupDefinition? Lookup { get; set; }
    public List<string>? DependsOn { get; set; }   // lookup: the earlier fields its choices depend on (filled in by the server, never saved)
    public List<LevelDefinition> Levels { get; set; } = new();   // cascade: the dropdowns, in order
    public List<TreeNode> Tree { get; set; } = new();            // cascade: the choices
    public TreeSourceDefinition? TreeSource { get; set; }   // cascade: choices come from a database instead of being typed
    public bool RemoteTree { get; set; }                    // output only: the browser must fetch the choices from the server
    public string? Accept { get; set; }       // file: allowed types, e.g. ".pdf,.jpg" (empty = the standard list)
    public int? MaxFiles { get; set; }        // file: how many files (1 to 10, default 1)
    public int? MaxSizeMb { get; set; }       // file: size limit per file (1 to 50, default 20)

}

public class TreeSourceDefinition
{
    public string Connection { get; set; } = "";
    public string? Schema { get; set; }
    public string Query { get; set; } = "";                 // one row per combination
    public List<string> Columns { get; set; } = new();      // the column that feeds each level, in order
}

public class LookupDefinition
{
    public string Connection { get; set; } = "";
    public string? Schema { get; set; }
    public string Query { get; set; } = "";             // gives the choices, e.g. SELECT NAME, EMAIL FROM SUPPLIERS WHERE ACTIVE = 1
    public string ValueColumn { get; set; } = "";       // what is saved as the choice
    public string? LabelColumn { get; set; }            // what the person sees (default: the value)
    public List<string> Columns { get; set; } = new();  // columns of the chosen row that are saved as <field>_<COLUMN>
}

public class DeptApprovers
{
    public string Department { get; set; } = "";
    public List<string> Approvers { get; set; } = new();
    public bool Skip { get; set; }               // no approval is needed at this level for this department
}

public class LinkDefinition
{
    public string Label { get; set; } = "";
    public string Url { get; set; } = "";
}

public class ConditionDefinition
{
    public string Field { get; set; } = "";
    public string Op { get; set; } = "eq";      // eq ne gt gte lt lte contains notcontains in notin empty notempty
    public string? Value { get; set; }
}

public class RunIfDefinition
{
    public string Match { get; set; } = "all";  // all | any
    public List<ConditionDefinition> Conditions { get; set; } = new();
}

public class BranchDefinition
{
    public string Of { get; set; } = "";        // key of the Decision or Parallel step
    public string Path { get; set; } = "then";  // then | else, or the id of a parallel path
}

public class LaneDefinition
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
}

public class NotifyRule
{
    public string On { get; set; } = "";        // fileUploaded | requestEnded
    public bool ToRequester { get; set; }
    public bool ToStarter { get; set; }
    public List<string> To { get; set; } = new();
    public string? Message { get; set; }
}

public class EscalationDefinition
{
    public int AfterHours { get; set; }
    public string Action { get; set; } = "forward";   // forward | reject | notify
    public List<string> To { get; set; } = new();
    public string? Message { get; set; }
}