package com.travellog.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.GnssStatus;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;

import java.util.List;

/**
 * 基于 Android 系统 LocationManager 的定位插件。
 * 不依赖 Google Play 服务（FusedLocationProvider），在无 GMS 设备（华为鸿蒙 / AOSP）上同样可用。
 * 额外提供定位诊断与 GNSS 卫星星座统计。
 */
@CapacitorPlugin(
    name = "SystemLocation",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        )
    }
)
@SuppressLint("NewApi") // GNSS 接口需 API 24+，startGnss 内已做运行时版本判断
public class SystemLocationPlugin extends Plugin {

    private LocationListener watchListener;
    private GnssStatus.Callback gnssCallback;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private LocationManager manager() {
        return (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
    }

    private boolean hasFine() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasCoarse() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocationPermission() {
        return hasFine() || hasCoarse();
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (hasLocationPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("location", call, "permissionCallback");
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasLocationPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        LocationManager lm = manager();
        JSObject ret = new JSObject();
        boolean gpsEnabled = false;
        boolean networkEnabled = false;
        boolean geocoderPresent = Geocoder.isPresent();
        boolean gnssSupported = getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_LOCATION_GPS);
        JSONArray providers = new JSONArray();
        if (lm != null) {
            try {
                gpsEnabled = lm.isProviderEnabled(LocationManager.GPS_PROVIDER);
                networkEnabled = lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
                List<String> enabled = lm.getProviders(true);
                for (String p : enabled) providers.put(p);
                if (!gnssSupported) gnssSupported = lm.getAllProviders().contains(LocationManager.GPS_PROVIDER);
            } catch (Exception ignored) {
                // 忽略厂商 ROM 异常
            }
        }
        ret.put("locationEnabled", gpsEnabled || networkEnabled);
        ret.put("gpsEnabled", gpsEnabled);
        ret.put("networkEnabled", networkEnabled);
        ret.put("fineGranted", hasFine());
        ret.put("coarseGranted", hasCoarse());
        boolean backgroundGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        ret.put("backgroundGranted", backgroundGranted);
        ret.put("geocoderPresent", geocoderPresent);
        ret.put("gnssSupported", gnssSupported);
        ret.put("providers", providers);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void getCurrent(PluginCall call) {
        if (!hasLocationPermission()) {
            call.reject("未授予定位权限");
            return;
        }
        LocationManager locationManager = manager();
        if (locationManager == null) {
            call.reject("系统定位服务不可用");
            return;
        }

        long maxAgeMs = call.getLong("maxAgeMs", 5 * 60 * 1000L);
        long timeoutMs = call.getLong("timeoutMs", 12000L);
        timeoutMs = Math.max(3000L, Math.min(timeoutMs, 30000L));

        Location best = bestLastKnown(locationManager);
        if (best != null && System.currentTimeMillis() - best.getTime() < maxAgeMs) {
            call.resolve(toResult(best));
            return;
        }
        requestSingle(call, timeoutMs, best);
    }

    private Location bestLastKnown(LocationManager lm) {
        Location best = null;
        try {
            for (String provider : lm.getProviders(true)) {
                Location last = lm.getLastKnownLocation(provider);
                if (last == null) continue;
                if (best == null || last.getTime() > best.getTime()) best = last;
            }
        } catch (Exception ignored) {
            // 忽略
        }
        return best;
    }

    private void requestSingle(PluginCall call, long timeoutMs, final Location fallback) {
        LocationManager locationManager = manager();
        if (locationManager == null) {
            call.reject("系统定位服务不可用");
            return;
        }

        final LocationListener[] holder = new LocationListener[1];
        final boolean[] done = new boolean[] { false };
        final Runnable[] timeoutTask = new Runnable[1];

        LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(@NonNull Location location) {
                if (done[0]) return;
                done[0] = true;
                mainHandler.removeCallbacks(timeoutTask[0]);
                cleanupListener(holder[0]);
                call.resolve(toResult(location));
            }

            @Override
            public void onProviderEnabled(@NonNull String provider) {}

            @Override
            public void onProviderDisabled(@NonNull String provider) {}
        };
        holder[0] = listener;

        timeoutTask[0] = new Runnable() {
            @Override
            public void run() {
                if (done[0]) return;
                done[0] = true;
                cleanupListener(holder[0]);
                Location last = fallback != null ? fallback : bestLastKnown(manager());
                if (last != null) {
                    call.resolve(toResult(last));
                } else {
                    call.reject("定位超时，未获取到坐标");
                }
            }
        };

        try {
            boolean hasNetwork = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            boolean hasGps = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            if (!hasNetwork && !hasGps) {
                call.reject("系统定位服务未开启，请在设置里打开定位");
                return;
            }
            if (hasNetwork) {
                locationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
            }
            if (hasGps) {
                locationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
            }
            mainHandler.postDelayed(timeoutTask[0], timeoutMs);
        } catch (SecurityException error) {
            call.reject("缺少定位权限");
        } catch (Exception error) {
            cleanupListener(listener);
            call.reject(error.getMessage() == null ? "定位失败" : error.getMessage());
        }
    }

    private void cleanupListener(LocationListener listener) {
        if (listener == null) return;
        try {
            LocationManager lm = manager();
            if (lm != null) lm.removeUpdates(listener);
        } catch (Exception ignored) {
            // 忽略
        }
    }

    @PluginMethod
    public void watch(PluginCall call) {
        if (!hasLocationPermission()) {
            call.reject("未授予定位权限");
            return;
        }
        LocationManager locationManager = manager();
        if (locationManager == null) {
            call.reject("系统定位服务不可用");
            return;
        }

        if (watchListener != null) {
            cleanupListener(watchListener);
            watchListener = null;
        }

        final long minTimeMs = Math.max(1000L, call.getLong("minTimeMs", 5000L));
        final float minDistanceM = Math.max(0f, call.getFloat("minDistanceM", 10f));

        LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(@NonNull Location location) {
                notifyListeners("locationChange", toResult(location));
            }

            @Override
            public void onProviderEnabled(@NonNull String provider) {}

            @Override
            public void onProviderDisabled(@NonNull String provider) {}
        };

        try {
            boolean hasNetwork = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            boolean hasGps = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            if (!hasNetwork && !hasGps) {
                call.reject("系统定位服务未开启，请在设置里打开定位");
                return;
            }
            if (hasNetwork) {
                locationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER, minTimeMs, minDistanceM, listener, Looper.getMainLooper());
            }
            if (hasGps) {
                locationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER, minTimeMs, minDistanceM, listener, Looper.getMainLooper());
            }
        } catch (SecurityException error) {
            call.reject("缺少定位权限");
            return;
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "定位失败" : error.getMessage());
            return;
        }

        watchListener = listener;
        JSObject ret = new JSObject();
        ret.put("watching", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearWatch(PluginCall call) {
        if (watchListener != null) {
            cleanupListener(watchListener);
            watchListener = null;
        }
        call.resolve();
    }

    @PluginMethod
    public void startGnss(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            call.reject("当前系统版本不支持 GNSS 状态监听（需 Android 7.0 及以上）");
            return;
        }
        if (!hasCoarse() && !hasFine()) {
            call.reject("未授予定位权限，无法读取卫星状态");
            return;
        }
        LocationManager lm = manager();
        if (lm == null) {
            call.reject("系统定位服务不可用");
            return;
        }
        if (gnssCallback == null) {
            gnssCallback = new GnssStatus.Callback() {
                @Override
                public void onSatelliteStatusChanged(@NonNull GnssStatus status) {
                    notifyListeners("gnssStatus", buildGnssObject(status));
                }

                @Override
                public void onStarted() {}

                @Override
                public void onStopped() {}
            };
            try {
                boolean registered = lm.registerGnssStatusCallback(gnssCallback, mainHandler);
                if (!registered) {
                    gnssCallback = null;
                    call.reject("系统不支持 GNSS 状态监听");
                    return;
                }
            } catch (SecurityException error) {
                gnssCallback = null;
                call.reject("缺少定位权限");
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("listening", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopGnss(PluginCall call) {
        unregisterGnss();
        call.resolve();
    }

    private void unregisterGnss() {
        if (gnssCallback == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        try {
            LocationManager lm = manager();
            if (lm != null) lm.unregisterGnssStatusCallback(gnssCallback);
        } catch (Exception ignored) {
            // 忽略
        }
        gnssCallback = null;
    }

    private JSObject buildGnssObject(GnssStatus status) {
        int total = status.getSatelliteCount();
        int used = 0;
        // 分组顺序：beidou, gps, galileo, glonass, qzss, sbas, navic, other
        int[] vis = new int[8];
        int[] inUse = new int[8];
        for (int i = 0; i < total; i++) {
            boolean isUsed = status.usedInFix(i);
            if (isUsed) used++;
            int group = 7;
            // getConstellationType 需 API 26+；常量数值为公开固定协议值：GPS=1 SBAS=2 GLONASS=3 QZSS=4 BEIDOU=5 GALILEO=6 IRNSS=7
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                int type = status.getConstellationType(i);
                switch (type) {
                    case 5: group = 0; break;
                    case 1: group = 1; break;
                    case 6: group = 2; break;
                    case 3: group = 3; break;
                    case 4: group = 4; break;
                    case 2: group = 5; break;
                    case 7: group = 6; break;
                    default: group = 7; break;
                }
            }
            vis[group]++;
            if (isUsed) inUse[group]++;
        }
        String[] keys = { "beidou", "gps", "galileo", "glonass", "qzss", "sbas", "navic", "other" };
        JSObject groups = new JSObject();
        for (int i = 0; i < keys.length; i++) {
            JSObject item = new JSObject();
            item.put("visible", vis[i]);
            item.put("used", inUse[i]);
            groups.put(keys[i], item);
        }
        JSObject ret = new JSObject();
        ret.put("satelliteCount", total);
        ret.put("usedInFixCount", used);
        ret.put("groups", groups);
        ret.put("timestamp", System.currentTimeMillis());
        return ret;
    }

    @Override
    protected void handleOnDestroy() {
        unregisterGnss();
        if (watchListener != null) {
            cleanupListener(watchListener);
            watchListener = null;
        }
        super.handleOnDestroy();
    }

    private JSObject toResult(Location location) {
        JSObject ret = new JSObject();
        ret.put("latitude", location.getLatitude());
        ret.put("longitude", location.getLongitude());
        ret.put("accuracy", location.hasAccuracy() ? location.getAccuracy() : -1);
        if (location.hasAltitude()) ret.put("altitude", location.getAltitude());
        if (location.hasSpeed()) ret.put("speed", location.getSpeed());
        ret.put("bearing", location.hasBearing() ? location.getBearing() : 0);
        ret.put("timestamp", location.getTime());
        ret.put("elapsedRealtimeMs", location.getElapsedRealtimeNanos() / 1000000L);
        ret.put("provider", location.getProvider() == null ? "" : location.getProvider());
        return ret;
    }
}
