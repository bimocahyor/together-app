package id.bimocahyor.together;

import android.Manifest;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;

@CapacitorPlugin(
    name = "TogetherLocation",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION
            },
            alias = "location"
        )
    }
)
public class TogetherLocationPlugin extends Plugin {
    private static final String PREFS = "together_location_runtime";

    @PluginMethod
    public void startTracking(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermissionCallback");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void locationPermissionCallback(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("Izin lokasi diperlukan untuk membagikan lokasi Together.", "NOT_AUTHORIZED");
            return;
        }
        startService(call);
    }

    private void startService(PluginCall call) {
        String supabaseUrl = call.getString("supabaseUrl");
        String publishableKey = call.getString("publishableKey");
        String accessToken = call.getString("accessToken");
        String refreshToken = call.getString("refreshToken");
        String userId = call.getString("userId");
        String coupleId = call.getString("coupleId");
        String role = call.getString("role");

        if (isBlank(supabaseUrl) || isBlank(publishableKey) || isBlank(accessToken) ||
            isBlank(refreshToken) || isBlank(userId) || isBlank(coupleId) ||
            !("A".equals(role) || "B".equals(role))) {
            call.reject("Data akun atau ruang pasangan tidak lengkap.");
            return;
        }

        long expiresAt = call.getData().optLong("expiresAt", System.currentTimeMillis() + 3600000L);
        saveCredentials(
            getContext(), supabaseUrl, publishableKey, accessToken, refreshToken,
            expiresAt, userId, coupleId, role
        );
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit()
            .putString("startup_state", "starting")
            .putString("startup_error", "")
            .putLong("last_location_time", 0L)
            .putInt("last_upload_status", 0)
            .putString("last_upload_error", "")
            .apply();

        Intent intent = new Intent(getContext(), TogetherLocationService.class);
        try {
            ContextCompat.startForegroundService(getContext(), intent);
            new Thread(() -> {
                long deadline = System.currentTimeMillis() + 10000L;
                String state = "starting";
                String errorMessage = "";
                while (System.currentTimeMillis() < deadline) {
                    state = prefs.getString("startup_state", "starting");
                    errorMessage = prefs.getString("startup_error", "");
                    if ("running".equals(state) || "failed".equals(state)) break;
                    try { Thread.sleep(200L); } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                if (!"running".equals(state)) {
                    String message = !isBlank(errorMessage) ? errorMessage :
                        "Android belum mengonfirmasi layanan lokasi berjalan. Periksa izin lokasi dan GPS perangkat.";
                    call.reject(message, "LOCATION_SERVICE_NOT_RUNNING");
                    return;
                }
                JSObject result = new JSObject();
                result.put("started", true);
                result.put("running", true);
                result.put("message", "Layanan lokasi Android berhasil dimulai.");
                call.resolve(result);
            }, "TogetherLocationStartCheck").start();
        } catch (Exception error) {
            prefs.edit().putString("startup_state", "failed").putString("startup_error", error.getMessage()).apply();
            call.reject("Tidak dapat memulai layanan lokasi Android: " + error.getMessage());
        }
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        Intent intent = new Intent(getContext(), TogetherLocationService.class);
        intent.setAction(TogetherLocationService.ACTION_STOP);
        try {
            getContext().startService(intent);
        } catch (Exception error) {
            getContext().stopService(new Intent(getContext(), TogetherLocationService.class));
        }
        call.resolve();
    }

    @PluginMethod
    public void isTracking(PluginCall call) {
        JSObject result = new JSObject();
        result.put("running", isServiceRunning());
        call.resolve(result);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSObject result = new JSObject();
        result.put("running", isServiceRunning());
        result.put("startupState", prefs.getString("startup_state", "unknown"));
        result.put("startupError", prefs.getString("startup_error", ""));
        result.put("lastFixAt", prefs.getLong("last_location_time", 0L));
        result.put("lastLatitude", Double.longBitsToDouble(prefs.getLong("last_latitude_bits", Double.doubleToRawLongBits(Double.NaN))));
        result.put("lastLongitude", Double.longBitsToDouble(prefs.getLong("last_longitude_bits", Double.doubleToRawLongBits(Double.NaN))));
        result.put("lastProvider", prefs.getString("last_location_provider", ""));
        result.put("lastAccuracy", prefs.getFloat("last_location_accuracy", -1f));
        result.put("lastUploadStatus", prefs.getInt("last_upload_status", 0));
        result.put("lastUploadError", prefs.getString("last_upload_error", ""));
        call.resolve(result);
    }

    @PluginMethod
    public void checkLocationPermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", getPermissionState("location") == PermissionState.GRANTED);
        call.resolve(result);
    }

    @PluginMethod
    public void getSession(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSObject result = new JSObject();
        result.put("accessToken", prefs.getString("access_token", ""));
        result.put("refreshToken", prefs.getString("refresh_token", ""));
        result.put("expiresAt", prefs.getLong("expires_at", 0L));
        result.put("userStopped", prefs.getBoolean("user_stopped", false));
        call.resolve(result);
    }

    @PluginMethod
    public void updateCredentials(PluginCall call) {
        String accessToken = call.getString("accessToken");
        String refreshToken = call.getString("refreshToken");
        if (isBlank(accessToken) || isBlank(refreshToken)) {
            call.reject("Token sesi tidak lengkap.");
            return;
        }

        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor editor = prefs.edit()
            .putString("access_token", accessToken)
            .putString("refresh_token", refreshToken);

        long expiresAt = call.getData().optLong("expiresAt", System.currentTimeMillis() + 3600000L);
        editor.putLong("expires_at", expiresAt);

        String userId = call.getString("userId");
        String coupleId = call.getString("coupleId");
        String role = call.getString("role");
        String supabaseUrl = call.getString("supabaseUrl");
        String publishableKey = call.getString("publishableKey");
        if (!isBlank(userId)) editor.putString("user_id", userId);
        if (!isBlank(coupleId)) editor.putString("couple_id", coupleId);
        if (!isBlank(role)) editor.putString("role", role);
        if (!isBlank(supabaseUrl)) editor.putString("supabase_url", supabaseUrl);
        if (!isBlank(publishableKey)) editor.putString("publishable_key", publishableKey);
        editor.apply();
        call.resolve();
    }

    private boolean isServiceRunning() {
        ActivityManager manager = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        if (manager == null) return false;
        List<ActivityManager.RunningServiceInfo> services = manager.getRunningServices(Integer.MAX_VALUE);
        for (ActivityManager.RunningServiceInfo info : services) {
            if (TogetherLocationService.class.getName().equals(info.service.getClassName())) return true;
        }
        return false;
    }

    private static void saveCredentials(
        Context context, String url, String key, String accessToken, String refreshToken,
        long expiresAt, String userId, String coupleId, String role
    ) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("supabase_url", url)
            .putString("publishable_key", key)
            .putString("access_token", accessToken)
            .putString("refresh_token", refreshToken)
            .putLong("expires_at", expiresAt)
            .putString("user_id", userId)
            .putString("couple_id", coupleId)
            .putString("role", role)
            .putBoolean("is_tracking", true)
            .apply();
    }

    private boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }
}
