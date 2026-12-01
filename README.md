# Tracer

[![CI](https://github.com/dylanxc-cnde/Tracer/actions/workflows/ci.yml/badge.svg)](https://github.com/dylanxc-cnde/Tracer/actions/workflows/ci.yml)

**Turn messy job pages into job cards you can actually review.**

Tracer is a local-first job-search workspace, built with internships,
working-student roles, HiWi jobs, and thesis openings in Germany in mind.
Paste a posting or its link, review what the AI picked out, and keep the useful parts
together—with sources, your corrections, tags, and notes.

Less digging through job pages. More time deciding which roles are worth a look.

## A look inside

These screenshots use a fictional posting and show an earlier layout and typography;
newer features such as inline editing and Show original aren't pictured yet.

| Overview | Requirements |
| --- | --- |
| [![Card overview](docs/images/card_overview.png)](docs/images/card_overview.png) | [![Requirements](docs/images/card_requirements.png)](docs/images/card_requirements.png) |
| Work conditions and salary | Application details and notes |
| [![Work conditions](docs/images/card_workconditions.png)](docs/images/card_workconditions.png) | [![Application details](docs/images/card_application.png)](docs/images/card_application.png) |

## What you can do now

- Import a posting from pasted text or a link, review AI-extracted candidates, and save a Card.
- Reopen Cards from a local SQLite library and check their source excerpts.
- Edit titles, company names, posting information, responsibilities, requirements,
  compensation, application details, contacts, company information, and personal notes.
- Add, edit, and delete requirement pills, including switching them to examples.
- Save everything together, cancel a draft, or view the initial Card snapshot.
- Read, change, or clear your display name in Settings → Profile.

Quick Facts stays a read-only summary. Requirement categories are also read-only
for now; moving pills or groups and changing existing group rules are deferred.
Failed saves keep your draft, and editing never overwrites the initial snapshot.
If a save outcome is unknown, read the saved Card before retrying or accepting
the saved version.

The browser app currently has Home, Market, Import Posting, Card Library,
Activity, Import History, and Settings. Market compares saved jobs by shared
role domains, opens their saved details, and lets you manage a local watchlist.
Profile loads the saved display name and saves changes only when you select
Save changes; Cancel restores the last saved name.
Leaving Profile discards unsaved edits. API Settings manages provider metadata
and write-only credentials and selects the provider/model for posting parsing.
Activity shows recorded workspace changes from the last 30 days and can reopen saved jobs.
Home reads your saved display
name and local shared records: tasks, scheduled events, explicit applications,
recent saved jobs and recorded workspace operations. Add task, Complete,
Add/Adjust event and Record application use inline controls; saving a job never
creates an application. The annual activity calendar uses recorded operations,
with earlier dates marked not recorded, not demo history. AI usage distinguishes
budget preferences from unobtained token/cost records. Discover, recommendations,
Market brief and Ask Tracer remain disabled layout previews.
It's not yet a packaged desktop app.

The Home frontend source is pending browser/static validation and visual review;
previous green Settings/Profile evidence is not a passing run for this change.
See [Home records](docs/home.md) for API contracts, failure/retry behavior and
the separate backup/validation approval required before real-database
activation. Development and screenshots use synthetic records, not your database.

## Run locally

You'll need Python 3.12, [uv](https://docs.astral.sh/uv/), and Node.js 24.

From the repository root, put `OPENAI_API_KEY=your-key` in an ignored
`.env.local` file, then start the backend:

```bash
uv sync --locked --dev
uv run --env-file .env.local uvicorn tracer.api.app:create_app --factory --reload
```

In another terminal:

```bash
cd frontend
npm ci
npm run dev
```

Open **http://localhost:5173**. API docs are at **http://127.0.0.1:8000/docs**.
Card Library loads saved cards when you enter the page; use its refresh arrow to
reload them manually. In Import History, use the Load button to fetch saved records.

Analyze sends the posting input to OpenAI and uses paid API credits. API Settings
can select a saved OpenAI provider/model for future Analyze requests; clearing
that selection restores the environment credential and built-in model path.
DeepSeek provider configuration is retained for compatibility but is not supported
for posting parsing. Monthly budgets are saved preferences, not spending limits.
Saved records and non-secret settings live in `.local/tracer.sqlite3`; provider
keys are held separately in the current OS user's credential store. Older database schemas need a
manual, backed-up migration. Automatic upgrades aren't available yet.

### Review observed Market facts

Open **Explore observed jobs** in Market and import a dated observation file.
For a listing without a saved Card, choose **Review source for a Card**, then
**Review observed facts**. Tracer prepares a candidate from the observation
without an AI call. Select it and confirm separately to save it.

A job in the observation file can include a single optional
`posted_workplace_address` stated in the original job at `source_url`. Omit it
for remote listings or when the employer's actual address for the role is
unknown. Map coordinates still require their own location evidence.

### Optional Market commute source

From Market, open **Explore observed jobs**, select a precise workplace on the
map and open **Commute options**. Confirm the workplace, then choose a public
starting station and a departure date and time in Europe/Berlin. The estimate
uses published schedules, counts time from the requested departure to arrival
including initial waiting, and shows the timetable and street data sources.
Station selection and results stay in the current view.

The default application has no commute source. To enable one, run a local
OpenTripPlanner 2.10.0 instance with a verified GTFS and street graph.
Bind it to loopback and set `TRACER_COMMUTE_CONFIG` to an ignored JSON file
before starting the Tracer backend. Use the same OTP graph for the timetable,
coverage dates, station IDs and street source in the manifest. Use a different
source ID when any of those inputs changes. The manifest has this shape.

```json
{
  "schema_version": 1,
  "otp_url": "http://127.0.0.1:4490/otp/gtfs/v1",
  "source": {
    "id": "example-region-2026-12",
    "service_start": "2026-12-01",
    "service_end": "2026-12-12",
    "stations": [{"id": "1:example-central", "label": "Example Central"}],
    "timetable": {
      "name": "Example regional timetable",
      "url": "https://example.test/timetable",
      "license_url": "https://example.test/timetable-license",
      "attribution": "Example timetable publisher",
      "released_on": "2026-11-29"
    },
    "street_graph": {
      "name": "Example regional street graph",
      "url": "https://example.test/street-graph",
      "license_url": "https://example.test/street-license",
      "attribution": "Example street data publisher",
      "released_on": "2026-11-28"
    }
  }
}
```

The dates are inclusive. Use OTP's feed-qualified station IDs and check their
labels against that graph. Distinguish stations that share a name in the labels.
Keep the graph version, artifact hashes, source
licenses and verified coverage with the manifest.

With OTP running, check a known public station, a verified worksite and a Berlin
departure inside the manifest's dates. Replace these example values with your
verified inputs.

```bash
uv run --locked python -m tracer.workspace check-commute \
  --config .local/commute.json --origin 1:example-central \
  --latitude 52.54 --longitude 13.40 --departure 2026-12-01T09:00
```

The JSON output includes the source ID, service dates, attributions, queried
coordinates and outcome. A planned result includes the time from the requested
departure to arrival. Exit status `0` means a route was found, `1` means a known
no-route or outside-service result, `2` means invalid input or configuration,
and `3` means the local engine could not provide a verified answer. The check
uses this manifest and contacts only its loopback engine for an in-date request.

When the sample result matches the known service, use the same manifest as
`TRACER_COMMUTE_CONFIG` for the Tracer backend. Market shows why an estimate
is unavailable when the workplace, date or location is outside supported scope.
An invalid explicit manifest prevents backend startup with a configuration
error. Unset `TRACER_COMMUTE_CONFIG` to start with commute disabled.

### Move a saved workspace

From the repository root, export the database. You can check the archive after
moving it and before choosing a directory for the restored workspace:

```bash
uv run --locked python -m tracer.workspace export --database .local/tracer.sqlite3 --output .local/jobs.tracer-workspace
uv run --locked python -m tracer.workspace verify --archive .local/jobs.tracer-workspace
uv run --locked python -m tracer.workspace restore --archive .local/jobs.tracer-workspace --destination .local/restore-check
uv run --locked python -m tracer.workspace serve --workspace .local/restore-check
```

The archive contains a consistent SQLite snapshot of saved records, including
committed changes still in the write-ahead log. The `verify` command checks the
manifest, checksum and database integrity without installing a copy. It exits
with status 2 if a check fails. `restore` runs the same checks before installing
the copy. Archive files and restore directories must
use new paths on a filesystem that supports hard links. You can move a completed
archive to another filesystem. The archive supports databases up to 2 GiB. Treat it as private,
since it contains your saved workspace data. Browser drafts and credentials are
stored separately.

Stop the regular backend before opening the copy on port 8000, then use the
usual frontend at `http://localhost:5173`. The isolated backend uses the restored
database and disables provider credentials and AI parsing. Stop it with Ctrl+C
and run the same `serve` command to reopen the copy.

## Development

The stack is React + TypeScript + Vite, FastAPI + Pydantic, and SQLite.
Parsing uses the OpenAI Responses API. A fictional parser example lives in
[examples/try_posting_parse.py](examples/try_posting_parse.py).

The interface uses [Inter](https://fonts.google.com/specimen/Inter),
bundled locally via [Fontsource](https://fontsource.org/fonts/inter).
Inter is by The Inter Project Authors and is licensed under the SIL Open Font
License 1.1. Its full copyright and license notice is retained in
[third-party licenses](frontend/public/third-party-licenses/inter.txt)
and included in the frontend build. Characters outside its coverage, including
Chinese, fall back to system sans-serif fonts. PT Serif remains installed for
possible future use, but is not loaded by the interface.

The app navigation, Home, and Settings use [Tabler Icons](https://tabler.io/icons/)
via `@tabler/icons-react` (MIT), with outline icons and the default stroke width of 2.
The full copyright and license notice is retained in
[third-party licenses](frontend/public/third-party-licenses/tabler-icons.txt)
and included in the frontend build. Framework7 Icons remains installed for
comparison, but these views no longer import it.

The Home activity heatmap uses
[React Activity Calendar](https://github.com/grubersjoe/react-activity-calendar)
(`react-activity-calendar`) by Jonathan Gruber, licensed under the MIT License.
Its font and colors are adapted to Tracer's interface. The full copyright and
license notice is retained in
[third-party licenses](frontend/public/third-party-licenses/react-activity-calendar.txt)
and included in the frontend build.

Run backend checks from the repository root:

```bash
.venv/bin/python scripts/test_backend.py
```

The runner puts each run's test databases, caches, and temporary files in a new
directory under `.local/checks/`. A passing run removes its directory. On failure,
the runner prints the retained directory and returns pytest's exit status.
Warnings fail the run. Pass pytest filters such as `-k app_startup` for a focused
run. Importing `create_app` does not open a database; Uvicorn creates the
application explicitly through `--factory` when the server starts.

Then, from `frontend/`:

```bash
npm ci
npm run lint
npm run build
npm run test:types
npm run test:requests
export PLAYWRIGHT_BROWSERS_PATH="$PWD/../.local/ms-playwright"
npx playwright install chromium
npm run test:browser
```

CI runs these checks on pushes and pull requests. The earlier
`066cd76` behavior snapshot reported 21 Chromium tests; that is historical evidence,
not the latest count. On the later stage-three snapshot, `npm run test:browser`
reported 25 passed in each of two runs. This includes 19 mocked real-App Settings
interactions, five existing provider-creation cases and the bridge to the existing
16-case React component suite (see [Settings tests](frontend/tests/README.md)).
Four added App scenarios cover Profile load failure/retry followed by a save
consumed by Home and re-entry; parsing validation, pending-save protection,
failure retention and re-entry; and lost provider-edit and parsing-selection
responses reconciled by explicit refresh without automatic retry. Existing profile,
provider-management, reference-protected deletion and parsing-selection flows remain
included. Browser requests are closed mocks, not a real backend or credential-store test.

The component-suite bridge checks all 16 result entries and includes each failing
component's text in assertion errors. An isolated `mutation_duplicate` run detects
the synchronous duplicate-submit guard: its expected red assertion contains the
component failure text `Duplicate submission`; the subsequent normal browser run
passed. This mutation concerns the existing creation component, not the new
management flows. The request layer separately reported 28 passing Node tests.
The native idle-dialog case has no independent mutation evidence. Non-finite
budgets and native number-input `badInput` are not automated. Management dialogs
have no dedicated idle close/focus mutation. Empty reopened key fields do not prove
secure memory erasure. A passing build alone is not browser-interaction coverage.
The browser suite does not validate real backend persistence, system credential
storage, external providers, other browsers, responsive or visual acceptance;
see
[Settings tests](frontend/tests/README.md).

## Next

Continue improving Home and the dashboard, then bring layouts, controls, and
motion into one consistent interface.

Category editing and Requirements movement stay on hold until that interaction
design is clearer. For now, the priority is keeping the card compact and usable,
not squeezing more controls into every pill.

After that: candidate profiles, job-search goals, and explainable matching.
Address selection, maps, application timelines, and a desktop release are
later work—not features already available.

Tracer helps you organize and review applications. It won't submit them for you.
