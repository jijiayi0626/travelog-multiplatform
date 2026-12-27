package com.travellog.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * 轨迹前台记录插件：控制 TrackService 并把轨迹点以 JSON 形式返回给前端。
 * 注册名：TrackRecorder
 */
@CapacitorPlugin(name = "TrackRecorder")
public class TrackRecorderPlugin extends Plugin {

    @PluginMethod
    public void startTrack(PluginCall call) {
        String mode = call.getString("mode", "walk");
        boolean started = TrackService.startRecording(getContext(), mode);
        if (!started) {
            call.reject("已有正在进行的轨迹记录");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("mode", mode);
        call.resolve(ret);
    }

    @PluginMethod
    public void pauseTrack(PluginCall call) {
        boolean ok = TrackService.pauseRecording(getContext());
        JSObject ret = new JSObject();
        ret.put("paused", ok || TrackService.isPaused());
        call.resolve(ret);
    }

    @PluginMethod
    public void resumeTrack(PluginCall call) {
        boolean ok = TrackService.resumeRecording(getContext());
        JSObject ret = new JSObject();
        ret.put("resumed", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopTrack(PluginCall call) {
        JSONObject result = TrackService.stopRecording(getContext());
        if (result == null) {
            call.reject("结束轨迹记录失败");
            return;
        }
        try {
            JSObject ret = JSObject.fromJSONObject(result);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("轨迹数据序列化失败");
        }
    }

    @PluginMethod
    public void getActiveTrack(PluginCall call) {
        try {
            JSONObject snapshot = TrackService.getActiveSnapshot(getContext());
            call.resolve(JSObject.fromJSONObject(snapshot));
        } catch (Exception e) {
            call.resolve(new JSObject());
        }
    }
}
