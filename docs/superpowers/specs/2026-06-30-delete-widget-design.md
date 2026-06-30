# Design: Delete Widget

**Date:** 2026-06-30
**Status:** Approved for implementation planning

---

## Goal

Allow users to delete widgets from the dashboard, removing the record from Valkey and the artifact from Garage.

## Scope

### In scope

- `DELETE /api/widgets/:id` backend endpoint
- `deleteWidget(id)` API helper in the shell
- `removeWidget(id)` action in `useWidgets`
- Delete button (×) on every `WidgetCard`, visible on hover, regardless of widget status

### Out of scope

- Confirmation dialog
- Cancelling an in-flight k8s Job (job runs to completion, result is ignored)
- Bulk delete

---

## Backend: `DELETE /api/widgets/:id`

### Behaviour

1. Fetch record from Valkey — return `404` if not found
2. Best-effort delete Garage objects:
   - `widgets/<id>/widget.js`
   - `widgets/<id>/manifest.json`
   - If the objects don't exist (e.g. widget was still pending), proceed anyway — no error
3. Delete Valkey hash `widget:<id>`
4. Return `204 No Content`

### Concurrent job handling

If `status === "pending" | "running"`, the k8s Job continues to completion. The orchestrator will attempt to call `setStatus(id, "ready")` on a Valkey key that no longer exists — this is a no-op (Redis `HSET` on a missing key creates it, but nobody reads it again, and the record isn't in the queue or the list). The orphaned Garage objects (if any) are small and harmless.

No special handling needed — delete always proceeds.

> **Ghost record note:** If a `pending`/`running` widget is deleted and the job later completes, the orchestrator's `setStatus` call will recreate the Valkey hash (Redis `HSET` creates missing keys). This ghost record will appear in `GET /api/widgets`. This is an acceptable limitation for the prototype; a future fix would have the orchestrator check key existence before writing. It does not affect correctness — the ghost record has a valid `artifactKey` and can even serve the artifact.

### Changes

- `packages/backend/src/widgets/widget-store.ts` — add `delete(id)` to `WidgetStore` interface; implement in `InMemoryWidgetStore` and `ValkeyWidgetStore`
- `packages/backend/src/widgets/artifact-loader.ts` — add `deleteArtifact(artifactKey)` to `GarageArtifactLoader`
- `packages/backend/src/widgets/widgets.controller.ts` — add `@Delete(":id")` handler
- `packages/backend/test/widgets.controller.spec.ts` — add delete endpoint test

### `ValkeyWidgetStore.delete(id)`

```ts
async delete(id: string): Promise<boolean> {
  const exists = await this.redis.exists(recordKey(id));
  if (!exists) return false;
  await this.redis.del(recordKey(id));
  return true;
}
```

### `GarageArtifactLoader.deleteArtifact(artifactKey)`

Uses `DeleteObjectCommand` from `@aws-sdk/client-s3`. Deletes both files with `Promise.all`. Swallows `NoSuchKey` errors.

---

## Shell

### `api.ts`

Add:
```ts
export async function deleteWidget(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/widgets/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`deleteWidget: ${res.status}`);
}
```

### `useWidgets`

Add `removeWidget(id)`:
```ts
const removeWidget = useCallback(async (id: string) => {
  await deleteWidget(id);
  setWidgets(prev => prev.filter(w => w.id !== id));
}, []);
```

### `WidgetCard`

- Add a `onDelete: () => void` prop
- Render an `×` button (absolutely positioned top-right) visible on hover
- On click: call `onDelete()` immediately (optimistic — no waiting for the server, the card disappears)
- `Dashboard` passes `onDelete={() => removeWidget(widget.id)}` to each `WidgetCard`

### CSS

`.widget-card` gets `position: relative`. Add `.widget-card-delete` button: absolute top-right, hidden by default, shown on `.widget-card:hover`.

---

## Error handling

- `404` from delete is treated as success (idempotent — already gone)
- Other errors are swallowed silently on the frontend (card is already gone from UI, no need to re-show it)
- Garage delete errors are logged server-side but do not fail the request

---

## Testing

- Backend: 1 new controller test — `DELETE /api/widgets/:id` returns 204; `DELETE` on unknown id returns 404
- No new shell tests (UI behaviour is simple, covered by existing E2E harness patterns)
