"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  Check,
  FileAudio2,
  Mic,
  Pencil,
  Play,
  Repeat,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import {
  STEM_KINDS,
  applyMuteGuitarPreset,
  applySoloGuitarPreset,
  buildWaveformPyramid,
  createDefaultStemMix,
  createSampleLessonDocument,
  midiToNoteName,
  snapLoopRangeToBars,
  type Attempt,
  type Loop,
  type Marker,
  type Song,
  type Stem,
  type StemKind,
  type StemMixStateMap,
  type StemSeparationModel,
  type TempoMap,
  type WaveformPyramid,
} from "@/core";
import { BeatGridPanel } from "@/components/studio/BeatGridPanel";
import {
  FretboardPreview,
  type FretboardMarker,
} from "@/components/studio/FretboardPreview";
import { StemMixerPanel } from "@/components/studio/StemMixerPanel";
import { WaveformViewer } from "@/components/studio/WaveformViewer";
import { decodeAudioArrayBuffer } from "@/lib/audio/audio-context";
import {
  getStudioPlaybackEngine,
  type PlaybackTrackSource,
} from "@/lib/audio/playback-engine";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import {
  getProcessingService,
  type ProcessingJobSnapshot,
  type TempoMapOverrideRequest,
} from "@/lib/processing/processing-service";
import {
  formatPreciseTimecode,
  formatTimecode,
  useTransportStore,
} from "@/lib/transport/transport-store";

interface SongListItem extends Song {
  markerCount?: number;
  loopCount?: number;
  takeCount?: number;
  stemCount?: number;
  hasTempoMap?: boolean;
}

interface SongAttemptItem extends Attempt {
  startOffsetSeconds?: number;
  calibratedLatencyMs?: number;
  sampleRate?: number;
}

interface SongDetailResponse {
  song: Song;
  sampleRate: number | null;
  markers: Marker[];
  loops: Loop[];
  attempts: SongAttemptItem[];
  stems?: Stem[];
  tempoMap?: TempoMap | null;
  peaks: WaveformPyramid | null;
}

function extractChannelsFromAudioBuffer(buffer: AudioBuffer): Float32Array[] {
  const count = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < count; ch += 1) {
    channels.push(buffer.getChannelData(ch));
  }
  return channels;
}

export default function SongsAndLessonsPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backingBufferRef = useRef<AudioBuffer | null>(null);
  const stemBuffersRef = useRef<Partial<Record<StemKind, AudioBuffer>>>({});

  const [songs, setSongs] = useState<SongListItem[]>([]);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [activeSong, setActiveSong] = useState<Song | null>(null);
  const [activeSampleRate, setActiveSampleRate] = useState<number | null>(null);
  const [activePeaks, setActivePeaks] = useState<WaveformPyramid | null>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [loops, setLoops] = useState<Loop[]>([]);
  const [takes, setTakes] = useState<SongAttemptItem[]>([]);

  // M3: 6-stem separation & mixer state
  const [stems, setStems] = useState<Stem[]>([]);
  const [stemMix, setStemMix] = useState<StemMixStateMap>(() =>
    createDefaultStemMix(),
  );
  const [useStemPlayback, setUseStemPlayback] = useState(false);
  const [selectedStemModel, setSelectedStemModel] =
    useState<StemSeparationModel>("htdemucs_6s");
  const [stemJob, setStemJob] = useState<ProcessingJobSnapshot | null>(null);
  const [isDecodingStems, setIsDecodingStems] = useState(false);

  // M3: Beat grid & TempoMap state
  const [tempoMap, setTempoMap] = useState<TempoMap | null>(null);
  const [beatJob, setBeatJob] = useState<ProcessingJobSnapshot | null>(null);
  const [snapLoopToBars, setSnapLoopToBars] = useState(true);

  // Import state
  const [importSourceType, setImportSourceType] = useState<"file" | "suno">("file");
  const [importArtist, setImportArtist] = useState("");
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isLoadingSong, setIsLoadingSong] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Marker & Loop inline creation / rename states
  const [newMarkerName, setNewMarkerName] = useState("");
  const [editingMarkerId, setEditingMarkerId] = useState<string | null>(null);
  const [editingMarkerName, setEditingMarkerName] = useState("");

  const [newLoopLabel, setNewLoopLabel] = useState("");
  const [editingLoopId, setEditingLoopId] = useState<string | null>(null);
  const [editingLoopLabel, setEditingLoopLabel] = useState("");
  const [editingLoopSpeed, setEditingLoopSpeed] = useState(80);

  // Multi-track aligned take playback overlay state
  const [activeTakeId, setActiveTakeId] = useState<string | null>(null);
  const [backingGain, setBackingGain] = useState(1);
  const [takeGain, setTakeGain] = useState(1);
  const [diArmed, setDiArmed] = useState(false);

  // Transport store bindings
  const currentTime = useTransportStore((s) => s.currentTime);
  const duration = useTransportStore((s) => s.duration);
  const speed = useTransportStore((s) => s.speed);
  const loopEnabled = useTransportStore((s) => s.loopEnabled);
  const loopStart = useTransportStore((s) => s.loopStart);
  const loopEnd = useTransportStore((s) => s.loopEnd);
  const bpm = useTransportStore((s) => s.bpm);
  const isRecordingTake = useTransportStore((s) => s.isRecordingTake);
  const timeStretchReady = useTransportStore((s) => s.timeStretchReady);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const mlWorkerStatus = useTransportStore((s) => s.mlWorkerStatus);

  const loadTrack = useTransportStore((s) => s.loadTrack);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);
  const seek = useTransportStore((s) => s.seek);
  const setSpeed = useTransportStore((s) => s.setSpeed);
  const setPlaying = useTransportStore((s) => s.setPlaying);
  const setAudioEngineStatus = useTransportStore((s) => s.setAudioEngineStatus);
  const setRecordingTake = useTransportStore((s) => s.setRecordingTake);
  const setActiveTempoMap = useTransportStore((s) => s.setActiveTempoMap);

  const sampleLesson = useMemo(() => createSampleLessonDocument(), []);
  const fretboardMarkers: FretboardMarker[] = useMemo(
    () =>
      sampleLesson.notes.map((note) => ({
        string: note.string as 1 | 2 | 3 | 4 | 5 | 6,
        fret: note.fret,
        label: note.leftFinger ? String(note.leftFinger) : String(note.fret),
        role: note.techniques.includes("bend")
          ? "bend"
          : note.midiPitch % 12 === 2
            ? "root"
            : "chord_tone",
      })),
    [sampleLesson],
  );

  // Keep DI armed badge synced with singleton manager
  useEffect(() => {
    setDiArmed(getDryDiInputManager().isArmed());
  }, []);

  const fetchSongsList = useCallback(async (): Promise<SongListItem[]> => {
    const res = await fetch("/api/songs", { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as { songs: SongListItem[] };
    setSongs(data.songs);
    return data.songs;
  }, []);

  const decodeAndLoadStems = useCallback(
    async (
      songId: string,
      stemRecords: readonly Stem[],
      mix: StemMixStateMap,
    ): Promise<boolean> => {
      if (stemRecords.length === 0) return false;
      setIsDecodingStems(true);
      try {
        const service = getProcessingService();
        const decodedEntries = await Promise.all(
          stemRecords.map(async (stem) => {
            const res = await fetch(service.getStemAudioUrl(songId, stem.id), {
              cache: "no-store",
            });
            if (!res.ok) {
              throw new Error(`Failed to fetch ${stem.kind} stem audio`);
            }
            const buf = await decodeAudioArrayBuffer(await res.arrayBuffer());
            return [stem.kind, buf] as const;
          }),
        );

        const nextMap: Partial<Record<StemKind, AudioBuffer>> = {};
        const tracks: PlaybackTrackSource[] = [];
        for (const [kind, buf] of decodedEntries) {
          nextMap[kind] = buf;
          const ch = mix[kind];
          tracks.push({
            id: `stem-${kind}`,
            name: `${kind.charAt(0).toUpperCase()}${kind.slice(1)} Stem`,
            buffer: buf,
            gain: ch.gain,
            muted: ch.muted,
            solo: ch.solo,
          });
        }
        stemBuffersRef.current = nextMap;

        const engine = getStudioPlaybackEngine();
        const wasPlaying = engine.isCurrentlyPlaying();
        const savedPos = engine.getPlaybackTimeSeconds();
        const loaded = await engine.loadTracks(tracks);
        setAudioEngineStatus({
          hasLoadedAudio: true,
          timeStretchReady: loaded.usingSignalsmithWorklet,
        });
        if (wasPlaying) {
          await engine.play(savedPos);
        } else {
          engine.seek(savedPos);
        }
        return true;
      } finally {
        setIsDecodingStems(false);
      }
    },
    [setAudioEngineStatus],
  );

  const selectSong = useCallback(
    async (songId: string) => {
      setIsLoadingSong(true);
      setErrorMessage(null);
      setActiveTakeId(null);
      setStemJob(null);
      setBeatJob(null);
      stemBuffersRef.current = {};

      try {
        const res = await fetch(`/api/songs/${songId}`, { cache: "no-store" });
        if (!res.ok) {
          throw new Error("Could not load song details from SQLite");
        }
        const detail = (await res.json()) as SongDetailResponse;
        setSelectedSongId(songId);
        setActiveSong(detail.song);
        setActiveSampleRate(detail.sampleRate);
        setMarkers(detail.markers);
        setLoops(detail.loops);
        setTakes(detail.attempts);
        setActivePeaks(detail.peaks);

        const loadedStems = detail.stems ?? [];
        const loadedTempoMap = detail.tempoMap ?? null;
        const freshMix = createDefaultStemMix();
        setStems(loadedStems);
        setStemMix(freshMix);
        setTempoMap(loadedTempoMap);
        setActiveTempoMap(loadedTempoMap);

        // Fetch audio bytes & decode for Web Audio playback engine
        const audioRes = await fetch(`/api/songs/${songId}/audio`, {
          cache: "no-store",
        });
        if (!audioRes.ok) {
          throw new Error("Stored audio asset is unavailable");
        }
        const arrayBuf = await audioRes.arrayBuffer();
        const audioBuffer = await decodeAudioArrayBuffer(arrayBuf);
        backingBufferRef.current = audioBuffer;
        setActiveSampleRate(audioBuffer.sampleRate);

        let peaks = detail.peaks;
        if (!peaks) {
          peaks = buildWaveformPyramid(
            extractChannelsFromAudioBuffer(audioBuffer),
            audioBuffer.sampleRate,
          );
          setActivePeaks(peaks);
          void fetch(`/api/songs/${songId}/peaks`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(peaks),
          });
        }

        let loadedTimeStretch = false;
        if (loadedStems.length > 0) {
          await decodeAndLoadStems(songId, loadedStems, freshMix);
          setUseStemPlayback(true);
          loadedTimeStretch = getStudioPlaybackEngine().isUsingTimeStretchWorklet();
        } else {
          setUseStemPlayback(false);
          const engine = getStudioPlaybackEngine();
          const loaded = await engine.loadTracks([
            {
              id: "backing",
              name: detail.song.title,
              buffer: audioBuffer,
              gain: backingGain,
            },
          ]);
          loadedTimeStretch = loaded.usingSignalsmithWorklet;
        }

        const songDuration =
          audioBuffer.duration > 0 ? audioBuffer.duration : detail.song.duration;
        loadTrack({
          songId: detail.song.id,
          title: detail.song.title,
          meta: `${detail.song.source_type === "suno" ? "Suno Export" : "Local File"} · ${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz · ${formatTimecode(songDuration)}`,
          duration: songDuration,
          bpm: loadedTempoMap ? Math.round(loadedTempoMap.bpm_estimate) : 108,
          hasLoadedAudio: true,
        });
        setAudioEngineStatus({
          hasLoadedAudio: true,
          timeStretchReady: loadedTimeStretch,
        });
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to load song audio",
        );
      } finally {
        setIsLoadingSong(false);
      }
    },
    [
      backingGain,
      decodeAndLoadStems,
      loadTrack,
      setActiveTempoMap,
      setAudioEngineStatus,
    ],
  );

  // Hydrate library on mount and auto-select first persisted song
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list = await fetchSongsList();
      const firstSong = list[0];
      if (!cancelled && firstSong) {
        const currentStoreSongId = useTransportStore.getState().activeSongId;
        const target =
          list.find((s) => s.id === currentStoreSongId)?.id ?? firstSong.id;
        await selectSong(target);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchSongsList, selectSong]);

  const handleImportFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setIsImporting(true);
    setErrorMessage(null);
    setStatusMessage(`Decoding & precomputing waveform peaks for ${file.name}...`);

    try {
      const inferredSource: "file" | "suno" =
        file.name.toLowerCase().includes("suno") ? "suno" : importSourceType;
      const rawBuffer = await file.arrayBuffer();

      let durationSec = 0;
      let sampleRate = 0;
      let peaks: WaveformPyramid | null = null;

      try {
        const decoded = await decodeAudioArrayBuffer(rawBuffer);
        durationSec = decoded.duration;
        sampleRate = decoded.sampleRate;
        peaks = buildWaveformPyramid(
          extractChannelsFromAudioBuffer(decoded),
          decoded.sampleRate,
        );
      } catch {
        // Server will attempt pure-TS WAV decode fallback if applicable
      }

      const form = new FormData();
      form.append("file", file);
      form.append("source_type", inferredSource);
      if (importArtist.trim()) form.append("artist", importArtist.trim());
      if (durationSec > 0) form.append("duration", String(durationSec));
      if (sampleRate > 0) form.append("sampleRate", String(sampleRate));
      if (peaks) form.append("peaksJson", JSON.stringify(peaks));

      const res = await fetch("/api/songs", {
        method: "POST",
        body: form,
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errBody.error || "Song import failed");
      }

      const created = (await res.json()) as { song: SongListItem };
      setStatusMessage(
        `Imported "${created.song.title}" (${created.song.source_type === "suno" ? "Suno Export" : "Local File"}) and persisted to SQLite.`,
      );
      setImportArtist("");
      await fetchSongsList();
      await selectSong(created.song.id);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to import audio");
      setStatusMessage(null);
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    void handleImportFiles(event.dataTransfer.files);
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    void handleImportFiles(event.target.files);
  };

  const handleDeleteSong = async (songId: string) => {
    setErrorMessage(null);
    const res = await fetch(`/api/songs/${songId}`, { method: "DELETE" });
    if (!res.ok) {
      setErrorMessage("Could not delete song");
      return;
    }
    const updated = await fetchSongsList();
    if (selectedSongId === songId) {
      getStudioPlaybackEngine().pause();
      getStudioPlaybackEngine().disposeTracks();
      backingBufferRef.current = null;
      setPlaying(false);
      setAudioEngineStatus({ hasLoadedAudio: false });
      setActiveSong(null);
      setSelectedSongId(null);
      setActivePeaks(null);
      setMarkers([]);
      setLoops([]);
      setTakes([]);
      setStems([]);
      setTempoMap(null);
      setActiveTempoMap(null);
      setUseStemPlayback(false);
      stemBuffersRef.current = {};
      if (updated[0]) {
        await selectSong(updated[0].id);
      }
    }
    setStatusMessage("Song deleted from library.");
  };

  // --- Markers CRUD ---
  const handleCreateMarker = async (customName?: string) => {
    if (!activeSong) return;
    const name = (customName ?? newMarkerName).trim() || `Section ${markers.length + 1}`;
    const start = loopEnd > loopStart ? loopStart : currentTime;
    const end =
      loopEnd > loopStart
        ? loopEnd
        : Math.min(duration, currentTime + Math.min(8, Math.max(1, duration - currentTime)));

    const res = await fetch(`/api/songs/${activeSong.id}/markers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        start_time: Number(start.toFixed(2)),
        end_time: Number(Math.max(start, end).toFixed(2)),
      }),
    });

    if (!res.ok) {
      setErrorMessage("Failed to save marker");
      return;
    }
    const data = (await res.json()) as { marker: Marker };
    setMarkers((prev) =>
      [...prev, data.marker].sort((a, b) => a.start_time - b.start_time),
    );
    setNewMarkerName("");
    setStatusMessage(`Saved marker "${data.marker.name}".`);
    void fetchSongsList();
  };

  const handleRenameMarker = async (markerId: string) => {
    if (!activeSong || !editingMarkerName.trim()) return;
    const res = await fetch(`/api/songs/${activeSong.id}/markers/${markerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: editingMarkerName.trim() }),
    });
    if (!res.ok) {
      setErrorMessage("Failed to rename marker");
      return;
    }
    const data = (await res.json()) as { marker: Marker };
    setMarkers((prev) =>
      prev.map((m) => (m.id === markerId ? data.marker : m)),
    );
    setEditingMarkerId(null);
    setStatusMessage(`Renamed marker to "${data.marker.name}".`);
  };

  const handleDeleteMarker = async (markerId: string) => {
    if (!activeSong) return;
    const res = await fetch(`/api/songs/${activeSong.id}/markers/${markerId}`, {
      method: "DELETE",
    });
    if (!res.ok) return;
    setMarkers((prev) => prev.filter((m) => m.id !== markerId));
    void fetchSongsList();
  };

  const handleSelectMarker = (marker: Marker) => {
    seek(marker.start_time);
    if (marker.end_time > marker.start_time + 0.25) {
      setLoopBounds(marker.start_time, marker.end_time);
    }
    setStatusMessage(
      `Jumped to marker "${marker.name}" (${formatPreciseTimecode(marker.start_time)}).`,
    );
  };

  // --- Loops CRUD ---
  const handleCreateLoop = async (customLabel?: string) => {
    if (!activeSong) return;
    const label =
      (customLabel ?? newLoopLabel).trim() ||
      `Loop ${loops.length + 1} (${speed}%)`;
    let start = Math.max(0, loopStart);
    let end =
      loopEnd > start + 0.25
        ? loopEnd
        : Math.min(duration, start + Math.min(8, Math.max(0.5, duration - start)));

    if (snapLoopToBars && tempoMap && tempoMap.beats_json.length > 0) {
      const snapped = snapLoopRangeToBars(
        start,
        end,
        tempoMap.beats_json,
        duration || activeSong.duration,
      );
      start = snapped.startSeconds;
      end = snapped.endSeconds;
      setLoopBounds(start, end);
    }

    const res = await fetch(`/api/songs/${activeSong.id}/loops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label,
        start_time: Number(start.toFixed(3)),
        end_time: Number(end.toFixed(3)),
        speed: Number((speed / 100).toFixed(2)),
      }),
    });

    if (!res.ok) {
      setErrorMessage("Failed to save loop preset");
      return;
    }
    const data = (await res.json()) as { loop: Loop };
    setLoops((prev) =>
      [...prev, data.loop].sort((a, b) => a.start_time - b.start_time),
    );
    setNewLoopLabel("");
    setStatusMessage(`Saved loop "${data.loop.label}" at ${Math.round(data.loop.speed * 100)}% speed.`);
    void fetchSongsList();
  };

  const handleRenameLoop = async (loopId: string) => {
    if (!activeSong || !editingLoopLabel.trim()) return;
    const res = await fetch(`/api/songs/${activeSong.id}/loops/${loopId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: editingLoopLabel.trim(),
        speed: Number((Math.max(25, Math.min(100, editingLoopSpeed)) / 100).toFixed(2)),
      }),
    });
    if (!res.ok) {
      setErrorMessage("Failed to update loop");
      return;
    }
    const data = (await res.json()) as { loop: Loop };
    setLoops((prev) => prev.map((l) => (l.id === loopId ? data.loop : l)));
    setEditingLoopId(null);
    setStatusMessage(`Updated loop "${data.loop.label}".`);
  };

  const handleDeleteLoop = async (loopId: string) => {
    if (!activeSong) return;
    const res = await fetch(`/api/songs/${activeSong.id}/loops/${loopId}`, {
      method: "DELETE",
    });
    if (!res.ok) return;
    setLoops((prev) => prev.filter((l) => l.id !== loopId));
    void fetchSongsList();
  };

  const handleSelectLoop = (loop: Loop) => {
    setLoopBounds(loop.start_time, loop.end_time);
    setLoopEnabled(true);
    setSpeed(Math.round(loop.speed * 100));
    seek(loop.start_time);
    setStatusMessage(
      `Activated loop "${loop.label}" (${formatPreciseTimecode(loop.start_time)}–${formatPreciseTimecode(loop.end_time)} @ ${Math.round(loop.speed * 100)}%).`,
    );
  };

  // --- Synchronized Dry-DI Take Recording & Aligned Multi-Track Playback ---
  const handleToggleRecordTake = async () => {
    if (!activeSong) return;
    setErrorMessage(null);
    const di = getDryDiInputManager();

    if (!isRecordingTake) {
      try {
        if (!di.isArmed()) {
          await di.armInput({
            channel: Math.max(0, (activeDeviceProfile?.channel ?? 1) - 1),
          });
          setDiArmed(true);
        }
        const startPos = loopEnabled ? loopStart : currentTime;
        seek(startPos);
        di.startTakeRecording(startPos);
        setRecordingTake(true);
        setPlaying(true);
        setStatusMessage(
          `Recording dry DI take aligned to "${activeSong.title}" from ${formatPreciseTimecode(startPos)}...`,
        );
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Could not start DI recording — arm your interface in Audio & Settings.",
        );
      }
      return;
    }

    // Stop recording, align using calibrated DeviceProfile latency, and persist WAV Attempt
    setPlaying(false);
    setRecordingTake(false);

    const totalLatencyMs = activeDeviceProfile
      ? activeDeviceProfile.inputLatencyMs + activeDeviceProfile.outputLatencyMs
      : 0;

    try {
      const recorded = di.stopTakeRecording(totalLatencyMs);
      const wavArrayBuffer = new ArrayBuffer(recorded.wavBytes.byteLength);
      new Uint8Array(wavArrayBuffer).set(recorded.wavBytes);
      const wavBlob = new Blob([wavArrayBuffer], { type: "audio/wav" });
      const wavFile = new File([wavBlob], `take-${Date.now()}.wav`, {
        type: "audio/wav",
      });

      const form = new FormData();
      form.append("file", wavFile);
      form.append("target_type", "song");
      form.append("target_id", activeSong.id);
      form.append("tempo", String(bpm));
      form.append("speed", String(Number((speed / 100).toFixed(2))));
      form.append("start_offset_seconds", String(recorded.startOffsetSeconds));
      form.append("calibrated_latency_ms", String(recorded.calibratedLatencyMs));
      form.append("sample_rate", String(recorded.sampleRate));

      const res = await fetch("/api/attempts", {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        throw new Error("Failed to persist dry-DI take to SQLite");
      }
      const data = (await res.json()) as { attempt: SongAttemptItem };
      setTakes((prev) => [data.attempt, ...prev]);
      setStatusMessage(
        `Saved aligned dry-DI take (${recorded.durationSeconds.toFixed(1)}s, compensated ${totalLatencyMs.toFixed(1)} ms).`,
      );
      void fetchSongsList();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save recorded take",
      );
    }
  };

  const handlePlayAlignedTake = async (take: SongAttemptItem) => {
    if (!activeSong || !backingBufferRef.current) return;
    setErrorMessage(null);

    try {
      const res = await fetch(`/api/attempts/${take.id}/audio`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Take WAV audio missing");
      const takeBuf = await decodeAudioArrayBuffer(await res.arrayBuffer());

      const engine = getStudioPlaybackEngine();
      await engine.loadTracks([
        {
          id: "backing",
          name: activeSong.title,
          buffer: backingBufferRef.current,
          gain: backingGain,
        },
        {
          id: take.id,
          name: "Dry DI Take",
          buffer: takeBuf,
          offsetSeconds: take.startOffsetSeconds ?? 0,
          gain: takeGain,
        },
      ]);
      setActiveTakeId(take.id);
      setSpeed(Math.round(take.speed * 100));
      seek(take.startOffsetSeconds ?? 0);
      setPlaying(true);
      setStatusMessage(
        `Playing aligned take over backing track (compensated ${(take.calibratedLatencyMs ?? 0).toFixed(1)} ms).`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load take for playback",
      );
    }
  };

  const handleDeleteTake = async (takeId: string) => {
    const res = await fetch(`/api/attempts/${takeId}`, { method: "DELETE" });
    if (!res.ok) return;
    setTakes((prev) => prev.filter((t) => t.id !== takeId));
    if (activeTakeId === takeId && activeSong) {
      setActiveTakeId(null);
      await selectSong(activeSong.id);
    }
    void fetchSongsList();
  };

  const handleBackingGainChange = (val: number) => {
    setBackingGain(val);
    getStudioPlaybackEngine().setTrackMix("backing", { gain: val });
  };

  const handleTakeGainChange = (val: number) => {
    setTakeGain(val);
    if (activeTakeId) {
      getStudioPlaybackEngine().setTrackMix(activeTakeId, { gain: val });
    }
  };

  // --- M3: 6-Stem Separation & Sample-Aligned Mixer Handlers ---
  const handleStartStemSeparation = async () => {
    if (!activeSong) return;
    setErrorMessage(null);
    try {
      const service = getProcessingService();
      const submitted = await service.submitStemSeparation(
        activeSong.id,
        selectedStemModel,
      );
      setStemJob(submitted);
      const completed = await service.waitForJob(submitted.jobId, (snap) => {
        setStemJob(snap);
      });
      const nextStems = completed.result?.stems ?? (await service.listStems(activeSong.id));
      const freshMix = createDefaultStemMix();
      setStems(nextStems);
      setStemMix(freshMix);
      await decodeAndLoadStems(activeSong.id, nextStems, freshMix);
      setUseStemPlayback(true);
      setStatusMessage(
        `Separated 6 sample-aligned stems (${completed.backend ?? selectedStemModel}). Mute guitar to play along with zero phase drift.`,
      );
      void fetchSongsList();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Stem separation failed",
      );
    }
  };

  const handleDeleteStems = async () => {
    if (!activeSong) return;
    setErrorMessage(null);
    try {
      await getProcessingService().deleteStems(activeSong.id);
      setStems([]);
      setStemJob(null);
      stemBuffersRef.current = {};
      setUseStemPlayback(false);
      if (backingBufferRef.current) {
        const engine = getStudioPlaybackEngine();
        const pos = engine.getPlaybackTimeSeconds();
        const wasPlaying = engine.isCurrentlyPlaying();
        await engine.loadTracks([
          {
            id: "backing",
            name: activeSong.title,
            buffer: backingBufferRef.current,
            gain: backingGain,
          },
        ]);
        if (wasPlaying) {
          await engine.play(pos);
        } else {
          engine.seek(pos);
        }
      }
      setStatusMessage("Cleared separated stems and restored original full mix.");
      void fetchSongsList();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not clear stems",
      );
    }
  };

  const handleToggleUseStemPlayback = async (nextUseStems: boolean) => {
    if (!activeSong) return;
    setUseStemPlayback(nextUseStems);
    if (nextUseStems && stems.length > 0) {
      const readyBuffers = Object.keys(stemBuffersRef.current).length;
      if (readyBuffers < stems.length) {
        await decodeAndLoadStems(activeSong.id, stems, stemMix);
      } else {
        const tracks: PlaybackTrackSource[] = [];
        for (const stem of stems) {
          const buf = stemBuffersRef.current[stem.kind];
          if (!buf) continue;
          const ch = stemMix[stem.kind];
          tracks.push({
            id: `stem-${stem.kind}`,
            name: `${stem.kind} stem`,
            buffer: buf,
            gain: ch.gain,
            muted: ch.muted,
            solo: ch.solo,
          });
        }
        const engine = getStudioPlaybackEngine();
        const pos = engine.getPlaybackTimeSeconds();
        const wasPlaying = engine.isCurrentlyPlaying();
        await engine.loadTracks(tracks);
        if (wasPlaying) {
          await engine.play(pos);
        } else {
          engine.seek(pos);
        }
      }
      setStatusMessage("Switched playback to sample-aligned 6-stem mixer.");
    } else if (backingBufferRef.current) {
      const engine = getStudioPlaybackEngine();
      const pos = engine.getPlaybackTimeSeconds();
      const wasPlaying = engine.isCurrentlyPlaying();
      await engine.loadTracks([
        {
          id: "backing",
          name: activeSong.title,
          buffer: backingBufferRef.current,
          gain: backingGain,
        },
      ]);
      if (wasPlaying) {
        await engine.play(pos);
      } else {
        engine.seek(pos);
      }
      setStatusMessage("Switched playback to original full mix.");
    }
  };

  const pushStemMixToEngine = (nextMix: StemMixStateMap) => {
    const updates: Record<string, { gain: number; muted: boolean; solo: boolean }> = {};
    for (const kind of STEM_KINDS) {
      updates[`stem-${kind}`] = nextMix[kind];
    }
    getStudioPlaybackEngine().setAllTrackMixes(updates);
  };

  const handleChangeStemGain = (kind: StemKind, gain: number) => {
    setStemMix((prev) => {
      const next = { ...prev, [kind]: { ...prev[kind], gain } };
      getStudioPlaybackEngine().setTrackMix(`stem-${kind}`, { gain });
      return next;
    });
  };

  const handleToggleStemMute = (kind: StemKind) => {
    setStemMix((prev) => {
      const muted = !prev[kind].muted;
      const next = { ...prev, [kind]: { ...prev[kind], muted } };
      getStudioPlaybackEngine().setTrackMix(`stem-${kind}`, { muted });
      return next;
    });
  };

  const handleToggleStemSolo = (kind: StemKind) => {
    setStemMix((prev) => {
      const solo = !prev[kind].solo;
      const next = { ...prev, [kind]: { ...prev[kind], solo } };
      getStudioPlaybackEngine().setTrackMix(`stem-${kind}`, { solo });
      return next;
    });
  };

  const handlePresetMuteGuitar = () => {
    const next = applyMuteGuitarPreset(stemMix);
    setStemMix(next);
    pushStemMixToEngine(next);
    setStatusMessage("Guitar stem muted — play along over the remaining band.");
  };

  const handlePresetSoloGuitar = () => {
    const next = applySoloGuitarPreset(stemMix);
    setStemMix(next);
    pushStemMixToEngine(next);
    setStatusMessage("Guitar stem soloed for focused listening and transcription.");
  };

  const handlePresetResetMix = () => {
    const next = createDefaultStemMix();
    setStemMix(next);
    pushStemMixToEngine(next);
    setStatusMessage("Reset all 6 stem levels to unity.");
  };

  // --- M3: Beat & Downbeat Tracking + TempoMap Overrides ---
  const handleDetectBeats = async () => {
    if (!activeSong) return;
    setErrorMessage(null);
    try {
      const service = getProcessingService();
      const submitted = await service.submitBeatTracking(activeSong.id);
      setBeatJob(submitted);
      const completed = await service.waitForJob(submitted.jobId, (snap) => {
        setBeatJob(snap);
      });
      const nextMap =
        completed.result?.tempoMap ?? (await service.getTempoMap(activeSong.id));
      if (nextMap) {
        setTempoMap(nextMap);
        setActiveTempoMap(nextMap);
        setSnapLoopToBars(true);
        setStatusMessage(
          `Detected beat grid (${nextMap.bpm_estimate.toFixed(1)} BPM · ${nextMap.time_signature}, ${nextMap.beats_json.length} beats). Metronome & bar-snapping synced.`,
        );
      }
      void fetchSongsList();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Beat & downbeat tracking failed",
      );
    }
  };

  const handleApplyTempoMapOverride = async (
    override: TempoMapOverrideRequest,
  ) => {
    if (!activeSong) return;
    setErrorMessage(null);
    try {
      const updated = await getProcessingService().updateTempoMapOverride(
        activeSong.id,
        override,
      );
      setTempoMap(updated);
      setActiveTempoMap(updated);
      setStatusMessage(
        `Updated TempoMap (${updated.bpm_estimate.toFixed(1)} BPM · ${updated.time_signature}).`,
      );
      void fetchSongsList();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update TempoMap",
      );
    }
  };

  const handleLoopSampleSection = (startTime: number, endTime: number) => {
    getStudioPlaybackEngine().pause();
    getStudioPlaybackEngine().disposeTracks();
    loadTrack({
      title: sampleLesson.title,
      meta: `${sampleLesson.tempoMap.bpmEstimate} BPM · ${sampleLesson.tempoMap.timeSignature[0]}/${sampleLesson.tempoMap.timeSignature[1]} · Local study`,
      duration: 60,
      bpm: sampleLesson.tempoMap.bpmEstimate,
      hasLoadedAudio: false,
    });
    setLoopBounds(startTime, endTime);
    setLoopEnabled(true);
    seek(startTime);
    setPlaying(true);
  };

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">
            Songs &amp; Lessons
          </h1>
          <p
            className="m-0 mt-1 max-w-[68ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Import local recordings or Suno exports, study with pitch-preserved
            25%–100% playback and sample-accurate A/B loops, save markers, and
            record aligned dry-DI takes.
          </p>
        </div>

        <button
          type="button"
          onClick={() => handleLoopSampleSection(0, 8.888)}
          className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border-strong)",
            color: "var(--studio-ink)",
          }}
        >
          <Play aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Load sample lesson in transport</span>
        </button>
      </header>

      {/* Polite status & assertive error live regions */}
      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="songs-status"
          className="flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--studio-accent-soft)",
            border: "1px solid var(--studio-accent)",
            color: "var(--studio-ink)",
          }}
        >
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Dismiss status message"
            className="rounded p-0.5"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="songs-error"
          className="flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.08 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error message"
            className="rounded p-0.5"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Drag-and-drop + File Picker Song Import */}
      <section
        aria-label="Song import"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={handleDrop}
        data-testid="song-import-dropzone"
        className="flex flex-col gap-4 rounded-xl p-5 transition-colors duration-150"
        style={{
          backgroundColor: isDraggingFile
            ? "var(--studio-surface-hover)"
            : "var(--studio-surface)",
          border: `1px dashed ${
            isDraggingFile
              ? "var(--studio-primary-text)"
              : "var(--studio-border-strong)"
          }`,
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-primary-text)",
              }}
            >
              <Upload aria-hidden="true" className="h-5 w-5" />
            </span>
            <div>
              <h2 className="m-0 text-sm font-semibold">
                Import Local Audio or Suno Export
              </h2>
              <p
                className="m-0 mt-1 text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Drop a WAV, MP3, FLAC, or M4A file here — Guitar Home decodes
                duration &amp; sample rate, precomputes multi-resolution
                waveform peaks, and persists the track locally in SQLite.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="import-source-type"
                className="text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Source
              </label>
              <select
                id="import-source-type"
                data-testid="import-source-type"
                value={importSourceType}
                onChange={(e) =>
                  setImportSourceType(e.target.value as "file" | "suno")
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="file">Local File</option>
                <option value="suno">Suno Export</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="import-artist-input" className="sr-only">
                Artist name (optional)
              </label>
              <input
                id="import-artist-input"
                type="text"
                placeholder="Artist (optional)"
                value={importArtist}
                onChange={(e) => setImportArtist(e.target.value)}
                className="h-8 w-36 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>

            <input
              ref={fileInputRef}
              id="song-file-input"
              data-testid="song-file-input"
              type="file"
              accept=".wav,.mp3,.flac,.m4a,audio/wav,audio/mpeg,audio/flac,audio/mp4"
              onChange={handleFileInputChange}
              className="sr-only"
            />
            <label
              htmlFor="song-file-input"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <FileAudio2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{isImporting ? "Importing..." : "Choose Audio File"}</span>
            </label>
          </div>
        </div>
      </section>

      {/* Main Song Library + Active Waveform & Markers/Loops Workspace */}
      <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
        {/* Song Library List */}
        <section
          aria-label="Song library"
          data-testid="song-library-list"
          className="flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm font-semibold">
              Song Library ({songs.length})
            </h2>
          </div>

          {songs.length === 0 ? (
            <p
              className="m-0 rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                color: "var(--studio-ink-muted)",
              }}
            >
              No songs imported yet. Drop a WAV, MP3, FLAC, or Suno export above
              to build your practice library.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {songs.map((song) => {
                const isSelected = song.id === selectedSongId;
                return (
                  <li
                    key={song.id}
                    data-testid={`song-row-${song.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg p-2.5"
                    style={{
                      backgroundColor: isSelected
                        ? "var(--studio-surface-hover)"
                        : "var(--studio-rail)",
                      border: `1px solid ${
                        isSelected
                          ? "var(--studio-primary-text)"
                          : "var(--studio-border)"
                      }`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => void selectSong(song.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">
                          {song.title}
                        </span>
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
                          style={{
                            backgroundColor:
                              song.source_type === "suno"
                                ? "var(--studio-accent-soft)"
                                : "var(--studio-well)",
                            color:
                              song.source_type === "suno"
                                ? "var(--studio-accent)"
                                : "var(--studio-ink-muted)",
                          }}
                        >
                          {song.source_type === "suno" ? (
                            <span className="inline-flex items-center gap-0.5">
                              <Sparkles aria-hidden="true" className="h-2.5 w-2.5" />
                              Suno
                            </span>
                          ) : (
                            "File"
                          )}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        {formatTimecode(song.duration)} ·{" "}
                        {song.markerCount ?? 0}M / {song.loopCount ?? 0}L
                        {(song.takeCount ?? 0) > 0
                          ? ` / ${song.takeCount} takes`
                          : ""}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteSong(song.id)}
                      aria-label={`Delete song ${song.title}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Active Song Waveform + Markers, Loops & Aligned Takes */}
        <div className="flex min-w-0 flex-col gap-5">
          {activeSong ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2
                    data-testid="active-song-title"
                    className="m-0 text-base font-semibold"
                  >
                    {activeSong.title}
                  </h2>
                  <p
                    className="m-0 mt-0.5 font-mono text-xs"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {activeSong.artist ? `${activeSong.artist} · ` : ""}
                    {activeSong.source_type === "suno"
                      ? "Suno Export"
                      : "Local Audio"}{" "}
                    · {formatPreciseTimecode(activeSong.duration)}
                    {activeSampleRate
                      ? ` · ${(activeSampleRate / 1000).toFixed(1)} kHz`
                      : ""}
                    {isLoadingSong ? " · Loading audio..." : ""}
                  </p>
                </div>
              </div>

              <WaveformViewer
                peaks={activePeaks}
                duration={duration || activeSong.duration}
                currentTime={currentTime}
                loopEnabled={loopEnabled}
                loopStart={loopStart}
                loopEnd={loopEnd}
                speed={speed}
                markers={markers}
                tempoMap={tempoMap}
                snapLoopToBars={snapLoopToBars}
                isRecordingTake={isRecordingTake}
                canRecordTake={Boolean(activeSong) && !isLoadingSong}
                timeStretchReady={timeStretchReady}
                onSeek={(sec) => seek(sec)}
                onLoopRangeChange={(start, end, enable) => {
                  setLoopBounds(start, end);
                  if (enable) setLoopEnabled(true);
                }}
                onToggleSnapLoopToBars={() =>
                  setSnapLoopToBars((prev) => !prev)
                }
                onQuickSaveLoop={() => void handleCreateLoop()}
                onQuickAddMarker={() => void handleCreateMarker()}
                onSpeedPreset={(pct) => setSpeed(pct)}
                onToggleRecordTake={() => void handleToggleRecordTake()}
              />

              {/* M3: 6-Stem Separation & Sample-Aligned Mixer */}
              <StemMixerPanel
                stems={stems}
                mixState={stemMix}
                useStemPlayback={useStemPlayback}
                selectedModel={selectedStemModel}
                activeJob={stemJob}
                isDecodingStems={isDecodingStems}
                mlWorkerStatus={mlWorkerStatus}
                onSelectModel={setSelectedStemModel}
                onStartSeparation={() => void handleStartStemSeparation()}
                onDeleteStems={() => void handleDeleteStems()}
                onToggleUseStemPlayback={(useStems) =>
                  void handleToggleUseStemPlayback(useStems)
                }
                onChangeStemGain={handleChangeStemGain}
                onToggleStemMute={handleToggleStemMute}
                onToggleStemSolo={handleToggleStemSolo}
                onPresetMuteGuitar={handlePresetMuteGuitar}
                onPresetSoloGuitar={handlePresetSoloGuitar}
                onPresetResetMix={handlePresetResetMix}
              />

              {/* M3: Offline Beat & Downbeat Tracking + TempoMap Overrides */}
              <BeatGridPanel
                tempoMap={tempoMap}
                activeJob={beatJob}
                snapLoopToBars={snapLoopToBars}
                onDetectBeats={() => void handleDetectBeats()}
                onToggleSnapLoopToBars={() =>
                  setSnapLoopToBars((prev) => !prev)
                }
                onApplyOverride={handleApplyTempoMapOverride}
              />

              {/* Markers & Loops CRUD Panels */}
              <div className="grid gap-5 xl:grid-cols-2">
                {/* Named Markers */}
                <section
                  aria-label="Named markers"
                  data-testid="markers-panel"
                  className="flex flex-col gap-3 rounded-xl p-4"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="m-0 text-sm font-semibold">
                      Named Markers ({markers.length})
                    </h3>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCreateMarker();
                    }}
                    className="flex items-center gap-2"
                  >
                    <label htmlFor="new-marker-name" className="sr-only">
                      New marker name
                    </label>
                    <input
                      id="new-marker-name"
                      data-testid="new-marker-input"
                      type="text"
                      placeholder="e.g. Intro, Solo A, Outro"
                      value={newMarkerName}
                      onChange={(e) => setNewMarkerName(e.target.value)}
                      className="h-8 min-w-0 flex-1 rounded-md px-2.5 text-xs"
                      style={{
                        backgroundColor: "var(--studio-rail)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    />
                    <button
                      type="submit"
                      data-testid="create-marker-btn"
                      className="h-8 shrink-0 rounded-md px-3 text-xs font-medium"
                      style={{
                        backgroundColor: "var(--studio-primary)",
                        color: "var(--studio-primary-fg)",
                      }}
                    >
                      Add Marker
                    </button>
                  </form>

                  {markers.length === 0 ? (
                    <p
                      className="m-0 text-xs"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      No markers saved yet. Drag a section on the waveform or
                      enter a name above to bookmark Intro, Verse, or Solo A.
                    </p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {markers.map((marker) => {
                        const isEditing = editingMarkerId === marker.id;
                        return (
                          <li
                            key={marker.id}
                            data-testid={`marker-item-${marker.id}`}
                            className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                            style={{
                              backgroundColor: "var(--studio-rail)",
                              border: "1px solid var(--studio-border)",
                            }}
                          >
                            {isEditing ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleRenameMarker(marker.id);
                                }}
                                className="flex flex-1 items-center gap-1.5"
                              >
                                <label
                                  htmlFor={`edit-marker-${marker.id}`}
                                  className="sr-only"
                                >
                                  Rename marker
                                </label>
                                <input
                                  id={`edit-marker-${marker.id}`}
                                  data-testid="edit-marker-input"
                                  type="text"
                                  value={editingMarkerName}
                                  onChange={(e) =>
                                    setEditingMarkerName(e.target.value)
                                  }
                                  className="h-7 flex-1 rounded px-2 text-xs"
                                  style={{
                                    backgroundColor: "var(--studio-well)",
                                    border: "1px solid var(--studio-primary-text)",
                                    color: "var(--studio-ink)",
                                  }}
                                />
                                <button
                                  type="submit"
                                  aria-label="Save marker rename"
                                  data-testid="save-marker-rename"
                                  className="flex h-7 w-7 items-center justify-center rounded"
                                  style={{
                                    backgroundColor: "var(--studio-primary)",
                                    color: "var(--studio-primary-fg)",
                                  }}
                                >
                                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingMarkerId(null)}
                                  aria-label="Cancel marker rename"
                                  className="flex h-7 w-7 items-center justify-center rounded"
                                  style={{
                                    backgroundColor: "var(--studio-surface)",
                                    color: "var(--studio-ink-muted)",
                                  }}
                                >
                                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                              </form>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleSelectMarker(marker)}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="truncate text-xs font-medium">
                                    {marker.name}
                                  </div>
                                  <div
                                    className="font-mono text-[11px] tabular-nums"
                                    style={{ color: "var(--studio-ink-muted)" }}
                                  >
                                    {formatPreciseTimecode(marker.start_time)} –{" "}
                                    {formatPreciseTimecode(marker.end_time)}
                                  </div>
                                </button>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMarkerId(marker.id);
                                      setEditingMarkerName(marker.name);
                                    }}
                                    aria-label={`Rename marker ${marker.name}`}
                                    className="flex h-7 w-7 items-center justify-center rounded"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      color: "var(--studio-ink-secondary)",
                                    }}
                                  >
                                    <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMarker(marker.id)}
                                    aria-label={`Delete marker ${marker.name}`}
                                    className="flex h-7 w-7 items-center justify-center rounded"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      color: "var(--studio-ink-muted)",
                                    }}
                                  >
                                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                {/* Saved Loops */}
                <section
                  aria-label="Saved loops"
                  data-testid="loops-panel"
                  className="flex flex-col gap-3 rounded-xl p-4"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="m-0 text-sm font-semibold">
                      Saved Loops ({loops.length})
                    </h3>
                    <span
                      className="font-mono text-[11px] tabular-nums"
                      style={{ color: "var(--studio-accent)" }}
                    >
                      A/B: {formatPreciseTimecode(loopStart)}–
                      {formatPreciseTimecode(loopEnd)} @ {speed}%
                    </span>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCreateLoop();
                    }}
                    className="flex items-center gap-2"
                  >
                    <label htmlFor="new-loop-label" className="sr-only">
                      New loop label
                    </label>
                    <input
                      id="new-loop-label"
                      data-testid="new-loop-input"
                      type="text"
                      placeholder="e.g. Fast legato run 60%"
                      value={newLoopLabel}
                      onChange={(e) => setNewLoopLabel(e.target.value)}
                      className="h-8 min-w-0 flex-1 rounded-md px-2.5 text-xs"
                      style={{
                        backgroundColor: "var(--studio-rail)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    />
                    <button
                      type="submit"
                      data-testid="create-loop-btn"
                      className="h-8 shrink-0 rounded-md px-3 text-xs font-medium"
                      style={{
                        backgroundColor: "var(--studio-accent-soft)",
                        border: "1px solid var(--studio-accent)",
                        color: "var(--studio-accent)",
                      }}
                    >
                      Save Loop
                    </button>
                  </form>

                  {loops.length === 0 ? (
                    <p
                      className="m-0 text-xs"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      No saved loops yet. Drag on the waveform to pick an A/B
                      region, set your practice speed (25%–100%), and save it.
                    </p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {loops.map((loop) => {
                        const isEditing = editingLoopId === loop.id;
                        const pct = Math.round(loop.speed * 100);
                        return (
                          <li
                            key={loop.id}
                            data-testid={`loop-item-${loop.id}`}
                            className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                            style={{
                              backgroundColor: "var(--studio-rail)",
                              border: "1px solid var(--studio-border)",
                            }}
                          >
                            {isEditing ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleRenameLoop(loop.id);
                                }}
                                className="flex flex-1 flex-wrap items-center gap-1.5"
                              >
                                <label
                                  htmlFor={`edit-loop-${loop.id}`}
                                  className="sr-only"
                                >
                                  Rename loop
                                </label>
                                <input
                                  id={`edit-loop-${loop.id}`}
                                  data-testid="edit-loop-input"
                                  type="text"
                                  value={editingLoopLabel}
                                  onChange={(e) =>
                                    setEditingLoopLabel(e.target.value)
                                  }
                                  className="h-7 min-w-[120px] flex-1 rounded px-2 text-xs"
                                  style={{
                                    backgroundColor: "var(--studio-well)",
                                    border: "1px solid var(--studio-accent)",
                                    color: "var(--studio-ink)",
                                  }}
                                />
                                <label
                                  htmlFor={`edit-loop-speed-${loop.id}`}
                                  className="sr-only"
                                >
                                  Loop speed percent
                                </label>
                                <input
                                  id={`edit-loop-speed-${loop.id}`}
                                  type="number"
                                  min={25}
                                  max={100}
                                  value={editingLoopSpeed}
                                  onChange={(e) =>
                                    setEditingLoopSpeed(Number(e.target.value))
                                  }
                                  className="h-7 w-16 rounded px-2 font-mono text-xs"
                                  style={{
                                    backgroundColor: "var(--studio-well)",
                                    border: "1px solid var(--studio-border-strong)",
                                    color: "var(--studio-ink)",
                                  }}
                                />
                                <button
                                  type="submit"
                                  aria-label="Save loop update"
                                  data-testid="save-loop-rename"
                                  className="flex h-7 w-7 items-center justify-center rounded"
                                  style={{
                                    backgroundColor: "var(--studio-primary)",
                                    color: "var(--studio-primary-fg)",
                                  }}
                                >
                                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingLoopId(null)}
                                  aria-label="Cancel loop update"
                                  className="flex h-7 w-7 items-center justify-center rounded"
                                  style={{
                                    backgroundColor: "var(--studio-surface)",
                                    color: "var(--studio-ink-muted)",
                                  }}
                                >
                                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                              </form>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleSelectLoop(loop)}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="flex items-center gap-2">
                                    <span className="truncate text-xs font-medium">
                                      {loop.label}
                                    </span>
                                    <span
                                      className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                                      style={{
                                        backgroundColor:
                                          "var(--studio-accent-soft)",
                                        color: "var(--studio-accent)",
                                      }}
                                    >
                                      {pct}%
                                    </span>
                                  </div>
                                  <div
                                    className="font-mono text-[11px] tabular-nums"
                                    style={{ color: "var(--studio-ink-muted)" }}
                                  >
                                    {formatPreciseTimecode(loop.start_time)} –{" "}
                                    {formatPreciseTimecode(loop.end_time)}
                                  </div>
                                </button>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingLoopId(loop.id);
                                      setEditingLoopLabel(loop.label);
                                      setEditingLoopSpeed(pct);
                                    }}
                                    aria-label={`Edit loop ${loop.label}`}
                                    className="flex h-7 w-7 items-center justify-center rounded"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      color: "var(--studio-ink-secondary)",
                                    }}
                                  >
                                    <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteLoop(loop.id)}
                                    aria-label={`Delete loop ${loop.label}`}
                                    className="flex h-7 w-7 items-center justify-center rounded"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      color: "var(--studio-ink-muted)",
                                    }}
                                  >
                                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>

              {/* Synchronized Dry-DI Takes (Attempt persistence + multi-track aligned playback) */}
              <section
                aria-label="Recorded dry-DI takes"
                data-testid="takes-panel"
                className="flex flex-col gap-3 rounded-xl p-4"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mic
                      aria-hidden="true"
                      className="h-4 w-4"
                      style={{ color: "var(--studio-primary-text)" }}
                    />
                    <h3 className="m-0 text-sm font-semibold">
                      Synchronized Dry-DI Takes ({takes.length})
                    </h3>
                  </div>
                  <span
                    className="font-mono text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    DI Input: {diArmed ? "Armed" : "Auto-arms on Record"} ·
                    Latency Comp:{" "}
                    {activeDeviceProfile
                      ? `${(activeDeviceProfile.inputLatencyMs + activeDeviceProfile.outputLatencyMs).toFixed(1)} ms`
                      : "0 ms"}
                  </span>
                </div>

                {activeTakeId ? (
                  <div
                    className="flex flex-wrap items-center gap-4 rounded-lg px-3 py-2 text-xs"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border)",
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
                      Aligned Mix:
                    </span>
                    <label className="flex items-center gap-2">
                      <span style={{ color: "var(--studio-ink-secondary)" }}>
                        Backing
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={backingGain}
                        onChange={(e) =>
                          handleBackingGainChange(Number(e.target.value))
                        }
                        className="studio-range w-24"
                      />
                    </label>
                    <label className="flex items-center gap-2">
                      <span style={{ color: "var(--studio-primary-text)" }}>
                        Dry DI Take
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={takeGain}
                        onChange={(e) =>
                          handleTakeGainChange(Number(e.target.value))
                        }
                        className="studio-range w-24"
                      />
                    </label>
                  </div>
                ) : null}

                {takes.length === 0 ? (
                  <p
                    className="m-0 text-xs"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Record a synchronized dry-DI take from the waveform toolbar
                    above. Takes are compensated by your calibrated DeviceProfile
                    latency and saved as WAV Attempts for aligned playback review.
                  </p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {takes.map((take, idx) => (
                      <li
                        key={take.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                        style={{
                          backgroundColor: "var(--studio-rail)",
                          border: `1px solid ${
                            activeTakeId === take.id
                              ? "var(--studio-primary-text)"
                              : "var(--studio-border)"
                          }`,
                        }}
                      >
                        <div>
                          <div className="text-xs font-medium">
                            Take #{takes.length - idx} ·{" "}
                            {Math.round(take.speed * 100)}% speed
                          </div>
                          <div
                            className="font-mono text-[11px]"
                            style={{ color: "var(--studio-ink-muted)" }}
                          >
                            Start {formatPreciseTimecode(take.startOffsetSeconds ?? 0)}{" "}
                            · Aligned -{(take.calibratedLatencyMs ?? 0).toFixed(1)} ms
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handlePlayAlignedTake(take)}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium"
                            style={{
                              backgroundColor: "var(--studio-primary)",
                              color: "var(--studio-primary-fg)",
                            }}
                          >
                            <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Play Aligned</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTake(take.id)}
                            aria-label="Delete recorded take"
                            className="flex h-7 w-7 items-center justify-center rounded-md"
                            style={{
                              backgroundColor: "var(--studio-surface)",
                              color: "var(--studio-ink-muted)",
                            }}
                          >
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : (
            <div
              className="flex min-h-[240px] flex-col items-center justify-center rounded-xl p-6 text-center"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <FileAudio2
                aria-hidden="true"
                className="mb-3 h-8 w-8"
                style={{ color: "var(--studio-ink-muted)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                Select or import a track to open the waveform studio
              </h2>
              <p
                className="m-0 mt-1 max-w-md text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Once imported, you can zoom to 64x, click-to-seek, drag A/B
                loops, practice at 25%–100% pitch-locked speed, and record
                calibrated dry-DI takes.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Validated Sample LessonDocument & Fretboard Inspector */}
      <div className="flex flex-col gap-5 pt-2">
        <FretboardPreview
          title={sampleLesson.title}
          subtitle={`Schema v${sampleLesson.version} · ${sampleLesson.tempoMap.bpmEstimate} BPM · ${sampleLesson.notes.length} timed notes with left/right fingering`}
          markers={fretboardMarkers}
          startFret={9}
          endFret={18}
        />

        <div className="grid gap-5 lg:grid-cols-2">
          <section
            className="rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <h2 className="m-0 mb-3 text-sm font-semibold">
              Sample lesson sections &amp; cues
            </h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {sampleLesson.sections.map((section) => (
                <li
                  key={section.id}
                  className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                  style={{
                    backgroundColor: "var(--studio-rail)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium">
                      {section.name}
                    </div>
                    <div
                      className="font-mono text-[11px] tabular-nums"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {formatTimecode(section.startTime)} to{" "}
                      {formatTimecode(section.endTime)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleLoopSampleSection(section.startTime, section.endTime)
                    }
                    className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--studio-surface-hover)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <Repeat aria-hidden="true" className="h-3 w-3" />
                    <span>Loop section</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section
            className="rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <h2 className="m-0 mb-3 text-sm font-semibold">
              Validated tab notes
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr
                    style={{
                      borderBottom: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-muted)",
                    }}
                  >
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Beat
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Str / Fret
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Pitch
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Fingering
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Conf
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sampleLesson.notes.map((note) => (
                    <tr
                      key={note.id}
                      style={{ borderBottom: "1px solid var(--studio-border)" }}
                    >
                      <td className="py-2 pr-3 font-mono tabular-nums">
                        {note.startBeat.toFixed(1)}
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums">
                        S{note.string} / F{note.fret}
                      </td>
                      <td className="py-2 pr-3 font-mono">
                        {midiToNoteName(note.midiPitch)}
                      </td>
                      <td
                        className="py-2 pr-3 font-mono"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        L:{note.leftFinger ?? "-"} R:{note.rightFinger ?? "-"}
                      </td>
                      <td
                        className="py-2 text-right font-mono tabular-nums"
                        style={{ color: "var(--studio-success)" }}
                      >
                        {Math.round(note.confidence * 100)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
