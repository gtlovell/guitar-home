"""Offline MediaPipe Hands + single-camera fretboard edge/marker tracking (M14 / LOV-294)."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable


ProgressCallback = Callable[[int, str], None]


def _detect_fretboard_quad_cv(gray: Any) -> dict[str, Any]:
    """Detect top/bottom fretboard neck boundaries using vertical Sobel edge energy."""
    import numpy as np  # type: ignore[import-not-found]

    height, width = gray.shape[:2]
    if width < 32 or height < 24:
        return {
            "quad": {
                "nutTop": {"x": 0.08, "y": 0.34},
                "nutBottom": {"x": 0.08, "y": 0.68},
                "bridgeTop": {"x": 0.92, "y": 0.31},
                "bridgeBottom": {"x": 0.92, "y": 0.71},
            },
            "visibleFretStart": 0,
            "visibleFretEnd": 12,
            "confidence": 0.55,
            "source": "edge_marker_cv",
        }

    dy = np.abs(gray[2:, :].astype(np.float32) - gray[:-2, :].astype(np.float32))
    x_min = int(width * 0.06)
    x_mid = int(width * 0.5)
    x_max = int(width * 0.94)

    def scan_half(c0: int, c1: int) -> tuple[float, float, float]:
        row_energy = dy[:, c0:c1].mean(axis=1)
        top_lo, top_hi = int(height * 0.12), int(height * 0.52)
        top_y = top_lo + int(np.argmax(row_energy[top_lo:top_hi]))
        min_neck = max(10, int(height * 0.14))
        bot_lo = max(top_y + min_neck, int(height * 0.45))
        bot_hi = min(len(row_energy) - 1, int(height * 0.9))
        bot_y = bot_lo + int(np.argmax(row_energy[bot_lo:bot_hi]))
        strength = 0.5 * float(row_energy[top_y] + row_energy[bot_y])
        return (
            max(0.1, min(0.55, (top_y + 1) / height)),
            max(0.45, min(0.92, (bot_y + 1) / height)),
            strength,
        )

    l_top, l_bot, l_str = scan_half(x_min, x_mid)
    r_top, r_bot, r_str = scan_half(x_mid, x_max)
    strength = 0.5 * (l_str + r_str)
    conf = max(0.55, min(0.95, 0.5 + (strength - 6.0) / 40.0))

    return {
        "quad": {
            "nutTop": {"x": 0.08, "y": round(l_top, 4)},
            "nutBottom": {"x": 0.08, "y": round(l_bot, 4)},
            "bridgeTop": {"x": 0.92, "y": round(r_top, 4)},
            "bridgeBottom": {"x": 0.92, "y": round(r_bot, 4)},
        },
        "visibleFretStart": 0,
        "visibleFretEnd": 12,
        "confidence": round(conf, 3),
        "source": "mediapipe_calibrated",
    }


def analyze_practice_video(
    *,
    input_path: Path,
    target_fps: float = 12.0,
    on_progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """
    Runs offline MediaPipe Hands + single-camera fretboard tracking on a recorded video.
    Falls back cleanly when optional `cv2` or `mediapipe` packages are not installed.
    """
    if on_progress:
        on_progress(10, "Checking OpenCV & MediaPipe Hands backends")

    try:
        import cv2  # type: ignore[import-not-found]
        import mediapipe as mp  # type: ignore[import-not-found]
    except Exception:
        if on_progress:
            on_progress(100, "MediaPipe/OpenCV unavailable — delegating to browser CV tracker")
        return {
            "backend": "browser-cv-fallback",
            "device": "cpu",
            "fretboard": None,
            "frames": [],
            "duration_seconds": 0.0,
            "note": "Install mediapipe and opencv-python-headless in ml-worker for native MediaPipe Hands tracking.",
        }

    cap = cv2.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video file: {input_path.name}")

    native_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    if native_fps <= 1.0 or native_fps > 240.0:
        native_fps = 30.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    stride = max(1, int(round(native_fps / max(4.0, min(30.0, target_fps)))))

    if on_progress:
        on_progress(20, "Running offline MediaPipe Hands & fretboard edge detection")

    mp_hands = mp.solutions.hands
    frames_out: list[dict[str, Any]] = []
    fretboard_geom: dict[str, Any] | None = None
    frame_idx = 0

    try:
        with mp_hands.Hands(
            static_image_mode=False,
            max_num_hands=1,
            model_complexity=1,
            min_detection_confidence=0.45,
            min_tracking_confidence=0.45,
        ) as hands:
            while True:
                ok, bgr = cap.read()
                if not ok:
                    break

                if frame_idx % stride == 0:
                    time_sec = round(frame_idx / native_fps, 3)
                    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                    if fretboard_geom is None:
                        fretboard_geom = _detect_fretboard_quad_cv(gray)

                    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                    result = hands.process(rgb)

                    if result.multi_hand_landmarks:
                        lm_list = result.multi_hand_landmarks[0].landmark
                        conf = 0.85
                        if result.multi_handedness:
                            conf = float(result.multi_handedness[0].classification[0].score)
                        landmarks = [
                            {
                                "x": round(max(0.0, min(1.0, float(pt.x))), 4),
                                "y": round(max(0.0, min(1.0, float(pt.y))), 4),
                                "z": round(float(pt.z), 4),
                            }
                            for pt in lm_list
                        ]
                        frames_out.append(
                            {
                                "timeSec": time_sec,
                                "handDetected": True,
                                "handConfidence": round(conf, 3),
                                "landmarks": landmarks,
                            }
                        )
                    else:
                        frames_out.append(
                            {
                                "timeSec": time_sec,
                                "handDetected": False,
                                "handConfidence": 0.0,
                                "landmarks": [],
                            }
                        )

                    if on_progress and total_frames > 0:
                        pct = 20 + int(75 * min(1.0, frame_idx / total_frames))
                        on_progress(pct, f"Tracking frame {frame_idx}/{total_frames}")

                frame_idx += 1
    finally:
        cap.release()

    duration_seconds = round(frame_idx / native_fps, 3) if frame_idx > 0 else 0.0
    if on_progress:
        on_progress(98, "Finalizing MediaPipe Hands tracking output")

    return {
        "backend": "mediapipe-hands+cv",
        "device": "cpu",
        "fretboard": fretboard_geom,
        "frames": frames_out,
        "duration_seconds": duration_seconds,
    }
