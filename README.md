# Together — A little space for us

Together is a responsive couple companion website and installable PWA. This first GitHub version is a **frontend demo**.

## Included in v0.1

- Responsive dashboard and mobile navigation.
- Daily check-in and mood picker.
- Daily Deep Talk and simple chemistry games.
- Shared-goal savings ledger with contribution history.
- Memories journal.
- Personal theme colors and dark appearance.
- Consent-based foreground geolocation.
- Local data backup/export and offline shell.

## Publish with GitHub Pages

1. Open **Settings → Pages** in this repository.
2. Set **Build and deployment → Source** to **GitHub Actions**.
3. The workflow publishes the root static site after each push to `main`.
4. Open `https://bimocahyor.github.io/together-app/` after the first successful deployment.

## Important scope and privacy notes

This version stores demo data in the current browser using localStorage. Partner A/B selectors are represented in forms, but this is **not** cross-device synchronization or an online account system.

The location control requires explicit browser permission and only runs while the page is active. It is not 24-hour background tracking. The savings ledger is a manual record only; the app does not receive, hold, or transfer money. QRIS, e-wallet payouts, online auth, pairing, realtime sync, cloud media and push notifications are not activated.

Never commit service-role keys or private credentials. The next integration step is to configure a Supabase Free project, add its SQL schema and public anon/publishable key, then test with two separate accounts and devices.
