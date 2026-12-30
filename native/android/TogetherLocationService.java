package id.bimocahyor.together;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class TogetherLocationService extends Service implements LocationListener {
    public static final String ACTION_STOP = "id.bimocahyor.together.STOP_LOCATION_SHARING";
    private static final String TAG = "TogetherLocation";
    private static final String PREFS = "together_location_runtime";
    private static final String CHANNEL_ID = "together_location_channel";
    private static final int NOTIFICATION_ID = 73124;

    private LocationManager locationManager;
    private ScheduledExecutorService worker;
    private volatile Location lastLocation;
    private volatile double lastSpeedKmh = Double.NaN;
    private volatile boolean stopRequested = false;
    private boolean locationUpdatesStarted = false;
    private java.util.concurrent.ScheduledFuture<?> heartbeatTask = null;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        worker = Executors.newSingleThreadScheduledExecutor();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopRequested = true;
            stopSharingAndExit(startId);
            return START_NOT_STICKY;
        }

        if (!hasRequiredConfiguration()) {
            Log.e(TAG, "Missing stored Together session; stopping service.");
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        try {
            startAsForeground();
            markTracking(true);
            if (!locationUpdatesStarted) {
                startGpsUpdates();
                locationUpdatesStarted = true;
            }
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString("startup_state", "running")
                .putString("startup_error", "")
                .apply();
            if (worker != null && heartbeatTask == null) {
                heartbeatTask = worker.scheduleAtFixedRate(() -> {
                    Location current = lastLocation;
                    if (!stopRequested && current != null) uploadLocation(current, true);
                }, 30, 30, TimeUnit.SECONDS);
            }
        } catch (Exception error) {
            Log.e(TAG, "Unable to start GPS foreground service", error);
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString("startup_state", "failed")
                .putString("startup_error", error.getMessage() == null ? "Android gagal mengaktifkan GPS." : error.getMessage())
                .apply();
            markTracking(false);
            stopForeground(true);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    private boolean hasRequiredConfiguration() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        return !isBlank(prefs.getString("supabase_url", null)) &&
            !isBlank(prefs.getString("publishable_key", null)) &&
            !isBlank(prefs.getString("access_token", null)) &&
            !isBlank(prefs.getString("refresh_token", null)) &&
            !isBlank(prefs.getString("user_id", null)) &&
            !isBlank(prefs.getString("couple_id", null)) &&
            !isBlank(prefs.getString("role", null));
    }

    private void startAsForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification() {
        Intent openIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent contentIntent = null;
        if (openIntent != null) {
            openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            contentIntent = PendingIntent.getActivity(
                this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
        }

        Intent stopIntent = new Intent(this, TogetherLocationService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPendingIntent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? PendingIntent.getForegroundService(this, 1, stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.getService(this, 1, stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("Together · Lokasi sedang dibagikan")
            .setContentText("Lokasi perangkat ini dikirim secara live ke pasangan.")
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(android.R.drawable.ic_media_pause, "Matikan berbagi", stopPendingIntent);

        if (contentIntent != null) builder.setContentIntent(contentIntent);
        return builder.build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Berbagi lokasi Together", NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Menunjukkan bahwa lokasi perangkat sedang dibagikan kepada pasangan.");
        channel.setSound(null, null);
        channel.enableVibration(false);
        manager.createNotificationChannel(channel);
    }

    private void startGpsUpdates() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("Location permission has not been granted.");
        }

        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) throw new IllegalStateException("Location service is unavailable.");

        boolean requested = false;
        if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            locationManager.requestLocationUpdates(
                LocationManager.GPS_PROVIDER, 5000L, 5f, this, Looper.getMainLooper()
            );
            requested = true;
            requestOneFreshFix(LocationManager.GPS_PROVIDER);
            try {
                Location cached = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if (cached != null && lastLocation == null) onLocationChanged(cached);
            } catch (SecurityException ignored) {}
        }
        if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            locationManager.requestLocationUpdates(
                LocationManager.NETWORK_PROVIDER, 10000L, 15f, this, Looper.getMainLooper()
            );
            requested = true;
            requestOneFreshFix(LocationManager.NETWORK_PROVIDER);
            try {
                Location cached = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (cached != null && lastLocation == null) onLocationChanged(cached);
            } catch (SecurityException ignored) {}
        }
        if (!requested) throw new IllegalStateException("GPS atau layanan lokasi perangkat sedang nonaktif.");
    }

    @androidx.annotation.RequiresApi(api = Build.VERSION_CODES.R)
    private void requestOneFreshFix(String provider) {
        try {
            locationManager.getCurrentLocation(provider, null, getMainExecutor(), location -> {
                if (location != null && !stopRequested) onLocationChanged(location);
                else Log.i(TAG, "Waiting for first location fix from " + provider);
            });
        } catch (SecurityException error) {
            Log.w(TAG, "Permission denied requesting GPS fix from " + provider, error);
        } catch (Exception error) {
            Log.w(TAG, "Could not request fresh GPS fix from " + provider, error);
        }
    }

    @Override
    public void onLocationChanged(@NonNull Location location) {
        Location previous = lastLocation;
        lastLocation = new Location(location);

        if (location.hasSpeed()) {
            lastSpeedKmh = Math.max(0d, location.getSpeed() * 3.6d);
        } else if (previous != null) {
            long seconds = Math.max(1L, (location.getTime() - previous.getTime()) / 1000L);
            float[] distance = new float[1];
            Location.distanceBetween(
                previous.getLatitude(), previous.getLongitude(),
                location.getLatitude(), location.getLongitude(), distance
            );
            double speed = distance[0] / seconds * 3.6d;
            lastSpeedKmh = speed <= 260d ? Math.max(0d, speed) : Double.NaN;
        } else {
            lastSpeedKmh = Double.NaN;
        }

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        prefs.edit()
            .putLong("last_latitude_bits", Double.doubleToRawLongBits(location.getLatitude()))
            .putLong("last_longitude_bits", Double.doubleToRawLongBits(location.getLongitude()))
            .putLong("last_location_time", location.getTime())
            .putString("gps_state", "fix_received")
            .putString("last_location_provider", location.getProvider() == null ? "unknown" : location.getProvider())
            .putFloat("last_location_accuracy", location.hasAccuracy() ? location.getAccuracy() : -1f)
            .apply();

        if (worker != null && !stopRequested) worker.execute(() -> uploadLocation(lastLocation, true));
    }

    private void stopSharingAndExit(int startId) {
        removeLocationUpdates();
        locationUpdatesStarted = false;
        if (heartbeatTask != null) { heartbeatTask.cancel(false); heartbeatTask = null; }
        ScheduledExecutorService currentWorker = worker;
        Location current = lastLocation;
        if (currentWorker != null && current != null) {
            currentWorker.execute(() -> {
                uploadLocation(current, false);
                stopNow(startId);
            });
        } else {
            stopNow(startId);
        }
    }

    private void stopNow(int startId) {
        markTracking(false, true);
        stopForeground(true);
        stopSelf(startId);
    }

    private void uploadLocation(Location location, boolean sharing) {
        if (location == null) return;
        try {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            String baseUrl = trimSlash(prefs.getString("supabase_url", ""));
            String publishableKey = prefs.getString("publishable_key", "");
            String accessToken = ensureFreshAccessToken(baseUrl, publishableKey);
            if (isBlank(accessToken)) {
                prefs.edit().putInt("last_upload_status", -2)
                    .putString("last_upload_error", "Sesi Supabase tidak dapat diperbarui. Buka Together dan login kembali.")
                    .apply();
                return;
            }

            JSONObject body = new JSONObject();
            body.put("user_id", prefs.getString("user_id", ""));
            body.put("couple_id", prefs.getString("couple_id", ""));
            body.put("role", prefs.getString("role", ""));
            body.put("latitude", location.getLatitude());
            body.put("longitude", location.getLongitude());
            body.put("accuracy_m", location.hasAccuracy() ? location.getAccuracy() : JSONObject.NULL);
            body.put("speed_kmh", sharing && !Double.isNaN(lastSpeedKmh) ? lastSpeedKmh : JSONObject.NULL);
            body.put("heading_deg", location.hasBearing() ? location.getBearing() : JSONObject.NULL);
            body.put("is_sharing", sharing);
            body.put("updated_at", isoNow());

            String endpoint = baseUrl + "/rest/v1/couple_locations?on_conflict=user_id";
            HttpResult response = sendJson(endpoint, "POST", body, publishableKey, accessToken);
            if (response.status == 401) {
                String refreshed = refreshAccessToken(baseUrl, publishableKey);
                if (!isBlank(refreshed)) {
                    response = sendJson(endpoint, "POST", body, publishableKey, refreshed);
                }
            }
            prefs.edit()
                .putInt("last_upload_status", response.status)
                .putString("last_upload_error", response.status >= 200 && response.status < 300 ? "" : response.body)
                .putString("gps_state", response.status >= 200 && response.status < 300 ? "uploaded" : "upload_failed")
                .apply();
            if (response.status < 200 || response.status >= 300) {
                Log.w(TAG, "Supabase location update returned HTTP " + response.status + ": " + response.body);
            }
        } catch (Exception error) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putInt("last_upload_status", -1)
                .putString("last_upload_error", error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage())
                .apply();
            Log.w(TAG, "Location upload failed; the next GPS update/heartbeat will retry.", error);
        }
    }

    private String ensureFreshAccessToken(String baseUrl, String publishableKey) throws Exception {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String accessToken = prefs.getString("access_token", "");
        long expiresAt = prefs.getLong("expires_at", 0L);
        if (!isBlank(accessToken) && expiresAt > System.currentTimeMillis() + 120000L) return accessToken;
        return refreshAccessToken(baseUrl, publishableKey);
    }

    private String refreshAccessToken(String baseUrl, String publishableKey) throws Exception {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String refreshToken = prefs.getString("refresh_token", "");
        if (isBlank(refreshToken)) return null;

        JSONObject body = new JSONObject();
        body.put("refresh_token", refreshToken);
        HttpResult response = sendJson(
            baseUrl + "/auth/v1/token?grant_type=refresh_token",
            "POST", body, publishableKey, null
        );
        if (response.status < 200 || response.status >= 300) {
            Log.w(TAG, "Supabase token refresh failed with HTTP " + response.status);
            return null;
        }

        JSONObject json = new JSONObject(response.body);
        String accessToken = json.optString("access_token", "");
        String newRefreshToken = json.optString("refresh_token", refreshToken);
        long expiresIn = json.optLong("expires_in", 3600L);
        if (isBlank(accessToken)) return null;

        prefs.edit()
            .putString("access_token", accessToken)
            .putString("refresh_token", newRefreshToken)
            .putLong("expires_at", System.currentTimeMillis() + Math.max(60L, expiresIn - 120L) * 1000L)
            .apply();
        return accessToken;
    }

    private HttpResult sendJson(
        String endpoint, String method, JSONObject body, String publishableKey, String accessToken
    ) throws Exception {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(endpoint).openConnection();
            connection.setRequestMethod(method);
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(12000);
            connection.setDoInput(true);
            connection.setRequestProperty("apikey", publishableKey);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "application/json");
            if (!isBlank(accessToken)) connection.setRequestProperty("Authorization", "Bearer " + accessToken);
            if (endpoint.contains("/rest/v1/")) {
                connection.setRequestProperty("Prefer", "resolution=merge-duplicates,return=minimal");
            }
            connection.setDoOutput(true);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(bytes);
            }

            int status = connection.getResponseCode();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            StringBuilder response = new StringBuilder();
            if (stream != null) {
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) response.append(line);
                }
            }
            return new HttpResult(status, response.toString());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private String isoNow() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date());
    }

    private String trimSlash(String value) {
        if (value == null) return "";
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        return value;
    }

    private boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }

    private void markTracking(boolean value) {
        SharedPreferences.Editor editor = getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putBoolean("is_tracking", value);
        if (value) editor.putBoolean("user_stopped", false);
        editor.apply();
    }

    private void markTracking(boolean value, boolean userStopped) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putBoolean("is_tracking", value)
            .putBoolean("user_stopped", userStopped)
            .apply();
    }

    private void removeLocationUpdates() {
        if (locationManager != null) {
            try { locationManager.removeUpdates(this); } catch (SecurityException ignored) {}
        }
    }

    @Override
    public void onProviderDisabled(@NonNull String provider) {
        Log.w(TAG, "Location provider disabled: " + provider);
    }

    @Override
    public void onProviderEnabled(@NonNull String provider) {}

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Deliberately keep the started foreground service alive when the app task is dismissed.
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        removeLocationUpdates();
        if (heartbeatTask != null) { heartbeatTask.cancel(false); heartbeatTask = null; }
        if (worker != null) {
            worker.shutdown();
            worker = null;
        }
        markTracking(false);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private static final class HttpResult {
        final int status;
        final String body;
        HttpResult(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }
}
