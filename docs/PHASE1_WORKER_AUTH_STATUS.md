# Phase 1 — Worker Authentication Foundation

**Branch:** `cloudflare-backend-migration`

## Implemented

- `src/worker/auth.ts`: Cloudflare-runtime-compatible Supabase access-token verification and server-side employee profile/role lookup.
- `functions/api/worker/session.ts`: authenticated `GET /api/worker/session` endpoint returning only the verified caller identity and role.
- `tests/workerAuth.test.ts` and `tests/workerSession.test.ts`: unit tests for missing/invalid sessions, approved and pending users, role enforcement, spoofed role headers, Super Admin identity protection, and missing Worker secrets.
- `package.json`: `npm run test:worker` test command.
- `.github/workflows/worker-auth-tests.yml`: CI workflow for the Worker authentication tests.

## Required Cloudflare Worker secrets

Configure these only in the Cloudflare Pages/Workers project settings, never in source control or frontend `VITE_*` variables:

- `SUPABASE_URL`: the BlueSpace-Sandbox project URL for preview/development.
- `SUPABASE_SERVICE_ROLE_KEY`: the matching BlueSpace-Sandbox service-role secret.

Production must use its own matching values only when a production cutover is explicitly approved. Never mix a URL and key from different Supabase projects.

## Verification status

The GitHub files and commits have been verified. The tests have **not yet been executed** in a build environment; the CI workflow is intended to provide that execution result. Do not treat this phase as production-ready until CI passes and the route is deployed to a non-production preview for integration testing.

## Not changed

- No existing Express routes were removed or modified.
- No Supabase schema, records, users, roles, catalogue products, manufacturers or Storage objects were changed.
- No production secrets, domains, deployment settings or live routes were changed.
- No merge to `main` or production deployment was performed.

## Next work

After CI passes, add the same verified access helper to the first real migrated API route, then port employee-management operations while retaining the existing role hierarchy, self-delete protection and protected Super Admin safeguards.
