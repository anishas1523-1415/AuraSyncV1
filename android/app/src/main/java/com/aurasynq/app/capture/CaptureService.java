package com.aurasynq.app.capture;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import java.io.File;

/**
 * Screen recording must run in a foreground service (Android 10+), and on Android 14+ the
 * projection may only be obtained after that service is in the foreground. This service holds the
 * projection and the recorder for the length of one Afterglow recording.
 */
public class CaptureService extends Service {
    private static final String TAG = "AuraCapture";
    private static final String CHANNEL = "aurasynq_capture";
    private static final int NOTIFICATION_ID = 4107;

    public interface Listener {
        void onStarted(boolean withAudio);
        void onFailed(String message);
    }

    static Listener pendingListener;
    static volatile CaptureService instance;

    private MediaProjection projection;
    private ScreenRecorder recorder;
    private File output;

    public static Intent startIntent(Context context, int resultCode, Intent data, int width, int height, int dpi, boolean audio) {
        Intent intent = new Intent(context, CaptureService.class);
        intent.putExtra("resultCode", resultCode);
        intent.putExtra("data", data);
        intent.putExtra("width", width);
        intent.putExtra("height", height);
        intent.putExtra("dpi", dpi);
        intent.putExtra("audio", audio);
        return intent;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        instance = this;
        goForeground();
        Listener listener = pendingListener;
        pendingListener = null;
        try {
            int resultCode = intent.getIntExtra("resultCode", Activity.RESULT_CANCELED);
            Intent data = intent.getParcelableExtra("data");
            MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            projection = manager.getMediaProjection(resultCode, data);
            if (projection == null) throw new IllegalStateException("Screen recording was not allowed");
            // Android 14+: a callback must be registered before the virtual display is created
            projection.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { Log.i(TAG, "projection stopped"); }
            }, new Handler(Looper.getMainLooper()));

            output = new File(getCacheDir(), "afterglow-recording.mp4");
            if (output.exists()) output.delete();
            recorder = new ScreenRecorder(projection,
                    intent.getIntExtra("width", 720), intent.getIntExtra("height", 1280), intent.getIntExtra("dpi", 320),
                    output, intent.getBooleanExtra("audio", true));
            recorder.start();
            if (listener != null) listener.onStarted(recorder.hasAudio());
        } catch (Exception e) {
            Log.e(TAG, "couldn't start recording", e);
            if (listener != null) listener.onFailed(e.getMessage() != null ? e.getMessage() : "Couldn't start recording");
            shutDown();
        }
        return START_NOT_STICKY;
    }

    /** Stops recording; returns the finished file, or null if nothing usable was recorded. */
    File finish() {
        boolean ok = recorder != null && recorder.stop();
        recorder = null;
        File file = ok ? output : null;
        shutDown();
        return file;
    }

    private void shutDown() {
        try { if (projection != null) projection.stop(); } catch (Exception ignored) {}
        projection = null;
        instance = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Afterglow recording", NotificationManager.IMPORTANCE_LOW));
        }
        Notification notification = new NotificationCompat.Builder(this, CHANNEL)
                .setContentTitle("Recording your Afterglow")
                .setContentText("Your year in sound, saved as a video")
                .setSmallIcon(getApplicationInfo().icon)
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @Override
    public void onDestroy() {
        if (recorder != null) { recorder.stop(); recorder = null; }
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    static DisplayMetrics metrics(Context context) {
        return context.getResources().getDisplayMetrics();
    }
}
