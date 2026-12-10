import { useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import "@/styles/boot-loader.css";

/**
 * The one full-screen loading screen: the globe orb and the word "Loading", centred on the whole window. It is what
 * index.html paints before React starts (the orb's still first frame, same classes, same file of rules), so going from the
 * splash to this and back is not visible. The auth check, the lazy page code, a feature gate and anything else that has to
 * cover the whole window use this; waiting INSIDE the app shell uses skeletons instead (see PageLoader).
 *
 * The orb is neutral (grey ink), so a white-label brand never shows a platform mark here. A person who prefers reduced
 * motion gets the orb as a still picture (the library does that itself).
 */
export function BootLoader({ label = "Loading" }: { label?: string }) {
  // The theme is read once, from the class index.html already set, so the orb's ink is right on its very first frame.
  const [dark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  return (
    <div className="gp-boot" role="status" aria-live="polite" data-testid="boot-loader">
      <ThinkingOrb state="searching" size={64} theme={dark ? "dark" : "light"} aria-hidden="true" />
      <span className="gp-boot-label">{label}</span>
    </div>
  );
}

export default BootLoader;
