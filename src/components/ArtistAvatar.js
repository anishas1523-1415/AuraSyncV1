"use client";
// An artist's photo (from YouTube Music, cached on the device), or their initial on the aura
// gradient while it loads or when there's none.
import { useEffect, useState } from "react";
import { artistImage } from "@/lib/catalog";

export function useArtistImage(name) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (name) artistImage(name).then((u) => live && setUrl(u || null)).catch(() => {});
    return () => { live = false; };
  }, [name]);
  return url;
}

export default function ArtistAvatar({ name, className, style, size }) {
  const url = useArtistImage(name);
  const [failed, setFailed] = useState(false);
  const base = {
    width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0,
    background: "linear-gradient(135deg, #7c3aed, #db2777)", ...style,
  };
  if (!url || failed) {
    return (
      <div className={className} style={{ ...base, display: "grid", placeItems: "center", color: "rgba(255,255,255,0.9)", fontWeight: 800, fontSize: size ? size * 0.38 : "1.4rem" }}>
        {(name || "?").trim().slice(0, 1).toUpperCase()}
      </div>
    );
  }
  return <img src={url} alt="" className={className} style={base} onError={() => setFailed(true)} draggable={false} decoding="async" loading="lazy" />;
}
