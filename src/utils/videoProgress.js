import AsyncStorage from "@react-native-async-storage/async-storage";
import { getMediaItemId } from "./media";
import { ENDPOINTS } from "../config/endpoints";
import { apiRequest } from "../services/api";

const STORAGE_PREFIX = "@family-media-hub/video-progress";
const RESUME_MAP_KEY = "resumeMap";
export const MIN_RESUME_SECONDS = 0.5;
export const END_CLEAR_REMAINING_SECONDS = 30;
export const COMPLETE_REMAINING_SECONDS = 15;

const getRemoteProgressKey = (itemOrKey) => {
  const mediaId = getMediaItemId(itemOrKey);
  if (mediaId !== undefined && mediaId !== null && String(mediaId).trim() !== "") {
    return String(mediaId);
  }

  if (typeof itemOrKey === "number") {
    return String(itemOrKey);
  }

  if (typeof itemOrKey === "string" && /^\d+$/.test(itemOrKey.trim())) {
    return itemOrKey.trim();
  }

  return null;
};

export const getVideoProgressOwnerKey = (user) => {
  const accountType = user?.account_type || user?.accountType || user?.role || "user";
  const childId = user?.child_id || user?.childId || user?.child?.id || user?.profile?.id || null;
  const parentId = user?.parent_id || user?.parentId || user?.parent?.id || null;
  const userId = user?.id || user?.user_id || user?.userId || "guest";

  return [accountType, parentId, childId, userId].filter(Boolean).join(":");
};

export const getVideoProgressVideoKey = (itemOrKey) => {
  if (!itemOrKey) return null;
  if (typeof itemOrKey === "string" || typeof itemOrKey === "number") return String(itemOrKey);

  return String(
    getMediaItemId(itemOrKey) ||
      itemOrKey?.file_path ||
      itemOrKey?.backup_file_path ||
      itemOrKey?.storage_path ||
      itemOrKey?.local_uri ||
      itemOrKey?.localUri ||
      itemOrKey?.previewUri ||
      itemOrKey?.backup_id ||
      itemOrKey?.uri ||
      itemOrKey?.url ||
      itemOrKey?.download_url ||
      itemOrKey?.original_file_name ||
      ""
  );
};

const getStorageKey = (owner, itemOrKey) => {
  const ownerKey = typeof owner === "string" ? owner : getVideoProgressOwnerKey(owner);
  const videoKey = getVideoProgressVideoKey(itemOrKey);
  return ownerKey && videoKey ? `${STORAGE_PREFIX}/${ownerKey}/${videoKey}` : null;
};

const getResumeMapStorageKey = (owner) => {
  const ownerKey = typeof owner === "string" ? owner : getVideoProgressOwnerKey(owner);
  return ownerKey ? `${STORAGE_PREFIX}/${ownerKey}/${RESUME_MAP_KEY}` : null;
};

const getDistributedOptions = (options = {}) =>
  typeof options === "string" ? { token: options } : options || {};

const firstFiniteNumber = (...values) => {
  for (const value of values) {
    if (value === undefined || value === null || value === "") {
      continue;
    }

    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  return 0;
};

const unwrapProgressPayload = (progress) => {
  if (!progress) return {};
  if (Array.isArray(progress)) return progress[0] || {};

  return (
    progress.progress ||
    progress.video_progress ||
    progress.videoProgress ||
    progress.watch_progress ||
    progress.watchProgress ||
    progress.resume ||
    progress.item ||
    progress.data ||
    progress.result ||
    progress
  );
};

const getProgressMediaId = (source, fallbackMediaId = null) => {
  const mediaId =
    source?.mediaId ??
    source?.media_id ??
    source?.videoKey ??
    source?.video_key ??
    source?.videoId ??
    source?.video_id ??
    source?.digital_file_id ??
    source?.file_id ??
    fallbackMediaId;

  return mediaId === undefined || mediaId === null || mediaId === "" ? null : String(mediaId);
};

const normalizeProgress = (progress, expectedMediaId = null) => {
  const source = unwrapProgressPayload(progress);
  const positionMs = firstFiniteNumber(
    source.positionMs,
    source.position_ms,
    source.currentTimeMs,
    source.current_time_ms,
    source.resumePositionMs,
    source.resume_position_ms
  );
  const durationMs = firstFiniteNumber(source.durationMs, source.duration_ms);
  const positionSeconds = Math.max(
    0,
    positionMs
      ? positionMs / 1000
      : firstFiniteNumber(
          source.positionSeconds,
          source.position_seconds,
          source.resumePositionSeconds,
          source.resume_position_seconds,
          source.resumePosition,
          source.resume_position,
          source.currentTime,
          source.current_time,
          source.current_seconds,
          source.played_seconds,
          source.watched_seconds,
          source.progressSeconds,
          source.progress_seconds,
          source.lastPosition,
          source.last_position,
          source.last_position_seconds,
          source.position
        )
  );
  const durationSeconds = Math.max(
    0,
    durationMs
      ? durationMs / 1000
      : firstFiniteNumber(
          source.durationSeconds,
          source.duration_seconds,
          source.videoDurationSeconds,
          source.video_duration_seconds,
          source.totalSeconds,
          source.total_seconds,
          source.videoDuration,
          source.video_duration,
          source.duration
        )
  );

  const mediaId = getProgressMediaId(source, expectedMediaId);
  const completed = Boolean(
    source.completed ??
      source.is_completed ??
      source.isCompleted ??
      (durationSeconds > 0 && positionSeconds >= durationSeconds - COMPLETE_REMAINING_SECONDS)
  );
  const updatedAt =
    source.updatedAt ||
    source.updated_at ||
    source.lastWatchedAt ||
    source.last_watched_at ||
    new Date().toISOString();

  return {
    mediaId,
    lastPosition: positionSeconds,
    positionSeconds,
    duration: durationSeconds,
    durationSeconds,
    completed,
    lastWatchedAt: updatedAt,
    updatedAt,
  };
};

const getUpdatedAtMs = (progress) => {
  const time = new Date(progress?.updatedAt || progress?.updated_at || 0).getTime();
  return Number.isNaN(time) ? 0 : time;
};

const toUnixSeconds = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }

  const parsed = new Date(value || Date.now()).getTime();
  return Number.isNaN(parsed) ? Math.floor(Date.now() / 1000) : Math.floor(parsed / 1000);
};

export const shouldOfferResume = (progress, expectedMediaId = null) => {
  const currentMediaId = expectedMediaId ? String(expectedMediaId) : null;
  const savedMediaId = progress?.mediaId ? String(progress.mediaId) : null;
  const position = Number(progress?.lastPosition ?? progress?.positionSeconds ?? 0);
  const duration = Number(progress?.duration ?? progress?.durationSeconds ?? 0);

  if (progress?.completed) return false;
  if (position < MIN_RESUME_SECONDS) return false;
  if (!savedMediaId && !currentMediaId) return false;
  if (currentMediaId && savedMediaId && savedMediaId !== currentMediaId) return false;

  const resumeCutoff = duration > END_CLEAR_REMAINING_SECONDS ? duration - END_CLEAR_REMAINING_SECONDS : Number.POSITIVE_INFINITY;
  if (duration > 0 && position >= resumeCutoff) return false;
  return true;
};

export const loadVideoProgress = async (owner, itemOrKey, options = {}) => {
  const { token } = getDistributedOptions(options);
  if (!token) {
    return loadVideoProgressLocal(owner, itemOrKey);
  }

  return loadDistributedVideoProgress(owner, itemOrKey, options);
};

const loadVideoProgressLocal = async (owner, itemOrKey) => {
  try {
    const videoKey = getVideoProgressVideoKey(itemOrKey);
    if (!videoKey) return null;

    const mapStorageKey = getResumeMapStorageKey(owner);
    if (mapStorageKey) {
      const rawMapValue = await AsyncStorage.getItem(mapStorageKey);
      const resumeMap = rawMapValue ? JSON.parse(rawMapValue) : {};
      const mappedProgress = normalizeProgress(resumeMap?.[videoKey], videoKey);
      if (shouldOfferResume(mappedProgress, videoKey)) {
        return mappedProgress;
      }
    }

    const storageKey = getStorageKey(owner, itemOrKey);
    if (!storageKey) return null;

    const rawValue = await AsyncStorage.getItem(storageKey);
    if (!rawValue) return null;

    const parsed = normalizeProgress(JSON.parse(rawValue), videoKey);
    return shouldOfferResume(parsed, videoKey) ? parsed : null;
  } catch (error) {
    console.warn("[VideoProgress] Failed to load progress", error?.message || error);
    return null;
  }
};

const saveVideoProgressLocal = async (owner, itemOrKey, progress) => {
  try {
    const videoKey = getVideoProgressVideoKey(itemOrKey);
    if (!videoKey) return;

    const storageKey = getStorageKey(owner, itemOrKey);
    if (!storageKey) return;

    const normalized = normalizeProgress(progress, videoKey);
    const progressToSave = {
      mediaId: videoKey,
      lastPosition: normalized.positionSeconds,
      positionSeconds: normalized.positionSeconds,
      duration: normalized.durationSeconds,
      durationSeconds: normalized.durationSeconds,
      completed: normalized.completed,
      lastWatchedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const mapStorageKey = getResumeMapStorageKey(owner);
    if (mapStorageKey) {
      const rawMapValue = await AsyncStorage.getItem(mapStorageKey);
      const resumeMap = rawMapValue ? JSON.parse(rawMapValue) : {};

      if (shouldOfferResume(progressToSave, videoKey)) {
        resumeMap[videoKey] = progressToSave;
      } else {
        delete resumeMap[videoKey];
      }

      await AsyncStorage.setItem(mapStorageKey, JSON.stringify(resumeMap));
    }

    if (!shouldOfferResume(progressToSave, videoKey)) {
      await AsyncStorage.removeItem(storageKey);
      return;
    }

    await AsyncStorage.setItem(storageKey, JSON.stringify(progressToSave));
  } catch (error) {
    console.warn("[VideoProgress] Failed to save progress", error?.message || error);
  }
};

const clearVideoProgressLocal = async (owner, itemOrKey) => {
  try {
    const videoKey = getVideoProgressVideoKey(itemOrKey);
    const storageKey = getStorageKey(owner, itemOrKey);
    if (storageKey) await AsyncStorage.removeItem(storageKey);

    const mapStorageKey = getResumeMapStorageKey(owner);
    if (mapStorageKey && videoKey) {
      const rawMapValue = await AsyncStorage.getItem(mapStorageKey);
      const resumeMap = rawMapValue ? JSON.parse(rawMapValue) : {};
      delete resumeMap[videoKey];
      await AsyncStorage.setItem(mapStorageKey, JSON.stringify(resumeMap));
    }
  } catch (error) {
    console.warn("[VideoProgress] Failed to clear progress", error?.message || error);
  }
};

const loadVideoProgressRemote = async (owner, itemOrKey, options = {}) => {
  const { token } = getDistributedOptions(options);
  const remoteKey = getRemoteProgressKey(itemOrKey);

  if (!token || !remoteKey) {
    return null;
  }

  try {
    const response = await apiRequest(ENDPOINTS.media.videoProgress(remoteKey), { token });
    const progress = normalizeProgress(response, remoteKey);
    if (shouldOfferResume(progress, remoteKey)) {
      console.log("[VideoProgress] Remote resume loaded", {
        remoteKey,
        mediaId: progress.mediaId,
        positionSeconds: progress.positionSeconds,
        durationSeconds: progress.durationSeconds,
      });
      return progress;
    }

    console.log("[VideoProgress] Remote progress not resumable", {
      remoteKey,
      response,
      progress,
    });
    return null;
  } catch (error) {
    console.warn("[VideoProgress] Remote load unavailable", error?.message || error);
    return null;
  }
};

const saveVideoProgressRemote = async (owner, itemOrKey, progress, options = {}) => {
  const { token } = getDistributedOptions(options);
  const remoteKey = getRemoteProgressKey(itemOrKey);

  if (!token || !remoteKey) {
    return;
  }

  const normalized = normalizeProgress(progress, remoteKey);

  try {
    await apiRequest(ENDPOINTS.media.videoProgress(remoteKey), {
      method: "PUT",
      token,
      body: {
        video_key: remoteKey,
        media_id: getMediaItemId(itemOrKey) || undefined,
        owner_key: typeof owner === "string" ? owner : getVideoProgressOwnerKey(owner),
        last_position: normalized.positionSeconds,
        position_seconds: normalized.positionSeconds,
        duration: normalized.durationSeconds,
        duration_seconds: normalized.durationSeconds,
        completed: normalized.completed,
        last_watched_at: toUnixSeconds(normalized.lastWatchedAt),
        updated_at: normalized.updatedAt,
      },
    });
  } catch (error) {
    console.warn("[VideoProgress] Remote save unavailable", error?.message || error);
  }
};

const clearVideoProgressRemote = async (owner, itemOrKey, options = {}) => {
  const { token } = getDistributedOptions(options);
  const remoteKey = getRemoteProgressKey(itemOrKey);

  if (!token || !remoteKey) {
    return;
  }

  try {
    await apiRequest(ENDPOINTS.media.videoProgress(remoteKey), {
      method: "DELETE",
      token,
    });
  } catch (error) {
    console.warn("[VideoProgress] Remote clear unavailable", error?.message || error);
  }
};

export const loadDistributedVideoProgress = async (owner, itemOrKey, options = {}) => {
  const [remoteProgress, localProgress] = await Promise.all([
    loadVideoProgressRemote(owner, itemOrKey, options),
    loadVideoProgressLocal(owner, itemOrKey),
  ]);

  const progress =
    remoteProgress && localProgress
      ? getUpdatedAtMs(localProgress) > getUpdatedAtMs(remoteProgress)
        ? localProgress
        : remoteProgress
      : remoteProgress || localProgress;

  if (progress && progress === remoteProgress) {
    await saveVideoProgressLocal(owner, itemOrKey, remoteProgress);
  }

  if (progress && progress === localProgress) {
    await saveVideoProgressRemote(owner, itemOrKey, localProgress, options);
  }

  return progress;
};

export const saveVideoProgress = async (owner, itemOrKey, progress, options = {}) => {
  await saveVideoProgressLocal(owner, itemOrKey, progress);
  await saveVideoProgressRemote(owner, itemOrKey, progress, options);
};

export const clearVideoProgress = async (owner, itemOrKey, options = {}) => {
  await clearVideoProgressLocal(owner, itemOrKey);
  await clearVideoProgressRemote(owner, itemOrKey, options);
};

export const formatWatchTime = (seconds) => {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds || 0)));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainingSeconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
};
