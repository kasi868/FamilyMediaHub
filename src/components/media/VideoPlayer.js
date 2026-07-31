import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { VideoView, useVideoPlayer } from "expo-video";
import { logDiagnostics, probeVideoStream } from "../../utils/diagnostics";
import { getVideoSource } from "../../utils/media";

const formatPlaybackTime = (seconds) => {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds || 0)));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainingSeconds = safeSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
};

const isTransientPlaybackStop = (error) => {
  const message = String(error?.message || error || "").toLowerCase();
  return message.includes("operation stopped") || message.includes("operation was stopped");
};

export default function VideoPlayer({
  source,
  style,
  contentFit = "cover",
  nativeControls = true,
  allowsFullscreen = true,
  fullscreen,
  fullscreenOptions,
  surfaceType,
  loop = false,
  muted = false,
  posterSource = null,
  shouldPlay = false,
  initialPositionSeconds = 0,
  onFirstFrameRender,
  onPlaybackMetric,
  onPlaybackProgress,
  onPlaybackEnd,
  onFatalPlaybackError,
  onControlsInteraction,
  showCustomControls = true,
}) {
  const playbackStartedAtRef = useRef(0);
  const bufferingStartedAtRef = useRef(0);
  const bufferingMsRef = useRef(0);
  const initialSeekAppliedRef = useRef(false);
  const playbackEndEmittedRef = useRef(false);
  const playbackRequestedRef = useRef(false);
  const retryAttemptsRef = useRef(0);
  const retryTimerRef = useRef(null);
  const hideControlsTimerRef = useRef(null);
  const lastProgressRef = useRef({ currentTime: 0, duration: 0 });
  const shouldPlayRef = useRef(shouldPlay);
  const resolvedFullscreenOptions = fullscreenOptions ?? { enable: fullscreen ?? allowsFullscreen };
  const videoSource = useMemo(() => getVideoSource(source), [source]);
  const player = useVideoPlayer(videoSource, (videoPlayer) => {
    videoPlayer.loop = loop;
    videoPlayer.muted = muted;
    videoPlayer.bufferOptions = {
      preferredForwardBufferDuration: 3,
      minBufferForPlayback: 1,
      waitsToMinimizeStalling: false,
    };
    // Throttle UI churn: lower JS re-render frequency significantly.
    // (Exact semantics depend on expo-video; 0.5s is a safe production compromise.)
    videoPlayer.timeUpdateEventInterval = 0.5;
  });

  const [errorMessage, setErrorMessage] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    shouldPlayRef.current = shouldPlay;
  }, [shouldPlay]);

  useEffect(() => {
    if (!videoSource?.uri) {
      return undefined;
    }

    const headers = videoSource.headers || {};
    logDiagnostics("player_source_set", {
      uri: videoSource.uri,
      contentType: videoSource.contentType,
      hasAuthorization: Boolean(headers.Authorization),
      headers,
    });
    probeVideoStream(videoSource);

    return undefined;
  }, [videoSource]);

  useEffect(() => {
    return () => {
      try {
        // Stop all JS-side timers/subscriptions first.
        clearTimeout(retryTimerRef.current);
        clearTimeout(hideControlsTimerRef.current);

        // Pause first to stop decoder work.
        player.pause?.();

        // expo-video / VideoView player instances vary by version.
        // Try the strongest available teardown methods to avoid native leaks.
        if (typeof player.unload === "function") {
          player.unload();
        } else if (typeof player.stop === "function") {
          player.stop();
        } else if (typeof player.dispose === "function") {
          player.dispose();
        }

        // Break refs to allow GC.
        lastProgressRef.current = { currentTime: 0, duration: 0 };
        playbackRequestedRef.current = false;
        initialSeekAppliedRef.current = false;
        playbackEndEmittedRef.current = false;
        retryAttemptsRef.current = 0;
      } catch {
        // Ignore player teardown races.
      }
    };
  }, [player]);

  useEffect(() => {
    initialSeekAppliedRef.current = false;
    playbackEndEmittedRef.current = false;
    playbackRequestedRef.current = false;
    retryAttemptsRef.current = 0;
    clearTimeout(retryTimerRef.current);
    lastProgressRef.current = { currentTime: 0, duration: 0 };
    setCurrentTime(0);
    setDuration(0);
    setControlsVisible(true);
  }, [videoSource?.uri, initialPositionSeconds]);

  const applyInitialSeek = useCallback(() => {
    const seekSeconds = Number(initialPositionSeconds || 0);
    if (initialSeekAppliedRef.current) return;

    if (seekSeconds <= 0) {
      initialSeekAppliedRef.current = true;
      return;
    }

    if (player.status !== "readyToPlay") {
      return;
    }

    try {
      player.currentTime = seekSeconds;
      setCurrentTime(seekSeconds);
      initialSeekAppliedRef.current = true;
    } catch (error) {
      logDiagnostics("player_initial_seek_failed", {
        error: error?.message || String(error),
        seekSeconds,
        uri: videoSource?.uri,
      });
    }
  }, [initialPositionSeconds, player, videoSource?.uri]);

  useEffect(() => {
    player.loop = loop;
    player.muted = muted;

    if (shouldPlay && videoSource) {
      playbackStartedAtRef.current = Date.now();
      bufferingStartedAtRef.current = Date.now();
      bufferingMsRef.current = 0;

      try {
        applyInitialSeek();
        if (player.status === "readyToPlay" && !playbackRequestedRef.current && !player.playing) {
          playbackRequestedRef.current = true;
          player.play();
        }
      } catch (_error) {
        // Initial autoplay can fail depending on platform playback policy.
      }
      return undefined;
    }

    playbackRequestedRef.current = false;
    player.pause();
    return undefined;
  }, [applyInitialSeek, loop, muted, player, shouldPlay, videoSource]);

  useEffect(() => {
    setErrorMessage("");
    setIsPlaying(Boolean(player.playing));
    setCurrentTime(Number(player.currentTime || 0));
    setDuration(Number(player.duration || 0));

    const playingSubscription = player.addListener?.("playingChange", ({ isPlaying: nextIsPlaying }) => {
      setIsPlaying(Boolean(nextIsPlaying));
    });

    const timeSubscription = player.addListener?.("timeUpdate", ({ currentTime: nextCurrentTime }) => {
      const nextDuration = Number(player.duration || 0);
      const nextTime = Number(nextCurrentTime || 0);
      const nextProgress = {
        currentTime: nextTime,
        duration: nextDuration,
      };
      lastProgressRef.current = nextProgress;

      // Avoid setState storms: throttle React updates to the UI layer.
      const now = Date.now();

      // Avoid pushing progress to parents on every timeUpdate.
      // This prevents cascading rerenders and additional JS churn which can amplify memory pressure.
      const shouldReportNow =
        !lastProgressRef.current.__lastUiUpdateAt ||
        now - lastProgressRef.current.__lastUiUpdateAt >= 250;

      if (shouldReportNow) {
        onPlaybackProgress?.(nextProgress);
      }
      // 250ms max UI update rate
      if (!lastProgressRef.current.__lastUiUpdateAt) {
        lastProgressRef.current.__lastUiUpdateAt = 0;
      }
      if (now - lastProgressRef.current.__lastUiUpdateAt >= 250) {
        lastProgressRef.current.__lastUiUpdateAt = now;
        setCurrentTime(nextProgress.currentTime);
        setDuration(nextDuration);
        onPlaybackMetric?.({
          type: "timeUpdate",
          bufferedPosition: Number(player.bufferedPosition || 0),
          currentTime: nextProgress.currentTime,
          duration: nextDuration,
        });
      }

      if (
        !playbackEndEmittedRef.current &&
        nextDuration > 0 &&
        nextProgress.currentTime > 0 &&
        nextDuration - nextProgress.currentTime <= 1.5
      ) {
        playbackEndEmittedRef.current = true;
        onPlaybackEnd?.(nextProgress);
      }
    });

    const statusSubscription = player.addListener?.("statusChange", ({ status, error }) => {
      if (status === "readyToPlay") {
        retryAttemptsRef.current = 0;
        logDiagnostics("player_ready", { duration: player.duration });
        applyInitialSeek();
        if (bufferingStartedAtRef.current) {
          bufferingMsRef.current += Date.now() - bufferingStartedAtRef.current;
          bufferingStartedAtRef.current = 0;
        }
        onPlaybackMetric?.({
          type: "readyToPlay",
          bufferingMs: bufferingMsRef.current,
          startupMs: playbackStartedAtRef.current ? Date.now() - playbackStartedAtRef.current : 0,
        });
        if (shouldPlayRef.current && !playbackRequestedRef.current && !player.playing) {
          playbackRequestedRef.current = true;
          player.play();
        }
      }

      if (status === "loading" && !bufferingStartedAtRef.current) {
        bufferingStartedAtRef.current = Date.now();
      }

      if (status === "error") {
        const transientStop = isTransientPlaybackStop(error);
        logDiagnostics("player_error", {
          error: error?.message || String(error),
          uri: videoSource?.uri,
          hasAuthorization: Boolean(videoSource?.headers?.Authorization),
          retryAttempts: retryAttemptsRef.current,
          transientStop,
        });
        if (transientStop) {
          onFatalPlaybackError?.(error);
          return;
        }
        const canRetry =
          retryAttemptsRef.current < 2 &&
          Boolean(videoSource?.uri) &&
          typeof player.replaceAsync === "function";
        if (canRetry) {
          retryAttemptsRef.current += 1;
          const delayMs = retryAttemptsRef.current * 800;
          setErrorMessage("Reconnecting video...");
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => {
            player.replaceAsync?.(videoSource)
              ?.then(() => {
                if (shouldPlayRef.current) {
                  playbackRequestedRef.current = false;
                  player.play();
                }
              })
              ?.catch((retryError) => {
                logDiagnostics("player_retry_failed", {
                  error: retryError?.message || String(retryError),
                  uri: videoSource?.uri,
                  retryAttempts: retryAttemptsRef.current,
                });
                setErrorMessage(retryError?.message || error?.message || "Unable to play this video.");
              });
          }, delayMs);
          return;
        }

        setErrorMessage(error?.message || "Unable to play this video.");
        onFatalPlaybackError?.(error);
      }
    });

    return () => {
      onPlaybackProgress?.(lastProgressRef.current);
      clearTimeout(retryTimerRef.current);
      playingSubscription?.remove?.();
      timeSubscription?.remove?.();
      statusSubscription?.remove?.();
    };
  }, [
    applyInitialSeek,
    onPlaybackEnd,
    onFatalPlaybackError,
    onPlaybackMetric,
    onPlaybackProgress,
    player,
    videoSource,
  ]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        try {
          player.pause();
        } catch {
          // Ignore app-state player races.
        }
      }
    });

    return () => subscription.remove?.();
  }, [player]);

  useEffect(() => {
    if (!showCustomControls) {
      return undefined;
    }

    clearTimeout(hideControlsTimerRef.current);
    if (controlsVisible && isPlaying) {
      hideControlsTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
    }

    return () => clearTimeout(hideControlsTimerRef.current);
  }, [controlsVisible, isPlaying, showCustomControls]);

  const toggleControls = useCallback(() => {
    if (!showCustomControls) return;
    onControlsInteraction?.();
    setControlsVisible((visible) => !visible);
  }, [onControlsInteraction, showCustomControls]);

  const togglePlayback = useCallback(() => {
    onControlsInteraction?.();
    try {
      if (player.playing) {
        player.pause();
        setControlsVisible(true);
      } else {
        player.play();
      }
    } catch (_error) {
      // Ignore transient playback toggle failures.
    }
  }, [onControlsInteraction, player]);

  const seekBy = useCallback((seconds) => {
    onControlsInteraction?.();
    try {
      const maxDuration = Number(player.duration || 0) || Number.MAX_SAFE_INTEGER;
      const nextTime = Math.max(0, Math.min(maxDuration, Number(player.currentTime || 0) + seconds));
      player.currentTime = nextTime;
      setCurrentTime(nextTime);
      setControlsVisible(true);
    } catch (_error) {
      // Ignore transient seek failures.
    }
  }, [onControlsInteraction, player]);

  if (!videoSource) {
    return <View style={[styles.fallback, style]} />;
  }

  return (
    <View style={[styles.wrap, style]}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit={contentFit}
        nativeControls={nativeControls && !showCustomControls}
        posterSource={posterSource}
        fullscreenOptions={resolvedFullscreenOptions}
        surfaceType={surfaceType}
        allowsPictureInPicture
        startsPictureInPictureAutomatically={false}
        useExoShutter={false}
        onFirstFrameRender={onFirstFrameRender}
      />

      {showCustomControls ? <Pressable style={styles.tapLayer} onPress={toggleControls} /> : null}

      {showCustomControls && controlsVisible ? (
        <View style={styles.controlsOverlay} pointerEvents="box-none">
          <View style={styles.controlsRow}>
            <TouchableOpacity onPress={() => seekBy(-10)} style={styles.sideControlButton} activeOpacity={0.85}>
              <Ionicons name="play-back" size={30} color="#fff" />
              <Text style={styles.seekText}>10s</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={togglePlayback} style={styles.controlButton} activeOpacity={0.85}>
              <Ionicons name={isPlaying ? "pause" : "play"} size={42} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => seekBy(10)} style={styles.sideControlButton} activeOpacity={0.85}>
              <Ionicons name="play-forward" size={30} color="#fff" />
              <Text style={styles.seekText}>10s</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.timeRow}>
            <Text style={styles.timeText}>{formatPlaybackTime(currentTime)}</Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }]} />
            </View>
            <Text style={styles.timeText}>{formatPlaybackTime(duration)}</Text>
          </View>
        </View>
      ) : null}

      {errorMessage ? (
        <View style={styles.errorOverlay}>
          <Text style={styles.errorText}>{errorMessage}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: "#111827",
    overflow: "hidden",
  },
  video: {
    width: "100%",
    height: "100%",
  },
  fallback: {
    backgroundColor: "#DBEAFE",
  },
  tapLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  controlsOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.24)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 28,
  },
  controlButton: {
    backgroundColor: "rgba(0,0,0,0.58)",
    width: 74,
    height: 74,
    borderRadius: 37,
    justifyContent: "center",
    alignItems: "center",
  },
  sideControlButton: {
    backgroundColor: "rgba(0,0,0,0.52)",
    width: 62,
    height: 62,
    borderRadius: 31,
    justifyContent: "center",
    alignItems: "center",
  },
  seekText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    marginTop: -3,
  },
  timeRow: {
    position: "absolute",
    left: 20,
    right: 20,
    bottom: 118,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  timeText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "700",
    minWidth: 42,
    textAlign: "center",
  },
  progressTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
    backgroundColor: "rgba(255,255,255,0.35)",
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
    backgroundColor: "#FFFFFF",
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: "#000",
  },
  errorText: {
    color: "#fff",
    fontSize: 14,
    textAlign: "center",
  },
});
