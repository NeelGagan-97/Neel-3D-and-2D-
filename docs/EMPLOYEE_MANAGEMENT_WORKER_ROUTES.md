# Employee Management Worker Routes

The migration branch now contains Cloudflare Pages Function adapters for the existing employee-management operations:

- `PATCH /api/admin/employees/:profileId`
- `DELETE /api/admin/employees/:profileId`
- `PATCH /api/admin/employees/:profileId/role`

These adapters call the existing, already-established server-side mutation handlers in `src/server/adminEmployeeManagement.ts` rather than rewriting their business rules. The Worker request is authenticated through `verifyWorkerAccess`, which validates the bearer token with Supabase Auth and reads the caller's approved role from `employee_profiles`.

## Preserved safeguards

- Only approved ADMIN or SUPER_ADMIN callers reach employee edit/delete operations.
- ADMIN can manage EMPLOYEE accounts only; SUPER_ADMIN can manage ADMIN and EMPLOYEE accounts.
- The Super Admin role-change endpoint requires the verified Super Admin identity.
- Self-edit, self-delete and self-role-change are blocked by the existing mutation handlers.
- Super Admin profile is protected from edit/delete/demotion.
- Role assignment remains limited to ADMIN or EMPLOYEE; no Super Admin transfer.
- Existing profile/Auth synchronization, password update, rollback and orphan-profile cleanup logic remain in the existing mutation handlers.
- Request bodies are bounded before JSON parsing.

## Worker secrets

The Pages/Workers environment needs the matching project URL and server-only service role key:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Use the BlueSpace-Sandbox pair for preview. Never expose the service-role key through a `VITE_*` variable or commit it.

## Verification caveat

The routes are committed to the migration branch, but have not yet been deployed to a Cloudflare preview or run through integration tests. GitHub Actions execution has not yet been observed. Do not merge or deploy to production based solely on source commits.
