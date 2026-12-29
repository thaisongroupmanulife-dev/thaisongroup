# Security Specification — Thái Sơn Group Cloud Sync

## Data Invariants
1. Default-deny catch-all blocks all unauthenticated and unmatched paths.
2. Only verified Google accounts (`request.auth.token.email_verified == true`) can access workspace data.
3. Bootstrapped Admin (`thaisongroupmanulife@gmail.com`) has full workspace access and exclusively controls the `/members` allowlist and destructive deletes.
4. Authorized members are verified server-side against `/workspaces/{workspaceId}/members/{memberId}` (`active == true` and `email == request.auth.token.email.lower()`).
5. Every `create` and `update` validates `isValidId()`, full entity schema (`hasAll` + `hasOnly`), string bounds, array bounds, immutable `createdAt`/`workspaceId`, and server timestamp `request.time`.
6. Every `list` rule evaluates `resource.data.workspaceId == workspaceId` together with membership/admin verification.

## Dirty Dozen Adversarial Payloads
1. Unauthenticated read on `/workspaces/thai_son_2027/kv_entries/k_1` -> DENIED.
2. Spoofed email (`email == "thaisongroupmanulife@gmail.com"`, `email_verified == false`) -> DENIED.
3. Non-member verified Google user reading `/workspaces/thai_son_2027/uploads` -> DENIED.
4. Member trying to add/promote themselves in `/workspaces/thai_son_2027/members/{id}` -> DENIED.
5. Shadow field injection (`extraAdmin: true`) on `kv_entries` create -> DENIED.
6. Invalid path ID containing spaces or > 128 chars -> DENIED.
7. Oversized `value` (> 700000 chars) on `kv_entries` write -> DENIED.
8. Forged `updatedByUid` not matching `request.auth.uid` -> DENIED.
9. Client-forged `updatedAt` timestamp != `request.time` -> DENIED.
10. Modifying immutable `createdAt` or `workspaceId` on update -> DENIED.
11. Invalid `key` not starting with `ts.` on `kv_entries` -> DENIED.
12. Member attempting to delete `kv_entries` or `uploads` without admin role -> DENIED.
