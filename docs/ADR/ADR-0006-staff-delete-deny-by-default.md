# ADR-0006: Staff record deletion in the hosted portal is deny-by-default

## Status

Accepted

## Context

Claris Studio offers record deletion in its data views, and the hosted staff flow in the FM Web
runtime (SureForgeTech/sureforge-fm-data-api#809, part of #752) has a parity gap: staff can view
and edit records but cannot delete them. Deletion is destructive and irreversible, so the first
change must be a server-side boundary that provably issues no upstream delete, not a control.

The safe implementation hinges on one fact about the FileMaker Data API: the documented
[Delete Record endpoint](https://help.claris.com/en/data-api-guide/content/delete-record.html)
accepts a record id and no `modId` precondition. A read followed by a REST Delete cannot
compare-and-delete atomically: between the read that confirmed the caller's version and the
delete that follows, another edit can land, and the delete then removes a record the caller
never reviewed. No supported FileMaker-side operation is documented that closes that window.
Until one is validated on a disposable fixture by an authorized FileMaker integrator, any
server code that wired a read-then-delete pair would ship a false sense of a version check.

## Decision

Staff record deletion in the hosted portal is **deny-by-default**, enforced in the staff API
route (`runtime-next/app/api/staff/[id]/route.ts`) before any adapter runs:

1. **Default-off.** A deployment must explicitly opt in (`FMWEB_STAFF_DELETE_ENABLED=1`).
   Without the opt-in, every delete request is refused with 403. The opt-in is host-wide: it
   names no single view.
2. **Contract gate.** Even with the opt-in, the route refuses unless the delete contract
   holds. What the gate checks today: the host opted in, the caller's account may change
   records in this view (`role: edit` and staff changes allowed), the destination layout
   exists, the request carries a valid record id, and the request carries a `modId`. That
   `modId` comes from the caller, and the gate only checks that it is a string, so the gate
   does not establish the record's current version. The deciding condition — an atomic
   compare-and-delete capability upstream — is recorded as unmet. The gate is implemented as
   `staffDeleteRefusal` in `runtime-next/lib/filemaker-deploy.ts`; it returns the reason the
   contract is unmet, or `undefined` only when every condition holds.
3. **No staff delete ships yet.** The atomic compare-and-delete precondition is recorded as
   unmet in this revision, so the gate can never pass and no staff delete reaches FileMaker.
   The template does keep a preview-only delete path: the bridge client's `deleteRecord` and
   the layout runtime's Delete button. A deployment cannot reach it — the layout runtime
   page 404s in deploy mode and the bridge route refuses every route in deploy mode — and
   the staff screens render no delete control. Bulk and public deletion stay out of scope.

The delete contract for the future adapter is therefore: explicit per-view opt-in, a
server-confirmed permission, destination and record version, and one atomic FileMaker-side
compare-and-delete — validated by an authorized integrator on a disposable fixture before any
wiring or exposure. The gate as it stands meets none of the first three: its opt-in is
host-wide, its `modId` check confirms nothing against the server, and the compare-and-delete
is unavailable. An adapter has to meet the whole contract itself; the gate must not be read
as a partial implementation of it.

## Consequences

- No hosted staff flow, however configured or probed, can delete a FileMaker record today: the
  refusal happens before any adapter call, and synthetic tests assert the adapters stay cold.
- Later acceptance work (cancel, stale version, lost responses, repeated confirmation, related
  data impact) can build on the gate instead of retrofitting it.
- Deployments generated from an older template are refreshed by runtime template 48 and
  then answer a crafted delete request with the explicit 403 as well. A deployment whose
  managed files were edited is not refreshed and keeps answering 400 "Invalid request"; both
  refuse, so no behavior an operator relies on changes.
- When the atomic capability is validated, enabling deletion is a small, reviewable change:
  meet the contract, record the validated operation, and only then expose a control.
