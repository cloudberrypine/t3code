import { useEffect, useState } from "react";

import {
  advanceMeshPlayback,
  meshAnimationClips,
  sampleMeshAnimation,
} from "@t3tools/client-runtime/polyzonia-animation";
import type { PolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";

const initial = (key: string) => ({
  key,
  id: "",
  time: 0,
  playing: false,
  loop: true,
  speed: 1,
});
/**
 * Playback state follows the mesh's clips, not the mesh object: an edit or a reload of the file
 * keeps the selected clip and its time while the clips stay the same.
 */
export function useMeshAnimation(mesh: PolyzoniaMesh) {
  const clips = meshAnimationClips(mesh);
  const key = clips.map((clip) => `${clip.id}\u0000${clip.label}\u0000${clip.duration}`).join("\n");
  const [stored, setStored] = useState(() => initial(key));
  const state = stored.key === key ? stored : initial(key);
  const clip = clips.find((item) => item.id === state.id) ?? null;
  const { playing, loop, speed } = state;
  const sample = clip ? sampleMeshAnimation(mesh, clip, state.time, loop) : null;
  // Primitives, so an edited or re-read mesh with the same clip keeps the loop running.
  const clipId = clip?.id ?? null;
  const duration = clip?.duration ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the playback clock on requestAnimationFrame while a clip plays.
  useEffect(() => {
    if (!playing || clipId === null) return;
    let frame: number | null = null;
    let last: number | null = null;
    const tick = (now: number) => {
      // Sample every display frame, just like scrubbing, using elapsed time for speed.
      if (last !== null) {
        const elapsed = ((now - last) / 1000) * speed;
        setStored((current) =>
          current.key !== key
            ? current
            : {
                ...current,
                ...advanceMeshPlayback(current.time, elapsed, duration, loop),
              },
        );
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    const syncVisibility = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      last = null;
      if (!document.hidden) frame = requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", syncVisibility);
    syncVisibility();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [key, playing, clipId, duration, loop, speed]);
  const update = (change: Partial<Omit<ReturnType<typeof initial>, "mesh">>) =>
    setStored((current) => ({ ...(current.key === key ? current : initial(key)), ...change }));
  return {
    ...state,
    clips,
    clip,
    sample,
    select: (id: string) => update({ id, time: 0, playing: false }),
    seek: (time: number) =>
      update({ time: Math.max(0, Math.min(clip?.duration ?? 0, time)), playing: false }),
    togglePlay: () => {
      if (clip) update({ playing: !playing, time: state.time >= clip.duration ? 0 : state.time });
    },
    setLoop: (loop: boolean) => update({ loop }),
    setSpeed: (speed: number) => update({ speed }),
  };
}
