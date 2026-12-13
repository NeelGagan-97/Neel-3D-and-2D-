# Cloudflare central catalogue read route

## Route
- `GET /api/catalogue/central`
- Implemented by `functions/api/catalogue/central.ts`.
- Requires a valid Supabase session and an APPROVED employee profile.
- Uses the server-only `SUPABASE_SERVICE_ROLE_KEY` to read the existing `catalogue_products` and `catalogue_manufacturers` tables.
- Returns the same top-level response fields used by the current Express route: `ok`, `products`, `manufacturers`, `storageBackend`, and `updatedAt`.
- Product rows are mapped from the existing snake_case database columns to the camelCase application model.
- Product reads are paginated in batches of 1,000 and restricted to active records.

## Important parity note
This first Worker route is a database-backed read implementation. It returns active manufacturer rows stored in `catalogue_manufacturers` and calculates product counts/categories from active products. It does not yet reproduce the Express importer's synthetic 13-manufacturer baseline or local JSON snapshot fallback. The existing Express route remains the production-compatible fallback until full parity is tested.

## Not migrated in this phase
- Catalogue product create/update/batch/delete
- Manufacturer create/delete
- Image upload and local image serving
- Local snapshot migration and diagnostics
- Cauvery importer status/start/pause

These operations depend on filesystem snapshots, Node buffers/filesystem, process-local importer state, or other Node-specific behavior. They must be redesigned around Supabase Storage and durable job state before moving to Workers. No data migration or deletion is performed by this route.

## Required Worker secrets
Configure only in the Cloudflare preview environment, using the **BlueSpace-Sandbox** project:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Never expose the service-role key as a `VITE_*` variable or commit it to GitHub.
