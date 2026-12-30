# Together Android

Together Web remains available at https://bimocahyor.github.io/together-app/.

The Android build packages the same interface in Capacitor and adds a standalone Android location foreground service. When a user explicitly turns on sharing, the service continues location collection after the app screen is put in the background or the app task is dismissed, subject to Android permissions, power management, network availability, and device manufacturer behavior.

## Build APK

GitHub Actions builds the debug APK automatically after pushes to \`main\`.

1. Open the repository's Actions tab.
2. Select **Build Together Android APK**.
3. Open the latest successful run.
4. Download the \`together-android-debug\` artifact.
5. Extract the ZIP and install \`app-debug.apk\` on both Android phones.

The APK is a debug build for direct testing, not a Play Store release. A signed release build and Play Console declarations would be required before Play Store distribution.

## Location behavior

- The user must explicitly enable location sharing in Together.
- Android displays an ongoing notification while sharing is active.
- The notification includes a **Matikan berbagi** action.
- The native service sends coordinates directly to the existing Supabase \`couple_locations\` table and refreshes its own Supabase session as needed.
- The Web dashboard continues to use the same Supabase table, map, A/B markers, and status colors.
- Force-stopping the app from Android Settings, stopping it from the system's active-apps control, device shutdown/reboot, revoked location permissions, loss of network, or aggressive OEM battery management can interrupt updates. Continuous 24-hour GPS is not guaranteed.

## Privacy and battery

Location sharing is opt-in and visible through a persistent notification. The user should turn it off in Together or through the notification action when sharing is no longer needed. GPS updates consume battery; a moderate update interval and distance filter are used.
