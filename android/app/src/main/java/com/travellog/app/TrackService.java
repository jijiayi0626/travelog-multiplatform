package com.travellog.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.IBinder;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 轨迹记录前台服务：基于系统 LocationManager 持续采集 GPS/网络定位。
 * 每个轨迹点实时追加写入 filesDir/active_track.jsonl，进程被杀也能恢复已记录部分。
 */
public class TrackService extends Service {
    public static final String ACTION_START = "com.travellog.app.track.START";
    public static final String ACTION_STOP = "com.travellog.app.track.STOP";
    private static final String CHANNEL_ID = "travelog_track_record";
    private static final int NOTIF_ID = 42017;

    private static final Object LOCK = new Object();
    private static boolean active = false;
    private static boolean paused = false;
    private static String mode = "walk";
    private static long startedAt = 0;
    private static long pausedMs = 0;
    private static long pauseBeganAt = 0;
    private static double distanceMeters = 0;
    private static long lastFixAt = 0;
    private static Location lastAccepted = null;
    private static final List<JSONObject> points = new ArrayList<>();

    private LocationManager locationManager;
    private LocationListener listener;

    public static boolean isActive() {
        synchronized (LOCK) {
            return active;
        }
    }

    public static boolean isPaused() {
        synchronized (LOCK) {
            return paused;
        }
    }

    private static File pointsFile(Context ctx) {
        return new File(ctx.getFilesDir(), "active_track.jsonl");
    }

    private static File metaFile(Context ctx) {
        return new File(ctx.getFilesDir(), "active_track_meta.json");
    }

    public static boolean startRecording(Context ctx, String trackMode) {
        boolean hasPermission =
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasPermission) return false;
        synchronized (LOCK) {
            if (active) return false;
            mode = trackMode == null || trackMode.isEmpty() ? "walk" : trackMode;
            startedAt = System.currentTimeMillis();
            pausedMs = 0;
            pauseBeganAt = 0;
            distanceMeters = 0;
            lastFixAt = 0;
            lastAccepted = null;
            paused = false;
            points.clear();
            active = true;
        }
        try {
            File pf = pointsFile(ctx);
            if (pf.exists()) pf.delete();
            writeMeta(ctx);
        } catch (Exception ignored) {
            // 文件写入失败不阻塞内存采集
        }
        Intent intent = new Intent(ctx, TrackService.class).setAction(ACTION_START);
        try {
            ContextCompat.startForegroundService(ctx, intent);
            return true;
        } catch (Exception e) {
            synchronized (LOCK) {
                resetStateLocked();
            }
            deleteQuietly(pointsFile(ctx));
            deleteQuietly(metaFile(ctx));
            return false;
        }
    }

    public static boolean pauseRecording(Context ctx) {
        synchronized (LOCK) {
            if (!active || paused) return false;
            paused = true;
            pauseBeganAt = System.currentTimeMillis();
            writeMeta(ctx);
        }
        updateNotificationStatic(ctx, true);
        return true;
    }

    public static boolean resumeRecording(Context ctx) {
        synchronized (LOCK) {
            if (!active || !paused) return false;
            paused = false;
            pausedMs += Math.max(0, System.currentTimeMillis() - pauseBeganAt);
            pauseBeganAt = 0;
            writeMeta(ctx);
        }
        updateNotificationStatic(ctx, false);
        return true;
    }

    /** 结束记录并返回完整轨迹数据 */
    public static JSONObject stopRecording(Context ctx) {
        JSONObject result = new JSONObject();
        try {
            Intent stopIntent = new Intent(ctx, TrackService.class).setAction(ACTION_STOP);
            try {
                ctx.startService(stopIntent);
            } catch (Exception ignored) {
                // 部分 ROM 后台限制 startService 时直接走内部收尾
                TrackService running = instance;
                if (running != null) running.teardown();
            }

            synchronized (LOCK) {
                long endedAt = System.currentTimeMillis();
                long totalPaused = pausedMs + (paused && pauseBeganAt > 0 ? endedAt - pauseBeganAt : 0);
                long duration = Math.max(0, endedAt - startedAt - totalPaused);
                result.put("startedAt", startedAt);
                result.put("endedAt", endedAt);
                result.put("mode", mode);
                result.put("distanceMeters", Math.round(distanceMeters));
                result.put("durationMs", duration);
                result.put("points", new JSONArray(points));
                resetStateLocked();
            }
            deleteQuietly(pointsFile(ctx));
            deleteQuietly(metaFile(ctx));
            return result;
        } catch (JSONException e) {
            return null;
        }
    }

    /** 获取当前进行中的记录快照（含进程重启后从磁盘恢复） */
    public static JSONObject getActiveSnapshot(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            synchronized (LOCK) {
                boolean hasState = active && points.size() > 0;
                if (!active) {
                    // 尝试从磁盘恢复上次未正常结束的记录
                    restoreFromDiskIfAny(ctx);
                }
                long now = System.currentTimeMillis();
                long totalPaused = pausedMs + (paused && pauseBeganAt > 0 ? now - pauseBeganAt : 0);
                out.put("active", active);
                out.put("paused", paused);
                out.put("mode", mode);
                out.put("startedAt", startedAt);
                out.put("durationMs", active ? Math.max(0, now - startedAt - totalPaused) : 0);
                out.put("distanceMeters", Math.round(distanceMeters));
                out.put("pointCount", points.size());
                out.put("lastFixAt", lastFixAt);
                if (!hasState && active && points.size() == 0) {
                    // 刚开始还没点
                }
                JSONArray arr = new JSONArray();
                for (JSONObject p : points) arr.put(p);
                out.put("points", arr);
            }
        } catch (JSONException ignored) {
            // 忽略
        }
        return out;
    }

    private static void restoreFromDiskIfAny(Context ctx) {
        File pf = pointsFile(ctx);
        File mf = metaFile(ctx);
        if (!pf.exists() || !mf.exists()) return;
        try {
            BufferedReader metaReader = new BufferedReader(new InputStreamReader(new FileInputStream(mf), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = metaReader.readLine()) != null) sb.append(line);
            metaReader.close();
            JSONObject meta = new JSONObject(sb.toString());
            long mStartedAt = meta.optLong("startedAt", 0);
            // 只恢复 24 小时以内的记录，避免陈旧残留文件误恢复
            if (mStartedAt <= 0 || System.currentTimeMillis() - mStartedAt > 24 * 60 * 60 * 1000L) {
                deleteQuietly(pf);
                deleteQuietly(mf);
                return;
            }
            mode = meta.optString("mode", "walk");
            startedAt = mStartedAt;
            distanceMeters = 0;
            lastAccepted = null;
            points.clear();
            BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(pf), StandardCharsets.UTF_8));
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                try {
                    JSONObject obj = new JSONObject(line);
                    JSONObject p = new JSONObject();
                    double lat = obj.optDouble("lat");
                    double lng = obj.optDouble("lng");
                    p.put("lat", lat);
                    p.put("lng", lng);
                    p.put("t", obj.optLong("t", System.currentTimeMillis()));
                    if (obj.has("alt")) p.put("alt", obj.optDouble("alt"));
                    if (obj.has("speed")) p.put("speed", obj.optDouble("speed"));
                    appendAcceptedInternal(p);
                } catch (Exception ignored) {
                    // 跳过损坏行
                }
            }
            br.close();
            active = true;
            paused = true;
            pauseBeganAt = System.currentTimeMillis();
            pausedMs = 0;
        } catch (Exception ignored) {
            // 恢复失败保持未激活
        }
    }

    private static void writeMeta(Context ctx) {
        try {
            JSONObject meta = new JSONObject();
            meta.put("mode", mode);
            meta.put("startedAt", startedAt);
            FileOutputStream fos = new FileOutputStream(metaFile(ctx));
            fos.write(meta.toString().getBytes(StandardCharsets.UTF_8));
            fos.close();
        } catch (Exception ignored) {
            // 忽略
        }
    }

    private static void deleteQuietly(File f) {
        try {
            if (f.exists()) f.delete();
        } catch (Exception ignored) {
            // 忽略
        }
    }

    private static void appendAcceptedInternal(JSONObject p) throws JSONException {
        double lat = p.getDouble("lat");
        double lng = p.getDouble("lng");
        long t = p.optLong("t", System.currentTimeMillis());
        if (lastAccepted != null) {
            float[] results = new float[1];
            android.location.Location.distanceBetween(
                lastAccepted.getLatitude(),
                lastAccepted.getLongitude(),
                lat,
                lng,
                results
            );
            distanceMeters += results[0];
        }
        lastAccepted = new Location("track");
        lastAccepted.setLatitude(lat);
        lastAccepted.setLongitude(lng);
        lastAccepted.setTime(t);
        lastFixAt = t;
        points.add(p);
    }

    /** 追加定位点；返回是否被接受 */
    public static boolean addLocation(Context ctx, Location loc) {
        synchronized (LOCK) {
            if (!active || paused || loc == null) return false;
            if (loc.hasAccuracy() && loc.getAccuracy() > 60f) return false;
            long t = loc.getTime() > 0 ? loc.getTime() : System.currentTimeMillis();
            double lat = loc.getLatitude();
            double lng = loc.getLongitude();
            if (lastAccepted != null) {
                Location current = new Location("track");
                current.setLatitude(lat);
                current.setLongitude(lng);
                float d = current.distanceTo(lastAccepted);
                long dt = Math.abs(t - (long) lastAccepted.getTime());
                // 过滤抖动：移动不足 5 米且间隔不足 8 秒的漂移点丢弃
                if (d < 5f && dt < 8000L) return false;
                // 速度异常跳变（如 20 m/s 以上瞬移且间隔很短）丢弃
                if (dt > 0 && d / (dt / 1000.0) > 60.0 && dt < 15000L) return false;
                // 里程按合理步长累计（过密点不重复叠加）
                if (d < 1.5f) return false;
            }
            try {
                JSONObject p = new JSONObject();
                p.put("lat", round6(lat));
                p.put("lng", round6(lng));
                p.put("t", t);
                if (loc.hasAltitude()) p.put("alt", Math.round(loc.getAltitude() * 10.0) / 10.0);
                if (loc.hasSpeed()) p.put("speed", Math.round(loc.getSpeed() * 10.0) / 10.0);
                appendAcceptedInternal(p);
                // 用准确时间戳做间隔比较（appendAcceptedInternal 里用的是 Location 构造时间）
                lastAccepted.setTime(t);

                FileOutputStream fos = new FileOutputStream(pointsFile(ctx), true);
                fos.write((p.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                fos.close();
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private static double round6(double value) {
        return Math.round(value * 1000000.0) / 1000000.0;
    }

    private static void resetStateLocked() {
        active = false;
        paused = false;
        startedAt = 0;
        pausedMs = 0;
        pauseBeganAt = 0;
        distanceMeters = 0;
        lastFixAt = 0;
        lastAccepted = null;
        points.clear();
    }

    private static TrackService instance;

    private static void updateNotificationStatic(Context ctx, boolean isPaused) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification(ctx, isPaused, 0));
        } catch (Exception ignored) {
            // 忽略
        }
    }

    private static Notification buildNotification(Context ctx, boolean isPaused, long kmX10) {
        ensureChannel(ctx);
        Intent launch = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            ctx, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        int actionFlag = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        String title = isPaused ? "轨迹记录已暂停" : "正在记录旅行轨迹";
        String text = isPaused ? "点击打开旅记继续记录" : "旅记正在后台采集位置点，点击返回查看";

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE);

        if (isPaused) {
            Intent resume = new Intent(ctx, TrackService.class).setAction("com.travellog.app.track.RESUME");
            builder.addAction(0, "继续", PendingIntent.getService(ctx, 2, resume, actionFlag));
        } else {
            Intent pause = new Intent(ctx, TrackService.class).setAction("com.travellog.app.track.PAUSE");
            builder.addAction(0, "暂停", PendingIntent.getService(ctx, 1, pause, actionFlag));
        }
        Intent stop = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        builder.addAction(0, "去结束", PendingIntent.getActivity(ctx, 3, stop, actionFlag));
        return builder.build();
    }

    private static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "轨迹记录", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("记录运动与旅行轨迹时显示的前台服务通知");
        nm.createNotificationChannel(channel);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            // 停止定位采集与前台通知；轨迹数据保留在内存中，由 JS stopRecording 读取收尾
            teardown();
            stopSelf();
            return START_NOT_STICKY;
        }
        if ("com.travellog.app.track.PAUSE".equals(action)) {
            pauseRecording(this);
            return START_STICKY;
        }
        if ("com.travellog.app.track.RESUME".equals(action)) {
            resumeRecording(this);
            return START_STICKY;
        }

        synchronized (LOCK) {
            if (!active) {
                // 由系统重启恢复：读取文件
                restoreFromDiskIfAny(this);
                if (!active) {
                    stopSelf();
                    return START_NOT_STICKY;
                }
            }
        }

        try {
            Notification notification = buildNotification(this, paused, 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(this, NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIF_ID, notification);
            }
        } catch (Exception e) {
            try {
                startForeground(NOTIF_ID, buildNotification(this, paused, 0));
            } catch (Exception e2) {
                stopSelf();
                return START_NOT_STICKY;
            }
        }

        registerUpdates();
        return START_STICKY;
    }

    private void registerUpdates() {
        if (locationManager == null) return;
        if (listener != null) {
            try {
                locationManager.removeUpdates(listener);
            } catch (Exception ignored) {}
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        listener = new LocationListener() {
            @Override
            public void onLocationChanged(@NonNull Location location) {
                addLocation(TrackService.this, location);
            }

            @Override
            public void onProviderEnabled(@NonNull String provider) {}

            @Override
            public void onProviderDisabled(@NonNull String provider) {}
        };
        try {
            boolean gps = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            boolean network = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            if (gps) locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 3000L, 5f, listener, Looper.getMainLooper());
            if (network) locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000L, 8f, listener, Looper.getMainLooper());
        } catch (Exception ignored) {
            // 忽略
        }
    }

    private void teardown() {
        if (listener != null && locationManager != null) {
            try {
                locationManager.removeUpdates(listener);
            } catch (Exception ignored) {}
            listener = null;
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        teardown();
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
