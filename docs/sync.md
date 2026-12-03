# Sync Service

`src/storage/sync/sync-service.ts`

## What it does

Bidirectional merge between IndexedDB (local) and the Solid Pod (remote). Runs on login, on a 10-minute auto-sync timer, and on demand via `manualSync()`.

## Correctness guarantees

- **Local saves.** A successful edit or deletion is durable on this device even if the
  Pod is unavailable. Pod requests run in the background. For overlapping edits of the
  same task on this device, the last committed local revision is the pending version.
  Edits of different tasks are independent. Saving the full task list captures its
  values together and commits them in one IndexedDB transaction.
- **Local reloads.** A read that began before a newer UI mutation or load cannot replace
  the newer state. This applies across views sharing the same task store. A current,
  successful empty read clears the view.
- **Acknowledgements.** A push acknowledges only its IndexedDB revision. A pull or
  deletion can change a local record only if it still matches the snapshot used to
  make that decision. An edit made during a remote deletion remains pending.
- **Deletes.** A successful local deletion hides the task immediately and, for a Pod
  resource, persists a tombstone until the remote deletion is confirmed. A deletion
  during first upload must still be applied if that upload succeeds. When the user
  deletes a task and its descendants, the local subtree deletion and surviving
  parent's relationship update commit together.
- **Network failures.** A failed or timed-out read cannot establish that a task was
  deleted. Failed writes retain pending work. An error for an individual document
  allows independent documents to sync before the pass reports the error. A transport
  failure ends the pass so a stalled Pod does not block each queued task in turn.
  Aborting a request cannot prove whether the Pod applied a write.
- **Sessions.** Views share a Pod service for the current session. A storage lookup
  from an earlier session cannot install its service after sign-out. Task models
  retain the engine they were loaded with, and an expired service cannot start
  another HTTP request. A Pod listing applies to local records in that task container
  and tasks still awaiting their first upload.

The existing conflict strategy governs the same task edited on different devices.
Field-level merges and exactly-once remote creation after an ambiguous write require
a protocol beyond the local revision checks. In-process ordering also cannot serialize
writers across tabs or browser contexts, even when they share IndexedDB.

### Verification

Use deferred promises for overlapping storage operations and fake timers for network
delays. A regression test should fail on the unwanted state transition before the fix
and assert which revision is visible locally, pending, or sent remotely after recovery.

## Sync algorithm

### Phase 1a — Push deletions

For each local tombstone (`syncStatus = 'deleted'`):
- If the task has a real URL (not `temp:`), attempt to delete it from the remote.
- On success (or if it was temp-only), remove the local record entirely.
- On failure, keep the tombstone so the next sync retries.

### Phase 1b — Push active local tasks

For each non-deleted local task:
- **New task** (`temp:` URL): create in remote, then update the local record to use the canonical Pod URL.
- **Exists in both, local is pending**: merge via `mergeAndUpdate` (see conflict resolution below). After a push succeeds, mark the version that was sent as synced.
- **Exists locally but not remotely**:
  - `syncStatus = 'synced'` → was deleted on another device; remove locally.
  - `syncStatus = 'pending'` → conflict; apply the configured strategy (default `local-wins` recreates the task remotely).

After a remote task is created or recreated, replace the old local record with the canonical Pod URL in a single IndexedDB transaction. If a newer version arrived during the push, carry it over to the new URL and sync it in a follow-up pass.

### Phase 2 — Pull remote tasks

For each remote task not already handled in Phase 1:
- **Not in local**: add to local and mark `synced`.
- **Both `synced`**: if remote `updatedAt` is newer, overwrite local.
- **Local `pending`**: already handled in Phase 1b; skip.

Sync updates and deletions compare the current IndexedDB record with the version read at the start of the pass. A newer edit stays pending, even if both writes have the same timestamp.

## Conflict resolution strategies

Configured at `SyncService` construction time (default: **`local-wins`**):

| Strategy | Behaviour |
|---|---|
| `local-wins` | Always push local to remote |
| `remote-wins` | Always pull remote to local |
| `last-write-wins` | Compare `lastModified` (local) vs `updatedAt` (remote); apply the newer |

## `syncStatus` state machine

```
New task created locally:
  [no entry] → syncStatus='pending', url='temp:<id>'

First sync (local-wins):
  pending + temp: URL → create remote → URL updated → syncStatus='synced'

Local modification:
  synced → user edits → syncStatus='pending'

Remote modification (during sync, both sides synced):
  synced + remote timestamp newer → update local → syncStatus='synced'

Remote deletion, no local changes:
  synced + missing remotely → delete local record

Remote deletion, local changes pending:
  pending + missing remotely + local-wins → recreate remotely → syncStatus='synced'
  pending + missing remotely + remote-wins → delete local record

Task deleted locally:
  any → syncStatus='deleted' (tombstone)
  next sync: tombstone → attempt remote delete → on success, delete local record
```

## Multi-device scenarios

**Scenario 1: Modified on two devices**

Device A and B both modify the same task offline:
1. Both have `syncStatus='pending'`.
2. Device A syncs first → pushes its version to remote (timestamp T1).
3. Device B syncs → Phase 1b: task exists in both, B is pending → `mergeAndUpdate`.
   - `local-wins`: B's version overwrites remote.
   - `last-write-wins`: whichever `lastModified` is later wins.
4. Device A syncs again → Phase 2: remote is now newer → pulls B's version.

**Scenario 2: Deleted on another device, no local changes**

1. Device A deletes task and syncs → task gone from Pod.
2. Device B has `syncStatus='synced'` (no local changes).
3. Device B syncs → Phase 1b: task is synced + missing remotely → delete locally.

**Scenario 3: Deleted on another device, local changes pending**

1. Device A deletes task and syncs.
2. Device B modified the task offline (`syncStatus='pending'`).
3. Device B syncs → Phase 1b: task is pending + missing remotely.
   - `local-wins` (default): task is recreated on the remote.
   - `remote-wins`: task is deleted locally.

**Scenario 4: New task on another device**

1. Device A creates and syncs a task.
2. Device B syncs → Phase 2: new remote task → save locally and mark synced.

## Singleton

`getSyncService(localStore)` returns a module-level singleton. The remote service is injected via `setRemoteService(service)` when authentication changes.

## Auto-sync

`startAutoSync(intervalMs)` / `stopAutoSync()` manage a `setInterval` timer. `useLocalFirstTasks` calls these when the Solid service appears/disappears. The interval is 10 minutes (`AUTO_SYNC_INTERVAL` in `useLocalFirstTasks.ts`). The `isAutoSyncRunning()` check prevents duplicate timers when multiple view instances exist.

## Write serialization

The sync service sends remote writes and tombstone deletions sequentially in a single
pass. A local deletion returns after IndexedDB commits. A background pass then sends
it to the Pod. Serializing writes on this client avoids overlap in Soukai's document
read and SPARQL update sequence (see the self-healing note below).

Local edits continue to save while the Pod is busy. Sync requests arriving during a pass
share the active promise and schedule a follow-up pass to pick up those edits.

## Rate limiting and fetch safety

The Pod rate-limits requests (it handles only a handful per second), so `SolidTaskService`
takes three precautions:

- **Rethrow, don't empty.** A failed remote fetch is **never** treated as an empty remote:
  `fetchTasks()` rethrows real errors and only returns `[]` when the task container itself is
  missing (HTTP 404). This is critical because the sync algorithm interprets an empty remote
  list as "every local synced task was deleted remotely" and would wipe local storage.
- **Bound retries and request time.** Reads retry HTTP 429/502/503/504 with `Retry-After`
  or exponential backoff. Writes retry HTTP 429. A gateway failure during a write is
  ambiguous, so the request wrapper surfaces it immediately. The 30-second deadline
  applies to a request and its retries, including the response body.
- **Check read status.** The fetch wrapper surfaces failed read responses other than
  HTTP 404 and rejects partial content. Deletion and repair use document-list queries
  scoped to a single URL so network errors propagate through Soukai.
- **Bound concurrency.** The Soukai engine is configured with `concurrentFetchBatchSize: 2` so
  document fetches are not fired ten-at-a-time.

## Self-healing of concurrent-update corruption

`crdt:updatedAt` (and the other single-valued fields of `Task`/`Metadata`) can end up with two
values when two updates race on the same document: Soukai deletes only the triples it read, so a
concurrently-inserted value survives. When loading fails because of this, `fetchTasks()` falls back
to:

1. Listing the task documents directly from the container (`ldp:contains`).
2. Loading each document individually.
3. On failure, detecting the duplicate values (`findStaleSingleValuedTriples`) and issuing a
   targeted `DELETE DATA` PATCH that removes the stale triples only, keeping the latest
   (or first) value.
4. Retrying the load.

This repairs existing corrupted Pod data in place and keeps unrelated triples (from other
applications sharing the document) untouched. Transport errors surface directly so a
throttled or stalled Pod does not trigger repair reads.
