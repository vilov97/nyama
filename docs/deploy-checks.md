# After a deploy or an environment change

The site is a static bundle: `VITE_*` values are baked in at build time. A wrong
value does not fail the build. It ships, and every browser call fails.

This happened once: `VITE_SUPABASE_ANON_KEY` in Vercel differed from the real
key by one character. Builds were green, but on the live site the shop showed
"Could not load the shop." and nobody could sign in (Supabase answered
`401 Invalid API key`). Backend tests did not catch it because they called
Supabase with the correct key rather than the one inside the deployed bundle.

## What to check

1. Fetch the live page, find `/assets/index-*.js`, and pull the Supabase key out
   of that file.
2. Compare it with the project's anon key (Supabase dashboard, API keys).
3. Call the API **with the key taken from the bundle**:
   `GET /rest/v1/menu_items?select=id` must return 200 and the menu rows.
4. Open `/shop` in a browser and confirm the cuts are listed.

Changing an environment variable in Vercel does nothing until the next build,
so redeploy afterwards.

## Environment variables

| Name | Where it comes from |
|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key. Paste it, never retype it |
| `VITE_MAPTILER_KEY` | MapTiler browser key (see `dispatch-map.md`) |
