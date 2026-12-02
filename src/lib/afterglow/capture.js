"use client";
// Exact captures of Afterglow as it appears on screen.
//   Phone: the native AuraCapture plugin (android/.../capture): a pixel copy of the window for
//   images, and a screen recording with the app's own sound for video. Both go to the gallery.
//   Website: html-to-image renders the story element for images; desktop browsers can record the
//   tab (getDisplayMedia) for video. Where neither works, the caller falls back to drawn cards.
import { registerPlugin } from "@capacitor/core";
import { isMobileApp } from "@/lib/api";
import { saveFile } from "./card";

const AuraCapture = isMobileApp ? registerPlugin("AuraCapture") : null;

export const canRecordScreen = () => !!AuraCapture
  || (typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad/i.test(navigator.userAgent));

// Two frames, so a style change (hidden buttons) is painted before the capture
export const nextPaint = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));

// An exact image of what's on screen. Resolves "saved" | "failed".
export async function captureScreen(element, filename) {
  if (AuraCapture) {
    try {
      await AuraCapture.snapshot({ filename });
      return "saved";
    } catch (e) {
      console.warn("AuraSynq: screenshot failed", e);
      return "failed";
    }
  }
  try {
    const { toBlob } = await import("html-to-image");
    const blob = await toBlob(element, {
      pixelRatio: Math.min(3, Math.max(2, window.devicePixelRatio || 2)),
      backgroundColor: "#05070f",
      cacheBust: false,
      // the YouTube player frame can't be drawn (another site); the cover under it is
      filter: (node) => node.tagName !== "IFRAME",
    });
    if (!blob) return "failed";
    return await saveFile(blob, filename, "Pictures/AuraSynq");
  } catch (e) {
    console.warn("AuraSynq: screenshot failed", e);
    return "failed";
  }
}

// A screen recording: start() asks the system/browser, stop() finishes and saves.
// start() rejects with message "cancelled" when the listener declines.
export function screenRecorder() {
  if (AuraCapture) {
    return {
      native: true,
      start: () => AuraCapture.startRecording({ audio: true }),
      stop: async (filename) => {
        await AuraCapture.stopRecording({ filename: `${filename}.mp4` });
        return "saved";
      },
    };
  }
  let stream = null;
  let recorder = null;
  const chunks = [];
  return {
    native: false,
    async start() {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 }, audio: true, preferCurrentTab: true, selfBrowserSurface: "include", systemAudio: "include",
        });
      } catch (e) {
        throw new Error("cancelled");
      }
      const types = ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];
      const type = types.find((t) => MediaRecorder.isTypeSupported?.(t)) || "";
      recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 6_000_000 });
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.start(500);
      return { audio: stream.getAudioTracks().length > 0 };
    },
    async stop(filename) {
      if (!recorder) return "failed";
      const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      const mime = (recorder.mimeType || "video/webm").split(";")[0];
      const blob = new Blob(chunks, { type: mime });
      return saveFile(blob, `${filename}.${mime.includes("mp4") ? "mp4" : "webm"}`, "Movies/AuraSynq");
    },
  };
}
