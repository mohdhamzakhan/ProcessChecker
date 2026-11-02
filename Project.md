# ProcessChecker

A configurable business-process engine. A process (for example Domestic Travel Approval) is designed in a visual designer, not written in code. The engine runs any process: forms, approvals, if/else decisions, parallel paths, supplier emails, uploaded confirmations and links to documents on other servers. Requests are started by a person or automatically when new rows appear in a database.

Repository: https://github.com/mohdhamzakhan/ProcessChecker (branch `master`)

---

## 1. The big picture

| Part | Port | Role (restaurant comparison) |
|---|---|---|
| Web app (`web/`) | 5173 | the dining room: the screens people use |
| ApiGateway | 5000 | reception and security: login, roles, sends each call to the right service |
| DefinitionService | 5001 | the recipe book: stores process designs |
| EngineService | 5002 | the head chef: runs requests step by step |
| ConnectorService | 5003 | the delivery person: reads other databases, files and APIs |
| NotificationService | 5004 | the waiter: sends email and keeps the email log |
| DocumentService | 5005 | the storeroom: uploaded files |
| Oracle | | the shelves: every table starts with `PC_` |
| `ProcessChecker.Contracts` | | the shared dictionary every service uses |

**Life of a request:** sign in (AD password checked by the gateway, who issues a token) → click Start → gateway checks the token and forwards to the engine → the engine loads the process design from DefinitionService and saves the request in Oracle → it walks the steps: a form waits for a person, an approval asks NotificationService to send an email, a fetch step asks ConnectorService to read another database → each time a person acts, the engine moves on.

## 2. Tech stack
- Backend: .NET 8, C# minimal APIs, one service per concern
- Database: Oracle (EF Core and ODP.NET), one schema, tables prefixed `PC_`
- Frontend: React (Vite) and React Router, no UI library
- Gateway: YARP reverse proxy and JWT tokens
- Login: Active Directory (`PrincipalContext`, **Windows only**) plus one local admin account

## 3. Repository layout
```
ProcessChecker.sln
project.md
start-all.ps1
scripts/                  set-dev-secrets.ps1, new-secrets.ps1, backup.ps1
docker-compose.yml, docker/, .env.example     (for later, see section 12)
src/
  ProcessChecker.Contracts/   shared definitions and helpers
  ApiGateway/
  DefinitionService/
  EngineService/
  ConnectorService/
  NotificationService/
  DocumentService/
web/src/
  pages/        Login, Dashboard, Dashboards, Tasks, Requests, Processes,
                InstanceDetail, Connections, Users, EmailLog, Account
  designer/     Designer.jsx, Props.jsx, model.js, dnd.jsx, Icon.jsx, designer.css
  App.jsx  main.jsx  api.js  user.jsx  ui.jsx  links.js  Dialogs.jsx
  UserPicker.jsx  Viewer.jsx  ApiFields.jsx  styles.css
```
`bin/`, `obj/`, `node_modules/`, `Migrations/` output and the folders `secrets/`, `certs/`, `backups/`, `keys/`, `datafiles/` are never edited by hand or committed (the last five).

## 4. Files, one by one

### Every service has these
- `<Name>.csproj`: the list of packages. Edited by `dotnet add package`.
- `Program.cs`: the front door. Starts the service, wires the parts together and lists every web address (endpoint) it answers. Most backend features add lines here.
- `appsettings.json`: ports, database, email server, limits. **Secrets do not belong here.**
- `Models.cs`: the shapes of data. A saved shape becomes a table.
- `*Db.cs`: maps those shapes to Oracle tables and columns.

### ProcessChecker.Contracts (a change here means rebuild and restart every service)
- `ProcessDefinitionDto.cs`: what a process design contains: step types (`StepTypes.All` must list every type), step settings, triggers, links, observers, requesters, email rules, conditions, paths, escalation.
- `InternalAuth.cs`: how services trust each other. The gateway adds the person's email, user name, role and groups to each call. Services read them with `Caller()`, `CallerName()`, `CallerGroups()`, `IsAdmin()`. It also rejects calls without the shared key.
- `DbObjects.cs`: asks Oracle whether a table, column or index exists.
- `DbMigrator.cs`: applies migrations at startup (if you use migrations).
- `Secrets.cs`: reads Docker secrets, warns about missing or example secrets, prints which database a service uses.

### ApiGateway
- `Program.cs`: login (local or AD), token, user administration, people and group search, and `/internal/identities/resolve` (turns usernames and groups into email addresses for the engine).
- `AdService.cs`: everything about AD: password check, groups, searching people and groups.
- `Security.cs`: password hashing and token creation. `Models.cs`, `GatewayDb.cs`: the users table.
- `appsettings.json`: AD settings and the **route list**. A path without a route gives a 404.

### DefinitionService
- `Program.cs`: save (each save is a new version), read, list, enable and disable.
- `DefinitionValidator.cs`: rejects a bad process with a reason. **Every new step type or setting needs a check here.**
- `DefinitionEntity.cs`, `DefinitionDb.cs`: the definitions table.

### ConnectorService
- `Program.cs`: manage connections, test, browse schemas and tables, run queries.
- `ConnectionStore.cs`: saves connections and encrypts secrets. `SchemaResolver.cs`: schema choice for Oracle and PostgreSQL.
- `Connectors/`: `IConnector.cs` (what every source must do), `SqlGuard.cs` (read-only queries), `SqlConnectorBase.cs`, `SqlConnectors.cs`, `SchemaSupport.cs` (databases), `FileHelper.cs`, `JsonFileConnector.cs`, `CsvFileConnector.cs` (files), `ApiConnector.cs` (REST APIs).

### EngineService
- `Program.cs`: endpoints for starting, acting, lists, My Tasks, dashboards, observers, hand over, out of office, escalation and testing helpers.
- `WorkflowEngine.cs`: the brain: picks the next step, waits, skips, ends, escalates, resumes.
- `Graph.cs`: what may start now (important for parallel paths).
- `Handlers.cs`: one class per step type.
- `Conditions.cs`: if/else comparisons. `DataBag.cs`: the request's collected values and `{{field}}`, `{{id+1}}` replacement. `LinkTemplate.cs`: server-side document links.
- `Polling.cs`: the timer that checks a database for new rows.
- `Access.cs`: who may see or work on which request.
- `Dashboards.cs`: personal dashboards.
- `TaskMailer.cs`, `EventMailer.cs`: system emails. `AwayService.cs`: out of office.
- `ReminderWorker.cs`, `Escalation.cs`: background timers.
- `Clients.cs`: how the engine calls other services. `Mapper.cs`: database rows to screen data.
- `Models.cs`, `EngineDb.cs`: requests, steps, approvals, participants, dashboards, out-of-office.

### NotificationService
- `Program.cs`: send, email log, resend, clean-up. `EmailService.cs`: SMTP, address checks, attachments. `Retention.cs`: daily clean-up. `appsettings.json`: SMTP settings.

### DocumentService
- `Program.cs`: upload, download, delete with type and size checks. `Storage.cs`: saves under random names. `InstanceAccess.cs`: asks the engine whether the caller may see the request. `appsettings.json`: storage folder and size limit.

### Web app
- `App.jsx`: frame, left menu (drawer on phones), route list. `api.js`: calls the server with the token. `user.jsx`: who is signed in. `ui.jsx`: badges, stepper, request cards, dynamic form, file links, deadline tags, date formatting. `links.js`: document link building. `Dialogs.jsx`: confirm, alert and prompt boxes. `UserPicker.jsx`: people and group search. `Viewer.jsx`: document pop-up. `styles.css`: all styling.
- `pages/`: one file per screen (listed in section 3).
- `designer/`: `Designer.jsx` (canvas, toolbar, saving), `Props.jsx` (right-hand panel), `model.js` (step list, conversion to and from process JSON, checks), `dnd.jsx` (drag and drop), `Icon.jsx`, `designer.css`.

## 5. What users can do
- Sign in with their Windows (AD) user name and password.
- Start a request from a process card, or have it start automatically from database rows.
- **My Tasks:** assigned to me, my requests, I am observing, nobody assigned. Overdue tasks are red.
- **Requests:** every request they may see, with filters, progress, deadline and a Documents button.
- **Request page:** step progress, actions (approve, reject, form, upload, retry, hand over), documents, files, observers, history, why a step was skipped or the request ended.
- **Overview and My dashboards:** counts and charts, built per user (for example only Domestic Travel).
- **Hand over** a waiting task, or set **Out of office** (My account): new tasks go to a colleague for a period.
- **Admins** also: design and import processes, manage connections and users, assign and re-assign tasks, read the email log, see everything.

## 6. Process definition
Stored as JSON, edited in the designer, or imported from a file (Processes → Import JSON). Each save of a key is a new version. Running requests keep the version they started with.

```json
{
  "key": "travel", "name": "Domestic Travel",
  "trigger": { "type": "DatabasePoll", "connection": "HR_DB", "schema": "HR",
               "query": "SELECT * FROM TRAVEL WHERE STATUS='NEW'", "keyColumn": "ID", "everyMinutes": 5 },
  "requesters": ["{{USERNAME}}"], "observers": ["hr.head@company.com"],
  "links": [ { "label": "Open the report", "url": "https://server:9012/Document/PrintReport/{{id}}?mid={{id+1}}&sid={{id+2}}&Type=M" } ],
  "notifications": [ { "on": "requestEnded", "toRequester": true, "to": [], "message": "Your request has finished." } ],
  "steps": [ ... ]
}
```
- `{{field}}` works in approvers, assignees, observers, requesters, emails, link addresses, reasons and condition values. `{{id+1}}` adds or subtracts a whole number.
- **Requesters** are the person the request is for (a user name or email from the data). They can see the request and its documents but cannot act.
- **Email rules:** "when a file is uploaded" and "when the request ends" can email the requester, the starter and other people or groups.

### Step types
| Type | Behaviour |
|---|---|
| Form | Fields (text, text area, number, date, dropdown, checkbox), optional attachment, optional assignees |
| Approval | Emails approvers. Default: one approval completes it. "Every approver must approve" requires all. One rejection rejects the request |
| Upload | A person uploads a file (PDF, image, Word, Excel, CSV, TXT, up to 20 MB), optional assignees |
| DataFetch | Runs a query on a data source (optional schema). The first row becomes request data |
| Dispatch | Emails collected data (or a message) to a supplier. Can attach uploaded files (up to 10 files, 15 MB) |
| Notify | Sends an email, can also attach files |
| Decision (If / Else) | Evaluates conditions once; "If true" path steps run when true, "Else" path steps when false. Paths can nest |
| Parallel | Two to six paths that start at the same time; the request continues when all are done |
| End | Closes the request on this path as Completed, Rejected or Cancelled, with a reason. Every open step is skipped. Inside a parallel path it closes the whole request |
| Link (legacy) | Old step; not offered in the designer, old processes still run |

- **Run this step only if…** can be put on any step outside a path.
- **Conditions:** equals, not equals, greater/less (numbers and dates), contains, is one of, is empty, is filled in; match "all" or "any".
- **Deadline and reminders** (Form, Upload, Approval): due after N hours or days, reminder every N hours or days (at most 10). Reminders are one digest email per person.
- **Escalation** (needs a deadline): after the deadline plus an optional delay: forward the task to others (for example a manager), reject the request automatically, or only notify. Once per step.
- An **empty If true path** means "nothing extra, carry on with the step below the block".

## 7. Automatic start (polling)
EngineService wakes every 30 seconds and checks each active process whose interval has passed. It runs the trigger query through ConnectorService, takes the key column as the row id and starts one request per row it has not seen (`PC_TRIGGER_SEEN`). The source is only read. The query must filter to new rows and be sorted newest first (only the first 200 rows are looked at). Admins can test with **Check now** on the process card.

## 8. Data sources
Registered once by name under Connections and used by name in processes.
- **SQL types** (Oracle, SQL Server, MySQL, PostgreSQL, Access): one SELECT, `:name` parameters. Oracle and PostgreSQL support several schemas per connection.
- **JSON and CSV files:** JSONPath or a simple filter. Files must be inside `FileRoots`.
- **REST API:** fixed base address, optional sign-in (basic, bearer, API key, Windows), optional POST. The query is `GET /path?x=:value`, optionally `-> $.data`, header lines and a JSON body for POST.
- Connection strings and API secrets are encrypted (ASP.NET Data Protection). The `keys/` folder must never be deleted or committed.

## 9. Documents
- **Uploaded files:** stored under `Storage:StoragePath` (keep it outside the data-source folders). A download needs access to the request (admin, the uploader, or anyone who can see the request). Adding a file needs a role that can work on the request.
- **Document links:** built from the request data. **View** makes EngineService fetch the document, so it works even if the other server forbids being embedded. Only hosts in `Documents:AllowedHosts` are fetched. PDFs, images and text open in the pop-up, other types download. "Open in new tab" always works.

## 10. Roles and access
- **Admin:** a member of an AD group in `Ad:AdminGroups`, or the local admin. **User:** everyone else.
- A person sees a request only if they started it, are an assignee, approver, observer or requester, or are an admin. This applies to lists, the request page, My Tasks, dashboards and file downloads. Data: `PC_PARTICIPANTS`.
- Observers and requesters can only look. A Form or Upload step with no assignees can be done only by the person who started the request, or an admin.
- People pickers also find AD groups (`group:name`); group membership is read at sign-in and carried in the token, so changes apply at the next sign-in. `Ad:GroupPrefixes` limits which groups are carried.
- Every service rejects calls without the shared key, so browsers must go through the gateway.

## 11. Configuration and secrets

### Where each setting lives
| Setting | Where |
|---|---|
| `ConnectionStrings:Default`, `Gateway:Key` | **user-secrets of each service** (development), set by `scripts/set-dev-secrets.ps1` |
| `Jwt:Key`, `Auth:AdminPassword` | user-secrets of ApiGateway |
| `Ad:Enabled`, `Ad:Domain`, `Ad:AdminGroups`, `Ad:GroupPrefixes` | ApiGateway `appsettings.json` |
| `Smtp:*` (Host, Port, FromEmail, FromName, EnableSsl, Security, DryRun, MaxAttachmentMb) | NotificationService `appsettings.json`; password via user-secrets |
| `Retention:Days`, `Retention:FailedDays` | NotificationService `appsettings.json` |
| `Storage:StoragePath`, `MaxSizeMb`, `Services:Engine` | DocumentService `appsettings.json` |
| `Documents:AllowedHosts`, `UseWindowsLogin`, `IgnoreCertificateErrors`, `Web:BaseUrl` | EngineService `appsettings.json` |
| `Reminders:*`, `Escalation:*`, `Attachments:MaxTotalMb`, `Services:*`, `Polling:*` | EngineService `appsettings.json` |
| `Testing:Enabled` | EngineService `appsettings.json`. **Set to false after testing** |

### The rules that avoid trouble
- **Do not put the connection string or key in environment variables during development.** An environment variable overrides `appsettings.json` and user-secrets for every program started afterwards, and old windows keep stale values until they are closed. A blank value there caused `ORA-12154` for every service.
- Run `scripts\set-dev-secrets.ps1` from a **normal** PowerShell window, in the repository folder, as the same Windows user that runs the services. It checks no old variable exists, sets the secrets for all six services, reads them back, and stops on the first problem.
- The Oracle data source must be in the form `host:1521/SERVICE_NAME`. A password containing `;` or `=` must be quoted: `Password="..."`.
- Rotating `Gateway:Key` needs a restart of every service; changing `Jwt:Key` signs everybody out. Never delete the Data Protection keys.
- Never commit `secrets/`, `.env`, `certs/`, `keys/`.

## 12. Run locally
```powershell
cd D:\Laptop\Code\ProcessChecker
.\scripts\set-dev-secrets.ps1          # once (and when the Oracle password changes)
dotnet build
cd web; npm install; cd ..
.\start-all.ps1                        # or start each service with:
# dotnet run --project src\<Service> --urls http://localhost:<port>
```
Open http://localhost:5173. The first local admin is `Auth:AdminEmail` with the `Auth:AdminPassword` secret, created only when `PC_USERS` is empty. Each service creates the tables and columns it is missing at startup.

**Docker, HTTPS and backups** exist as files (`docker-compose.yml`, `docker/`, `scripts/backup.ps1`) but are not rolled out. The gateway must stay on Windows (AD sign-in uses Windows APIs); the other services run in Linux containers. Backups must cover three things: the Oracle schema, the uploaded files and the Data Protection keys.

## 13. Database objects
`PC_DEFINITIONS`, `PC_CONNECTIONS`, `PC_INSTANCES`, `PC_STEPS`, `PC_APPROVALS`, `PC_TRIGGER_SEEN`, `PC_PARTICIPANTS`, `PC_DASHBOARDS`, `PC_AWAY`, `PC_NOTIFICATIONS`, `PC_DOCUMENTS`, `PC_USERS` (and `PC_MIG_*` history tables if migrations are used).

## 14. When a requirement changes

**Before every change:** back up the database, commit the code. **After:** `dotnet build`, restart what you touched, test with one small example, commit.

| Requirement | What to do |
|---|---|
| New process, form, approvers, conditions, deadlines, emails | No code. Use the designer or Import JSON |
| New database, file or API to read | No code. Connections → Add connection, then a Fetch data step |
| New person, admin, or someone leaves | Users page. AD people appear at first sign-in. Add a group to `Ad:AdminGroups` for admins |
| New mail server or sender | `Smtp` in NotificationService `appsettings.json`, restart it |
| System email wording | `TaskMailer.cs` or `EventMailer.cs` |
| New column or table | Add to `Models.cs`, map in `*Db.cs`, then `dotnet ef migrations add <Name> --project src/<Service> --startup-project src/<Service> --context <Context>`, restart |
| New page | New file in `web/src/pages`, route and menu item in `App.jsx`, an endpoint in the right service, **and a route in the gateway's `appsettings.json`** (forgetting it gives a 404), restart the gateway and the service |
| New step type | 1) `ProcessDefinitionDto.cs`: constant, add to `StepTypes.All`, new settings. 2) `DefinitionValidator.cs`. 3) `Handlers.cs`: the class. 4) register it in EngineService `Program.cs`. 5) `designer/model.js`: type list, `newStep`, save and load, checks. 6) `designer/Props.jsx`: its panel. 7) `designer/Designer.jsx`: the card summary. 8) Rebuild and restart **every** service |
| New form field type | `FieldTypes.All` (Contracts), `FormHandler` in `Handlers.cs`, `DynamicForm` in `ui.jsx`, `model.js`, `Props.jsx` |
| New data source type | New class in `ConnectorService/Connectors/`, register it in `Program.cs`, add to `ConnectionTypes` and the `/api/connection-types` list, extend `Connections.jsx` |
| New dashboard widget | `Dashboards.cs` (numbers) and `pages/Dashboards.jsx` |
| New role | `Roles` in the gateway `Models.cs`, gateway routes, and checks in `InternalAuth.cs` and the pages |
| New visibility rule | `Access.cs` and the page that shows or hides buttons |
| New email event | `NotifyRule` in Contracts, send it in `EventMailer.cs`, add it in `Props.jsx` and `model.js` |

**Which restart?** `web/` file: none. One service's C#: rebuild and restart it. `Contracts`: rebuild and restart all services. `appsettings.json`: restart that service. Gateway routes or login: restart the gateway.

## 15. Smoke test after a deployment
1. Health: `GET /api/health` on the gateway returns ok.
2. AD sign-in works; the local admin still works.
3. Start a request, fill a form, approve as a second user, upload a file.
4. A user not on the request gets "not found" for the request and its file.
5. If/Else: one request takes each path; the path not taken shows Skipped with the reason.
6. End step: the request closes at once and nothing stays open.
7. Automatic start: **Check now** creates requests once and skips them the second time.
8. Test email from the email log or `POST /api/notifications/test`.
9. Deadline: make a step older (Testing tools on the request page, needs `Testing:Enabled`), run the escalation check, see the forward or the rejection.

## 16. Troubleshooting
| Symptom | Check |
|---|---|
| `ORA-12154` for every service | A blank `ConnectionStrings__Default` environment variable overrides the real one. Remove it at User and Machine level (administrator window), close all terminals, run `set-dev-secrets.ps1`. Data source must be `host:1521/SERVICE_NAME` |
| `ORA-01017` | wrong Oracle user or password |
| `ORA-12541`, `ORA-12514`, `ORA-12170` | wrong host, port or service name; `Test-NetConnection host -Port 1521` |
| "Gateway:Key still has an example value" | an old `Gateway__Key` environment variable beats user-secrets; remove it and re-run the script |
| Import says "unknown type 'Decision'" | `StepTypes.All` in Contracts lacks the type, or DefinitionService is still an old build. Replace the file, stop all services, `dotnet build`, restart |
| "No handler is registered for step type" | register the handler in EngineService `Program.cs` |
| 502 on a page | a backend service is not running |
| 401 "Call this service through the gateway" | a service port was opened directly, or the keys differ |
| 404 on a new page or action | missing gateway route, missing endpoint, or the person lacks access |
| Email fails with a STARTTLS error | set `Smtp:Security` to `None` for a plain relay |
| Requests created but no emails | open the Email log: "Test mode" means `Smtp:DryRun` is on |
| Link says "waiting for id" | open "Collected data" on the request to see the real column name |
| Document pop-up shows an error | the message says why: host not in `AllowedHosts`, redirected to a sign-in, access refused |
| AD sign-in fails | gateway console line "Active Directory sign-in is ON/OFF"; check `Ad:Domain`; the gateway must run on Windows |
| Requester cannot see a request | check the requester value in "Collected data" (a user name or email) |
| Nothing starts from the database | rows not committed, wrong connection name, the key column missing from the query, or polling disabled |
| Page stays blank in the browser | F12, Console tab: read the red message; Network tab shows which call failed |

## 17. Known limitations
- Steps run one after another, with if/else paths and parallel paths. No loops.
- Escalation has one level and applies to Form, Upload and Approval steps.
- A group approver counts as one approver; group changes apply at the next sign-in. A person with no `mail` attribute gets no emails.
- Out of office redirects one level and works on email addresses and named assignees, not group tasks.
- If a step in one parallel path fails, other paths stop starting new steps until it is retried.
- The gateway needs Windows (AD sign-in), so it cannot run in a Linux container as built.
- Automatic requests have no starter, so their unassigned Form or Upload steps are admin-only. Always assign people on those steps.
- Emails with attachments cannot be resent from the email log (retry the step instead).
- Dashboards are private to their owner. There are no automated tests.

## 18. Status and pending work
**Done**
- [x] Services, gateway, designer, polling, data sources (database, file, REST API), documents, notifications
- [x] AD login, assignment (people and groups), observers, requesters, visibility rules, personal dashboards
- [x] If/Else, End, Parallel, conditions, deadlines, reminder digests, event emails, attachments, email log clean-up
- [x] Hand over, out of office, escalation after a deadline
- [x] Redesigned Connections and Users pages, dialogs, mobile menu, designer path joins
- [x] EF migrations, Docker Compose, HTTPS and backup files (written, not yet rolled out)

**Full Feature(Test)**
{
  "key": "full-feature-test",
  "name": "Full feature test (travel)",
  "description": "Tries every feature: automatic start, data lookup, requester, observers, forms, if/else, parallel paths, uploads, attachments, deadlines, escalation, emails and document links.",
  "trigger": {
    "type": "DatabasePoll",
    "connection": "TEST_DB",
    "query": "SELECT ID, EMPLOYEE_NAME, EMPLOYEE_EMAIL, MANAGER_EMAIL, DIRECTOR_EMAIL, BOOKING_EMAIL, OBSERVER_EMAIL, SUPPLIER_EMAIL, DESTINATION, TRAVEL_TYPE, AMOUNT, CREATED_BY, REPORT_ID FROM PC_TEST_REQUESTS WHERE STATUS = 'NEW' ORDER BY ID DESC FETCH FIRST 50 ROWS ONLY",
    "keyColumn": "ID",
    "everyMinutes": 1
  },
  "observers": [ "{{OBSERVER_EMAIL}}" ],
  "requesters": [ "{{USERNAME}}" ],
  "links": [
    {
      "label": "Open the report",
      "url": "https://meaisrv014:9012/Document/PrintReport/{{REPORT_ID}}?mid={{REPORT_ID+1}}&sid={{REPORT_ID+2}}&Type=M"
    }
  ],
  "notifications": [
    { "on": "fileUploaded", "toRequester": false, "toStarter": false,
      "to": [ "{{EMPLOYEE_EMAIL}}" ], "message": "A new file was added to your trip request." },
    { "on": "requestEnded", "toRequester": true, "toStarter": false,
      "to": [ "{{EMPLOYEE_EMAIL}}", "{{MANAGER_EMAIL}}" ], "message": "Your trip request has finished." }
  ],
  "steps": [
    {
      "key": "lookup-user", "name": "Find the employee's username", "type": "DataFetch",
      "connection": "TEST_DB",
      "query": "SELECT USERNAME, DISPLAY_NAME, DEPARTMENT FROM PC_TEST_USERS WHERE USER_ID = :CREATED_BY"
    },
    {
      "key": "type-check", "name": "Is it domestic travel?", "type": "Decision",
      "condition": { "match": "all", "conditions": [ { "field": "TRAVEL_TYPE", "op": "eq", "value": "DOMESTIC" } ] }
    },
    {
      "key": "end-international", "name": "Stop: international travel", "type": "End",
      "outcome": "Rejected",
      "reason": "Only domestic travel is handled by this process ({{DESTINATION}}).",
      "branch": { "of": "type-check", "path": "else" }
    },
    {
      "key": "trip-details", "name": "Trip details", "type": "Form",
      "assignees": [ "{{EMPLOYEE_EMAIL}}" ],
      "allowUpload": true,
      "fields": [
        { "name": "purpose", "label": "Purpose of the trip", "type": "text", "required": true },
        { "name": "justification", "label": "Business justification", "type": "textarea" },
        { "name": "days", "label": "Number of days", "type": "number", "required": true },
        { "name": "start_date", "label": "Start date", "type": "date", "required": true },
        { "name": "transport", "label": "Transport", "type": "select", "required": true, "options": [ "Flight", "Train", "Car" ] },
        { "name": "needs_hotel", "label": "Hotel needed", "type": "checkbox" }
      ],
      "dueHours": 48,
      "remindEveryHours": 24,
      "escalation": {
        "afterHours": 0, "action": "notify", "to": [ "{{MANAGER_EMAIL}}" ],
        "message": "The employee has not filled in the trip details by the deadline."
      }
    },
    {
      "key": "amount-check", "name": "Is the cost above 50,000?", "type": "Decision",
      "condition": { "match": "all", "conditions": [ { "field": "AMOUNT", "op": "gt", "value": "50000" } ] }
    },
    {
      "key": "director-approval", "name": "Director approval", "type": "Approval",
      "approvers": [ "{{DIRECTOR_EMAIL}}" ],
      "dueHours": 24,
      "remindEveryHours": 12,
      "escalation": {
        "afterHours": 0, "action": "reject",
        "message": "The director did not decide by the deadline, so the request was rejected automatically."
      },
      "branch": { "of": "amount-check", "path": "then" }
    },
    {
      "key": "manager-approval", "name": "Manager approval", "type": "Approval",
      "approvers": [ "{{MANAGER_EMAIL}}" ],
      "dueHours": 24,
      "remindEveryHours": 12,
      "escalation": {
        "afterHours": 4, "action": "forward", "to": [ "{{DIRECTOR_EMAIL}}" ],
        "message": "The manager did not answer in time, so the approval was forwarded to you."
      },
      "branch": { "of": "amount-check", "path": "else" }
    },
    {
      "key": "bookings", "name": "Bookings (at the same time)", "type": "Parallel",
      "lanes": [ { "id": "flight", "name": "Flight" }, { "id": "hotel", "name": "Hotel" } ]
    },
    {
      "key": "flight-ticket", "name": "Upload the travel ticket", "type": "Upload",
      "assignees": [ "{{BOOKING_EMAIL}}" ],
      "dueHours": 24,
      "remindEveryHours": 12,
      "branch": { "of": "bookings", "path": "flight" }
    },
    {
      "key": "hotel-needed", "name": "Is a hotel needed?", "type": "Decision",
      "condition": { "match": "all", "conditions": [ { "field": "needs_hotel", "op": "eq", "value": "true" } ] },
      "branch": { "of": "bookings", "path": "hotel" }
    },
    {
      "key": "hotel-voucher", "name": "Upload the hotel voucher", "type": "Upload",
      "assignees": [ "{{BOOKING_EMAIL}}" ],
      "branch": { "of": "hotel-needed", "path": "then" }
    },
    {
      "key": "send-supplier", "name": "Send the bookings to the supplier", "type": "Dispatch",
      "sendTo": "{{SUPPLIER_EMAIL}}",
      "subject": "Bookings for {{EMPLOYEE_NAME}} ({{DESTINATION}})",
      "body": "Please find the bookings attached.\n\nEmployee: {{EMPLOYEE_NAME}}\nDestination: {{DESTINATION}}\nStart date: {{start_date}}\nDays: {{days}}\nTransport: {{transport}}\nPurpose: {{purpose}}",
      "attachFiles": true,
      "attachFrom": [ "flight-ticket", "hotel-voucher" ],
      "runIf": { "match": "all", "conditions": [ { "field": "SUPPLIER_EMAIL", "op": "notempty" } ] }
    },
    {
      "key": "notify-employee", "name": "Tell the employee", "type": "Notify",
      "sendTo": "{{EMPLOYEE_EMAIL}}",
      "subject": "Your trip to {{DESTINATION}} is booked",
      "body": "Hello {{EMPLOYEE_NAME}},\n\nYour bookings are done.\nReport: https://meaisrv014:9012/Document/PrintReport/{{REPORT_ID}}?mid={{REPORT_ID+1}}&sid={{REPORT_ID+2}}&Type=M"
    },
    {
      "key": "final-signoff", "name": "Final sign-off (all must approve)", "type": "Approval",
      "approvers": [ "{{MANAGER_EMAIL}}", "{{DIRECTOR_EMAIL}}" ],
      "requireAll": true
    }
  ]
}

INSERT INTO PC_TEST_REQUESTS (EMPLOYEE_NAME, EMPLOYEE_EMAIL, MANAGER_EMAIL, DIRECTOR_EMAIL, BOOKING_EMAIL, OBSERVER_EMAIL, SUPPLIER_EMAIL, DESTINATION, TRAVEL_TYPE, AMOUNT, CREATED_BY, REPORT_ID)
VALUES ('Test Employee', 'employee@meai-india.com', 'manager@meai-india.com', 'director@meai-india.com', 'booking@meai-india.com', 'observer@meai-india.com', 'supplier@meai-india.com', 'Pune', 'DOMESTIC', 12500, 17, 1001);
COMMIT;

INSERT INTO PC_TEST_REQUESTS (EMPLOYEE_NAME, EMPLOYEE_EMAIL, MANAGER_EMAIL, DIRECTOR_EMAIL, BOOKING_EMAIL, OBSERVER_EMAIL, SUPPLIER_EMAIL, DESTINATION, TRAVEL_TYPE, AMOUNT, CREATED_BY, REPORT_ID)
VALUES ('Test Employee', 'employee@meai-india.com', 'manager@meai-india.com', 'director@meai-india.com', 'booking@meai-india.com', 'observer@meai-india.com', 'supplier@meai-india.com', 'Delhi', 'DOMESTIC', 85000, 17, 2001);
COMMIT;

INSERT INTO PC_TEST_REQUESTS (EMPLOYEE_NAME, EMPLOYEE_EMAIL, MANAGER_EMAIL, DIRECTOR_EMAIL, BOOKING_EMAIL, OBSERVER_EMAIL, SUPPLIER_EMAIL, DESTINATION, TRAVEL_TYPE, AMOUNT, CREATED_BY, REPORT_ID)
VALUES ('Test Employee', 'employee@meai-india.com', 'manager@meai-india.com', 'director@meai-india.com', 'booking@meai-india.com', NULL, 'supplier@meai-india.com', 'Dubai', 'INTERNATIONAL', 40000, 17, 3001);
COMMIT;

INSERT INTO PC_TEST_REQUESTS (EMPLOYEE_NAME, EMPLOYEE_EMAIL, MANAGER_EMAIL, DIRECTOR_EMAIL, BOOKING_EMAIL, OBSERVER_EMAIL, SUPPLIER_EMAIL, DESTINATION, TRAVEL_TYPE, AMOUNT, CREATED_BY, REPORT_ID)
VALUES ('Test Employee', 'employee@meai-india.com', 'manager@meai-india.com', 'director@meai-india.com', 'booking@meai-india.com', NULL, NULL, 'Goa', 'DOMESTIC', 9000, 17, 4001);
COMMIT;

**Pending (recommended order)**
1. Roll out Docker Compose, HTTPS and backups on the server, and test a restore
2. LDAP-based AD sign-in so the gateway can also run in a Linux container
3. Several escalation levels (manager, then director)
4. Automated tests (conditions, access, parallel paths, delegation, escalation)
5. Turn `Testing:Enabled` off in every production configuration