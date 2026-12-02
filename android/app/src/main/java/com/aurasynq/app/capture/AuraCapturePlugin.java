package com.aurasynq.app.capture;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.media.MediaScannerConnection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.MediaStore;
import android.view.PixelCopy;
import android.view.View;
import android.view.Window;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Afterglow capture: an exact screenshot of what the app shows (PixelCopy of the window), and a
 * recording of the screen with the app's own sound (MediaProjection). Files are saved to the
 * gallery: Pictures/AuraSynq and Movies/AuraSynq.
 */
@CapacitorPlugin(
        name = "AuraCapture",
        permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "audio") }
)
public class AuraCapturePlugin extends Plugin {

    // ─── Screenshot ───

    @PluginMethod
    public void snapshot(PluginCall call) {
        String filename = call.getString("filename", "AuraSynq-Afterglow.png");
        Activity activity = getActivity();
        Window window = activity.getWindow();
        View decor = window.getDecorView();
        int w = decor.getWidth(), h = decor.getHeight();
        if (w == 0 || h == 0) { call.reject("Nothing to capture"); return; }
        Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            HandlerThread thread = new HandlerThread("AuraCapture-shot");
            thread.start();
            PixelCopy.request(window, bitmap, result -> {
                thread.quitSafely();
                if (result != PixelCopy.SUCCESS) { call.reject("Couldn't capture the screen (" + result + ")"); return; }
                saveBitmap(call, bitmap, filename);
            }, new Handler(thread.getLooper()));
        } else {
            activity.runOnUiThread(() -> {
                decor.draw(new Canvas(bitmap));
                new Thread(() -> saveBitmap(call, bitmap, filename)).start();
            });
        }
    }

    private void saveBitmap(PluginCall call, Bitmap bitmap, String filename) {
        try {
            File tmp = new File(getContext().getCacheDir(), filename);
            try (OutputStream out = new FileOutputStream(tmp)) { bitmap.compress(Bitmap.CompressFormat.PNG, 100, out); }
            bitmap.recycle();
            Uri uri = publish(getContext(), tmp, filename, "image/png", Environment.DIRECTORY_PICTURES);
            tmp.delete();
            JSObject ret = new JSObject();
            ret.put("uri", uri != null ? uri.toString() : null);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Couldn't save the image", e);
        }
    }

    // ─── Screen recording ───

    @PluginMethod
    public void startRecording(PluginCall call) {
        if (CaptureService.instance != null) { call.reject("Already recording"); return; }
        boolean audio = call.getBoolean("audio", true);
        if (audio && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "afterAudioPermission");
            return;
        }
        askForConsent(call);
    }

    @PermissionCallback
    private void afterAudioPermission(PluginCall call) {
        askForConsent(call); // without the permission the video is recorded silently
    }

    private void askForConsent(PluginCall call) {
        MediaProjectionManager manager = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        startActivityForResult(call, manager.createScreenCaptureIntent(), "afterConsent");
    }

    @ActivityCallback
    private void afterConsent(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("cancelled");
            return;
        }
        boolean audio = call.getBoolean("audio", true) && getPermissionState("audio") == PermissionState.GRANTED;
        View decor = getActivity().getWindow().getDecorView();
        int sw = decor.getWidth(), sh = decor.getHeight();
        int dpi = getContext().getResources().getDisplayMetrics().densityDpi;
        // 720 px wide keeps files shareable; height follows the screen's shape (even numbers for H.264)
        int width = 720;
        int height = Math.round(sh * (width / (float) sw)) & ~1;
        int scaledDpi = Math.max(120, Math.round(dpi * (width / (float) sw)));

        CaptureService.pendingListener = new CaptureService.Listener() {
            @Override public void onStarted(boolean withAudio) {
                JSObject ret = new JSObject();
                ret.put("audio", withAudio);
                ret.put("width", width);
                ret.put("height", height);
                call.resolve(ret);
            }
            @Override public void onFailed(String message) { call.reject(message); }
        };
        Intent intent = CaptureService.startIntent(getContext(), result.getResultCode(), result.getData(), width, height, scaledDpi, audio);
        ContextCompat.startForegroundService(getContext(), intent);
    }

    @PluginMethod
    public void stopRecording(PluginCall call) {
        CaptureService service = CaptureService.instance;
        if (service == null) { call.reject("Not recording"); return; }
        String filename = call.getString("filename", "AuraSynq-Afterglow.mp4");
        new Thread(() -> {
            File file = service.finish();
            if (file == null) { call.reject("Nothing was recorded"); return; }
            try {
                Uri uri = publish(getContext(), file, filename, "video/mp4", Environment.DIRECTORY_MOVIES);
                long size = file.length();
                file.delete();
                JSObject ret = new JSObject();
                ret.put("uri", uri != null ? uri.toString() : null);
                ret.put("bytes", size);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Couldn't save the video", e);
            }
        }).start();
    }

    @PluginMethod
    public void isRecording(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("recording", CaptureService.instance != null);
        call.resolve(ret);
    }

    // ─── Saving to the gallery (MediaStore on Android 10+, the public folder before) ───

    static Uri publish(Context context, File source, String filename, String mime, String baseDir) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, baseDir + "/AuraSynq");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri collection = mime.startsWith("video")
                    ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            Uri uri = resolver.insert(collection, values);
            if (uri == null) throw new IllegalStateException("MediaStore insert failed");
            try (InputStream in = new FileInputStream(source); OutputStream out = resolver.openOutputStream(uri)) {
                copy(in, out);
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri;
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(baseDir), "AuraSynq");
        if (!dir.exists()) dir.mkdirs();
        File target = new File(dir, filename);
        try (InputStream in = new FileInputStream(source); OutputStream out = new FileOutputStream(target)) { copy(in, out); }
        MediaScannerConnection.scanFile(context, new String[] { target.getAbsolutePath() }, new String[] { mime }, null);
        return Uri.fromFile(target);
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buffer = new byte[64 * 1024];
        int n;
        while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
    }
}
