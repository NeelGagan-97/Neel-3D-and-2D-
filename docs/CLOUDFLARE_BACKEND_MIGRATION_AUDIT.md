# BlueSpace Backend Migration Audit

**Branch:** `cloudflare-backend-migration`  
**Audit basis:** repository source reviewed on 2026-12-13  
**Status:** discovery/audit only; no runtime migration or production deployment performed.

## Executive summary

The current backend is an Express 4 / Node.js service in `server.ts`, paired with a Vite/React frontend and Supabase. It is not safe to move the whole Express server unchanged into a Cloudflare Worker: the server imports Node filesystem, OS, path, child-process and process-listener APIs, runs a Python conversion script, and serves the SPA itself in production.

The safest target is a staged split:
- Cloudflare Workers/Pages Functions for request/response APIs that fit the Workers runtime.
- Supabase Auth, Postgres and Storage remain the system of record initially.
- A separate compute service remains responsible for native/local drawing conversion that requires Python, filesystem access or native CAD tools.
- Durable background execution (for example Queuing/Workflow pattern) replaces in-process, fire-and-forget catalogue imports and startup migration tasks.
- Keep the existing Express service available as a rollback path until parity tests pass.

## Existing API inventory

| Area | Existing endpoints | Current responsibility | Migration notes |
|---|---|---|---|
| Health | `GET /api/health` | Service health response | Simple Worker route. |
| AI drawing | `GET /api/ai-drawing/status`, `POST /api/ai-drawing/analyze` | Gemini/Kimi provider status, validation, vision analysis, retries and JSON result | Worker-compatible in principle. Preserve provider selection, payload limits, schemas, retry/error behavior. Add/verify user authentication, rate limits and usage controls before exposing paid AI calls. |
| Local drawing importer | `GET /api/local-importer/capabilities`, `POST /api/local-importer/inspect`, `POST /api/local-importer/convert` | Python conversion engine; temp files; PDF, DWG/DXF and other drawing formats | Not a direct Workers port. Keep a separate isolated conversion runtime; Worker can authenticate, validate, dispatch and retrieve results. |
| CAD export | `GET /api/cad/capabilities`, `POST /api/cad/export-dxf`, `POST /api/cad/export-dwg` | DXF generation and native DWG engine capability/export | Inspect native engine requirements. DXF may be portable after dependency testing; native DWG needs compatible compute. |
| Catalogue read/admin | `GET /api/catalogue/central`, `GET /api/catalogue/diagnostics`, `GET /api/catalogue/migration-status`, `POST /api/catalogue/migrate-to-supabase` | Central catalogue, diagnostics and migration | Keep existing Supabase data. Retain current approved-user/admin authorization semantics. |
| Catalogue products | `GET /api/catalogue/images/:filename`, `POST /api/catalogue/images/upload`, `POST /api/catalogue/products`, `POST /api/catalogue/products/batch`, `DELETE /api/catalogue/products/:id` | Product image retrieval/upload and product create/batch/delete | Use Supabase Storage for images and Supabase DB for records. Verify image route authorization and caching before porting. |
| Manufacturers | `POST /api/catalogue/manufacturers`, `DELETE /api/catalogue/manufacturers/:slug` | Manufacturer create/update/delete | Preserve admin-only write checks. |
| Catalogue import | `GET /api/catalogue/import/cauvery/status`, `POST /api/catalogue/import/cauvery/start`, `POST /api/catalogue/import/cauvery/pause` | Long-running Cauvery catalogue import and pause/status state | Current background task/state is process-local. Move to durable job state and resumable worker/queue processing; do not rely on a Worker instance staying alive. |
| Cloud projects | `GET /api/projects/cloud-status`, `POST /api/projects/provision` | Supabase project storage status/provisioning | Preserve Super Admin-only provisioning and avoid running schema/storage provisioning automatically during deploy. |
| Employee management | `PATCH /api/admin/employees/:profileId`, `PATCH /api/admin/employees/:profileId/role`, `DELETE /api/admin/employees/:profileId` | Profile updates, role changes and account deletion | Port strict Supabase JWT + approved ADMIN/SUPER_ADMIN checks, self-delete and protected Super Admin safeguards unchanged. Role change remains Super Admin-only. |

## Runtime compatibility findings

### Node-only dependencies/operations found in `server.ts`
- `node:child_process` / `execFile` to launch Python conversion scripts.
- `node:fs/promises`, `node:os`, `node:path`, temporary directories and file cleanup.
- Node process environment and `app.listen()` server lifecycle.
- Express middleware and Vite middleware/static serving.

These prevent a direct copy of `server.ts` into a standard Workers runtime. The frontend/static hosting lifecycle should remain separate from API runtime.

## Security and reliability items to resolve before production

1. The AI drawing analysis and local importer route handlers shown in `server.ts` do not show an authentication check in the route itself. CORS is not authorization. Confirm intended access policy and enforce approved-user authentication plus rate/usage limits before migration.
2. Local conversion accepts large user-supplied files and launches Python tooling. Keep it isolated, resource-limited, authenticated, and protected from abuse.
3. Catalogue import is started as an in-process background promise and pause/status state is held by the server process. Use durable job state and resumable processing.
4. Startup provisioning/migration must not run as an incidental side effect of Worker deployment. Keep explicit, admin-authorized operations and sandbox-only verification.
5. Preserve all existing Supabase RLS policies and strict role checks; never trust client-supplied role headers or local storage.

## Recommended migration order

1. Build shared Worker request/auth helpers and tests, matching existing Supabase JWT and role semantics.
2. Port health and AI drawing status/analyze after authentication, quota and payload-limit behavior is specified.
3. Port catalogue read/write/image APIs while retaining the current Supabase schema, records and Storage objects.
4. Port employee management, including role-change and delete protections.
5. Replace the Cauvery import's process-local execution/status with a durable job workflow.
6. Connect local PDF/DWG/DXF conversion to a separate isolated compute service; do not remove existing conversion capability.
7. Port CAD export where runtime/dependency checks pass; retain a separate engine for native DWG if required.
8. Run regression tests against BlueSpace-Sandbox, compare behavior with Express, then stage a controlled cutover with rollback.

## Preservation / deployment guardrails

- Do not reset, truncate or recreate Supabase databases.
- Do not remove or overwrite existing users, roles, catalogue products, manufacturers, project assets or Storage files.
- Keep Production secrets and deployment settings unchanged during development.
- Use BlueSpace-Sandbox for integration tests.
- Do not merge to `main`, change production routing, or deploy until Neel explicitly approves.
- Keep the Express backend available until the Worker implementation passes parity and rollback checks.

## Current completion

- Branch `cloudflare-backend-migration` exists.
- Source inventory and initial compatibility/security review completed.
- This report is documentation only. No endpoint has been migrated and no production resource has been changed.
