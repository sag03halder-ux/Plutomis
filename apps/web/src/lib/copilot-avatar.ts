/** Settings of Xupy avatar (blobatar). Kept apart from the component so the seed and the gaze options can be tested without loading the library. */
import type { UseGazeOptions } from "@blobatar/react/gaze";

/** Stable per workspace: the same workspace and Xupy name always draw the same face. */
export const copilotAvatarSeed = (workspaceId: string | null | undefined, name: string): string => `${workspaceId ?? "workspace"}:${name.trim() || "Xupy"}`;

/** The eyes follow the pointer anywhere on the window; `travel` is in viewBox units (the face is 100 across). */
export const COPILOT_GAZE: UseGazeOptions = { travel: 7, lookAt: "pointer" };

/**
 * How Xupy looks: exactly the settings picked in blobatar's own tuner. The face is always the creature named "alain00", forced to the round
 * silhouette (the library also draws a droplet, a triangle and a hexagon) and to hue 225, a blue. No backdrop. It is the same for every workspace.
 */
export const COPILOT_FACE_NAME = "alain00";
export const COPILOT_LOOK = {
  traits: { shape: 0.11 },
  hue: 225,
} as const;
