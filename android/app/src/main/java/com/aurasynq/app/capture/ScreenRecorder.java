package com.aurasynq.app.capture;

import android.annotation.SuppressLint;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.media.projection.MediaProjection;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;

/**
 * Records what the screen shows (H.264) together with the audio the app itself is playing
 * (AAC, Android 10+ playback capture) into one MP4. Both tracks are timed from the same clock
 * (System.nanoTime), so picture and sound stay in sync.
 */
public class ScreenRecorder {
    private static final String TAG = "AuraCapture";
    private static final int SAMPLE_RATE = 44100;
    private static final int CHANNELS = 2;

    private final MediaProjection projection;
    private final int width, height, dpi;
    private final File output;
    private final boolean withAudio;

    private MediaCodec videoCodec, audioCodec;
    private Surface inputSurface;
    private VirtualDisplay display;
    private AudioRecord audioRecord;
    private MediaMuxer muxer;
    private int videoTrack = -1, audioTrack = -1;
    private boolean muxerStarted = false;
    private long startUs = -1;
    private volatile boolean running = false;
    private Thread videoThread, audioThread;
    private final Object lock = new Object();

    public ScreenRecorder(MediaProjection projection, int width, int height, int dpi, File output, boolean withAudio) {
        this.projection = projection;
        this.width = width;
        this.height = height;
        this.dpi = dpi;
        this.output = output;
        this.withAudio = withAudio && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
    }

    public boolean hasAudio() { return audioRecord != null; }

    public void start() throws IOException {
        MediaFormat vf = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
        vf.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        vf.setInteger(MediaFormat.KEY_BIT_RATE, 4_500_000);
        vf.setInteger(MediaFormat.KEY_FRAME_RATE, 30);
        vf.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
        // keep producing frames while the picture is still (a static slide)
        vf.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000);
        videoCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        videoCodec.configure(vf, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        inputSurface = videoCodec.createInputSurface();
        videoCodec.start();

        muxer = new MediaMuxer(output.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

        if (withAudio) {
            try { setUpAudio(); } catch (Exception e) {
                Log.w(TAG, "No audio in this recording", e);
                releaseAudio();
            }
        }

        display = projection.createVirtualDisplay("AuraSynqAfterglow", width, height, dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, inputSurface, null, null);

        running = true;
        videoThread = new Thread(this::drainVideo, "AuraCapture-video");
        videoThread.start();
        if (audioRecord != null) {
            audioThread = new Thread(this::pumpAudio, "AuraCapture-audio");
            audioThread.start();
        }
    }

    @SuppressLint("MissingPermission") // RECORD_AUDIO is checked by the plugin before recording with audio
    private void setUpAudio() throws IOException {
        AudioPlaybackCaptureConfiguration config = new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build();
        AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build();
        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT);
        audioRecord = new AudioRecord.Builder()
                .setAudioFormat(format)
                .setBufferSizeInBytes(Math.max(min * 4, 16384))
                .setAudioPlaybackCaptureConfig(config)
                .build();
        if (audioRecord.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("AudioRecord not initialised");

        MediaFormat af = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, SAMPLE_RATE, CHANNELS);
        af.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
        af.setInteger(MediaFormat.KEY_BIT_RATE, 192_000);
        af.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384);
        audioCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
        audioCodec.configure(af, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        audioCodec.start();
        audioRecord.startRecording();
    }

    // ─── Muxing ───

    private void addTrack(boolean video, MediaFormat format) {
        synchronized (lock) {
            if (video) videoTrack = muxer.addTrack(format); else audioTrack = muxer.addTrack(format);
            boolean ready = videoTrack >= 0 && (audioRecord == null || audioTrack >= 0);
            if (ready && !muxerStarted) {
                muxer.start();
                muxerStarted = true;
                startUs = System.nanoTime() / 1000;
                // the first video sample written must be a key frame
                Bundle params = new Bundle();
                params.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
                try { videoCodec.setParameters(params); } catch (Exception ignored) {}
            }
        }
    }

    private long lastVideoUs = -1, lastAudioUs = -1;
    private boolean sawKeyFrame = false;

    private void write(boolean video, ByteBuffer data, MediaCodec.BufferInfo info) {
        synchronized (lock) {
            if (!muxerStarted || info.size == 0 || (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) return;
            if (video && !sawKeyFrame) {
                if ((info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) == 0) return;
                sawKeyFrame = true;
            }
            long pts = info.presentationTimeUs - startUs;
            if (pts < 0) return;
            if (video) { if (pts <= lastVideoUs) return; lastVideoUs = pts; }
            else { if (pts <= lastAudioUs) return; lastAudioUs = pts; }
            info.presentationTimeUs = pts;
            data.position(info.offset);
            data.limit(info.offset + info.size);
            muxer.writeSampleData(video ? videoTrack : audioTrack, data, info);
        }
    }

    // ─── Video ───

    private void drainVideo() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        boolean eos = false;
        while (!eos) {
            int index = videoCodec.dequeueOutputBuffer(info, 10_000);
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                addTrack(true, videoCodec.getOutputFormat());
            } else if (index >= 0) {
                ByteBuffer buffer = videoCodec.getOutputBuffer(index);
                if (buffer != null) write(true, buffer, info);
                videoCodec.releaseOutputBuffer(index, false);
                eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
            }
        }
    }

    // ─── Audio ───

    private void pumpAudio() {
        byte[] pcm = new byte[4096];
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long bytesPerSecond = SAMPLE_RATE * CHANNELS * 2L;
        boolean eosQueued = false, eos = false;
        while (!eos) {
            if (!eosQueued) {
                int in = audioCodec.dequeueInputBuffer(10_000);
                if (in >= 0) {
                    ByteBuffer buffer = audioCodec.getInputBuffer(in);
                    if (!running) {
                        audioCodec.queueInputBuffer(in, 0, 0, System.nanoTime() / 1000, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                        eosQueued = true;
                    } else {
                        int read = audioRecord.read(pcm, 0, Math.min(pcm.length, buffer.capacity()));
                        if (read > 0) {
                            // the samples just read started `read` bytes' worth of time ago
                            long pts = System.nanoTime() / 1000 - (read * 1_000_000L) / bytesPerSecond;
                            buffer.clear();
                            buffer.put(pcm, 0, read);
                            audioCodec.queueInputBuffer(in, 0, read, pts, 0);
                        } else {
                            audioCodec.queueInputBuffer(in, 0, 0, System.nanoTime() / 1000, 0);
                        }
                    }
                }
            }
            int out = audioCodec.dequeueOutputBuffer(info, 0);
            if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                addTrack(false, audioCodec.getOutputFormat());
            } else if (out >= 0) {
                ByteBuffer buffer = audioCodec.getOutputBuffer(out);
                if (buffer != null) write(false, buffer, info);
                audioCodec.releaseOutputBuffer(out, false);
                eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
            }
        }
    }

    // ─── Stop ───

    /** Finishes the file. Returns false when nothing usable was recorded. */
    public boolean stop() {
        running = false;
        try { videoCodec.signalEndOfInputStream(); } catch (Exception ignored) {}
        try { if (videoThread != null) videoThread.join(4000); } catch (InterruptedException ignored) {}
        try { if (audioThread != null) audioThread.join(4000); } catch (InterruptedException ignored) {}
        boolean ok;
        synchronized (lock) {
            ok = muxerStarted && sawKeyFrame;
            try { if (muxerStarted) muxer.stop(); } catch (Exception e) { ok = false; Log.w(TAG, "muxer stop", e); }
            try { muxer.release(); } catch (Exception ignored) {}
        }
        try { videoCodec.stop(); } catch (Exception ignored) {}
        try { videoCodec.release(); } catch (Exception ignored) {}
        releaseAudio();
        if (display != null) display.release();
        if (inputSurface != null) inputSurface.release();
        return ok;
    }

    private void releaseAudio() {
        try { if (audioRecord != null) { audioRecord.stop(); audioRecord.release(); } } catch (Exception ignored) {}
        try { if (audioCodec != null) { audioCodec.stop(); audioCodec.release(); } } catch (Exception ignored) {}
        audioRecord = null;
        audioCodec = null;
    }
}
