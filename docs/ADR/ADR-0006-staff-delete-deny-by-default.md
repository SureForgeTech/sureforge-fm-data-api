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
   Without the opt-in, every delete request is refused with 403.
2. **Contract gate.** Even with the opt-in, the route refuses unless the full delete contract
   holds: the caller's account may change records in this view (`role: edit` and staff changes
   allowed), the destination layout exists, a valid record id and the record's current version
   (`modId`) are confirmed server-side, and — the deciding condition — an atomic
   compare-and-delete capability exists upstream. The gate is implemented as
   `staffDeleteRefusal` in `runtime-next/lib/filemaker-deploy.ts`; it returns the reason the
   contract is unmet, or `undefined` only when every condition holds.
3. **No capability shipped yet.** The atomic compare-and-delete precondition is recorded as
   unmet in this revision, so the gate can never pass and no upstream delete function exists.
   No delete control is rendered anywhere in the template. Bulk and public deletion stay out
   of scope.

The delete contract for the future adapter is therefore: explicit per-view opt-in, a
server-confirmed permission, destination and record version, and one atomic FileMaker-side
compare-and-delete — validated by an authorized integrator on a disposable fixture before any
wiring or exposure.

## Consequences

- No hosted staff flow, however configured or probed, can delete a FileMaker record today: the
  refusal happens before any adapter call, and synthetic tests assert the adapters stay cold.
- Later acceptance work (cancel, stale version, lost responses, repeated confirmation, related
  data impact) can build on the gate instead of retrofitting it.
- Deployments generated from older templates answer a crafted delete request with 400 "Invalid
  request" rather than the explicit 403; both refuse, so no behavior an operator relies on
  changes.
- When the atomic capability is validated, enabling deletion is a small, reviewable change:
  meet the contract, record the validated operation, and only then expose a control.
