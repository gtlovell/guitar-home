"use client";

import { useEffect } from "react";
import { useTransportStore } from "@/lib/transport/transport-store";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (tag === "INPUT") {
    const inputType = (target as HTMLInputElement).type;
    return inputType !== "button" && inputType !== "checkbox";
  }
  return false;
}

/**
 * Global studio keyboard shortcuts:
 * - Space: Play / Pause
 * - L: Toggle A/B loop
 * - [: Set loop start at playhead
 * - ]: Set loop end at playhead
 * - ArrowLeft / ArrowRight: Scrub -5s / +5s (hold Shift for +/-1s)
 * - M: Toggle metronome
 */
export function KeyboardShortcutsListener() {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;

      const store = useTransportStore.getState();

      if (event.code === "Space") {
        // Let focused buttons execute their own click without double-triggering Space
        if (event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        store.togglePlay();
        return;
      }

      const key = event.key;
      if (key === "l" || key === "L") {
        event.preventDefault();
        store.toggleLoop();
      } else if (key === "[") {
        event.preventDefault();
        store.setLoopStartAtPlayhead();
      } else if (key === "]") {
        event.preventDefault();
        store.setLoopEndAtPlayhead();
      } else if (key === "ArrowLeft") {
        event.preventDefault();
        store.scrubBy(event.shiftKey ? -1 : -5);
      } else if (key === "ArrowRight") {
        event.preventDefault();
        store.scrubBy(event.shiftKey ? 1 : 5);
      } else if (key === "m" || key === "M") {
        event.preventDefault();
        store.toggleMetronome();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return null;
}
