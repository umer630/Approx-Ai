# Approx Bot Helpers task API

Approx Bot stays a separate product. It coordinates; Approx AI does approved work and reports back.

## How access works

1. The person opens **Settings → Helpers → Connect Approx Bot**, picks capabilities, and copies the link key (`apxh_…`). It is shown once and stored only as a SHA-256 hash.
2. Approx Bot creates a task with that key. The task names its capability, an optional project, and the exact files it may read.
3. The task waits as `awaiting_approval` until the person approves it in Approx AI. A link key can never approve.
4. Approx Bot calls `run`. Approx AI checks the files again, runs the real engine, and saves the result as a document.
5. Approx Bot reads back only the documents listed in that task's `output_refs`.

A link key is not a session. It cannot read chats, memory, settings, other files or any other API. Revoking a link stops the key and cancels its waiting tasks.

## Capabilities

| Capability | Engine | Status |
|---|---|---|
| research | Approx Research (web search, cited sources) | available |
| document | model router with the task's files attached | available |
| data | model router with the task's files attached | available |
| education | model router with the task's files attached | available |
| creative | model router (written content) | available |
| code, testing, deployment | not exposed to helpers yet | refused with `capability_not_available` |

## Task fields

`id`, `client_task_id` (Approx Bot's own id; a repeat returns the first task), `parent_task_id`, `helper {id, name}`, `capability`, `project_id`, `permissions {files}`, `input {text, refs}`, `output_refs`, `status` (awaiting_approval, approved, running, completed, failed, rejected, cancelled), `approval_state`, `attempts` / `max_attempts` (3), `retryable`, `error`, timestamps. Logs: `GET /api/helpers/v1/tasks/:id/logs`.

## Endpoints

Helper (Bearer `apxh_…`): `GET /api/helpers/v1/capabilities`, `POST /api/helpers/v1/tasks`, `GET /api/helpers/v1/tasks/:id`, `GET …/logs`, `POST …/run`, `POST …/retry`, `POST …/cancel`, `GET …/output`.

Person (signed in): `GET|POST /api/helpers/links`, `DELETE /api/helpers/links/:id`, `GET /api/helpers/tasks`, `GET /api/helpers/tasks/:id`, `POST /api/helpers/tasks/:id/decision`, `POST /api/helpers/tasks/:id/cancel`.

## Usage

Each model call made for a helper is recorded with source `approx-bot:<capability>`, so the usage dashboard can show Approx Bot's share separately.

## Database

Additive: new tables `helper_links`, `helper_tasks`, `helper_task_logs` (CREATE IF NOT EXISTS). No existing table changes.
