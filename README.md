# Together — A little space for us

Together is a responsive couple companion web app/PWA. It is designed for two consenting people to share daily check-ins, conversations, memories, goals and a transparent savings ledger.

## MVP package

The full source project is available in [Together-Couple-App-MVP.zip](./Together-Couple-App-MVP.zip). It contains the app files, PWA assets, Supabase schema and deployment documentation.

## Deploy to GitHub Pages

This repository includes a GitHub Actions workflow. It extracts the source archive and deploys the static app to GitHub Pages whenever `main` is updated.

1. Open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Pushes to `main` will trigger the workflow.
4. The site will be available at `https://bimocahyor.github.io/together-app/` after the first successful deployment.

## Demo and online mode

- Demo mode stores data in the current browser only. Switching Partner A/B is a local demonstration, not cross-device sync.
- Online mode requires a Supabase project. Run `together-app/supabase/schema.sql` in its SQL Editor, then set the public Project URL and anon/publishable key in `config.js` before deploying.
- Never put a Supabase `service_role` key in frontend code or this repository.

## Important limitations

- Web geolocation is permission-based and is not guaranteed to run continuously in the background. Reliable background location requires a native mobile app and explicit OS permissions.
- The savings feature is a manual shared ledger, not a bank account or stored-value wallet. QRIS and withdrawals are not implemented.
- The free hosting/backend tiers have usage limits and no paid-service SLA.

See the packaged README for setup and feature details.
