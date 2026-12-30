# Together — A little space for us

Together is a responsive couple companion website and installable PWA. The current version connects two authenticated accounts to one private shared space using Supabase.

## v0.2 — private two-person beta

- Email/password authentication using Supabase Auth.
- Partner A creates a private space and a one-time invite code.
- Partner B joins with that code. Codes expire after 30 minutes and can only be used once.
- Database constraints allow at most two members per space: one Partner A and one Partner B.
- Shared app data is stored in a single JSONB row per couple and protected by Row Level Security.
- Realtime updates are enabled for shared data and pairing status.
- The current partner role is used for attribution in answers, savings entries, and memories.
- Existing check-ins, mood, deep-talk answers, games, shared savings ledger, memories and profile are synchronized through the shared payload.

## Supabase setup

1. Open the Supabase project for Together.
2. In **SQL Editor**, create a new query.
3. Copy all of `supabase/schema.sql`, paste it, and click **Run**.
4. Confirm the script completes successfully.
5. In **Authentication → URL Configuration**, add the GitHub Pages site URL as the Site URL and as an allowed redirect URL:
   `https://bimocahyor.github.io/together-app/`
6. Use the website to create the first account (Partner A). Create a space and share the invite code with Partner B.
7. Partner B creates their own account on a separate device/browser, signs in, and enters the invite code.

The browser config is stored in `supabase-config.js`. It contains only the project's URL and publishable key. Publishable keys are designed for public client applications; RLS must remain enabled and correctly configured. Never add a Supabase secret key or database password to this repository.

## Privacy model

- Anyone may open the public GitHub Pages URL, but the app shell remains behind authentication.
- A user can belong to only one couple because `couple_members.user_id` is the primary key.
- A couple has only two possible membership roles, A and B, with a unique constraint on each role.
- Pairing invitations are one-time, expire after 30 minutes, and are not readable directly by browser clients.
- Shared data can only be read or changed by a member of that couple, enforced by PostgreSQL RLS.
- The public publishable key is not an access-control boundary by itself. RLS and Auth enforce data privacy.

## Current limitations

- The current sync model writes a shared JSON snapshot. Near-simultaneous edits on both devices can overwrite one another; a future version should move high-activity items to separate relational tables.
- Pairing restricts a space to two user accounts. It does not yet enforce one physical device per account; each account could sign in on more than one device.
- Location sharing currently requests browser location permission but is not yet synchronized to the partner's map and cannot reliably run in the background for 24 hours.
- The shared savings feature is a manual ledger only; Together does not receive, hold, or transfer money. QRIS and e-wallet payouts are not implemented.
- Push notifications, media uploads and native background tracking are not implemented.

## Publish with GitHub Pages

The repository publishes the root static site through GitHub Actions. After committing changes, check the repository's Actions tab and open:
`https://bimocahyor.github.io/together-app/`

## Sync hardening update

After deploying the latest frontend, run `supabase/sync-hardening.sql` once in the Supabase SQL Editor. It creates the authenticated `merge_couple_data` RPC used for atomic deep-merge synchronization across both partners. Do not run it in a different Supabase project.

This update also makes mood, daily choices, check-ins, and kind notes partner-aware and visible on both devices. Existing check-ins are retained as the current account's historical entries where possible; new check-ins are stored separately for Partner A and Partner B.

For Android live location, install the latest APK on both devices. The app now distinguishes the Android foreground service running from a GPS fix successfully uploaded to Supabase. The location status area reports GPS wait and HTTP upload errors instead of showing an unverified active state.
