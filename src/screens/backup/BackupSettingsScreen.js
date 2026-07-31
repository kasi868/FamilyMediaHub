import React, { useCallback, useEffect, useMemo, useReducer } from "react";
import {
  ActivityIndicator,
  Linking,
  InteractionManager,
  ScrollView,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AppHeader from "../../components/navigation/AppHeader";
import { useAuth } from "../../hooks/useAuth";
import { useProfile } from "../../context/ProfileContext";
import useUploadPicker from "../../hooks/useUploadPicker";
import { backupAutoSyncService, getEnabledBackupMediaTypes } from "../../services/backupAutoSyncService";
import { backupBackgroundTask } from "../../services/backupBackgroundTask";
import { backupFileScanService } from "../../services/backupFileScanService";
import { backupService } from "../../services/backupService";
import { backupStatusNotifier } from "../../services/backupStatusNotifier";
import {
  ensureRegisteredDevice,
  getLoggedInChildId,
  getRegisteredDeviceId,
  isChildAccount,
} from "../../utils/deviceRegistration";
import { borderRadius, layout, spacing, typography } from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";

const bytesToGb = (bytes = 0) => `${(Number(bytes || 0) / (1024 * 1024 * 1024)).toFixed(2)} GB`;

const formatCount = (value = 0) => Number(value || 0).toLocaleString();
const BACKUP_TYPES = ["photo", "video", "file"];

const mediaTypeLabel = (type) =>
  type === "photo" ? "Photos" : type === "video" ? "Videos" : "Files";

const getSelectedMediaTypes = (settings) => getEnabledBackupMediaTypes(settings);

const getSettingsForMediaTypes = (mediaTypes = [], extra = {}) => {
  const selected = new Set(mediaTypes);
  return {
    ...extra,
    backupPhotos: selected.has("photo"),
    backupVideos: selected.has("video"),
    backupFiles: selected.has("file"),
    mediaTypes: BACKUP_TYPES.filter((type) => selected.has(type)),
  };
};

const getFileKind = (item) => {
  const type = String(item.content_type || "").toLowerCase();
  const name = String(item.file_name || "").toLowerCase();

  if (type.startsWith("video/") || /\.(mp4|mov|mkv|avi)$/.test(name)) {
    return "video";
  }

  if (type.startsWith("image/") || /\.(jpg|jpeg|png|heic|webp)$/.test(name)) {
    return "photo";
  }

  return "file";
};

const formatLastBackup = (value) => {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Not yet";
  }

  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const getBackupItemIdentity = (item = {}) => {
  const candidates = [
    item.id,
    item.upload_id || item.uploadId,
    item.sha256_hash || item.sha256Hash,
    item.local_uri || item.localUri || item.uri,
    item.file_path || item.filePath,
    item.original_file_name || item.originalFileName || item.file_name || item.fileName || item.name,
    `${item.file_name || item.fileName || item.name || ""}:${item.file_size || item.fileSize || item.size || 0}:${item.content_type || item.contentType || item.mimeType || ""}`,
  ];

  return String(candidates.find(Boolean) || "");
};

const dedupeBackupItems = (items = []) => {
  const seen = new Set();

  return (Array.isArray(items) ? items : []).filter((item) => {
    const identity = getBackupItemIdentity(item);
    if (!identity || seen.has(identity)) {
      return false;
    }

    seen.add(identity);
    return true;
  });
};

const initialState = {
  settings: null,
  snapshot: { items: [], meta: {}, storageType: "pending" },
  resolvedDeviceId: null,
  isTogglingSync: false,
  scanMessage: "",
};

const LIVE_SCAN_COUNT_FIELDS = [
  "last_autosync_scan_count",
  "last_autosync_discovered_count",
  "last_autosync_photo_count",
  "last_autosync_video_count",
  "last_autosync_file_count",
];

const mergeLiveScanSnapshot = (currentSnapshot = {}, nextSnapshot = {}) => {
  const currentMeta = currentSnapshot.meta || {};
  const nextMeta = nextSnapshot.meta || {};
  const isCurrentScanRunning =
    currentMeta.last_autosync_running && currentMeta.last_autosync_phase === "scanning";
  const isNextScanRunning =
    nextMeta.last_autosync_running && nextMeta.last_autosync_phase === "scanning";

  if (!isCurrentScanRunning || !isNextScanRunning) {
    return nextSnapshot;
  }

  const meta = { ...nextMeta };
  LIVE_SCAN_COUNT_FIELDS.forEach((field) => {
    meta[field] = Math.max(Number(currentMeta[field] || 0), Number(nextMeta[field] || 0));
  });

  return { ...nextSnapshot, meta };
};

function backupSettingsReducer(state, action) {
  switch (action.type) {
    case "SET_DATA":
      return {
        ...state,
        settings: action.settings,
        snapshot: mergeLiveScanSnapshot(state.snapshot, action.snapshot),
      };
    case "UPDATE_SETTINGS":
      return { ...state, settings: action.settings };
    case "SET_DEVICE_ID":
      return { ...state, resolvedDeviceId: action.deviceId || null };
    case "SCAN_PROGRESS":
      return {
        ...state,
        scanMessage: action.message,
        snapshot: action.meta
          ? {
              ...state.snapshot,
              meta: {
                ...state.snapshot.meta,
                ...action.meta,
              },
            }
          : state.snapshot,
      };
    case "TOGGLE_SYNC_START":
      return { ...state, isTogglingSync: true, scanMessage: "" };
    case "TOGGLE_SYNC_END":
      return { ...state, isTogglingSync: false };
    default:
      return state;
  }
}

export default function BackupSettingsScreen({ navigation, onOpenMenu }) {
  const { authToken, currentUser, parentDevices, refreshDevices, loadDeviceChildren } = useAuth();
  const { viewerProfile } = useProfile();
  const { pickUploadFiles } = useUploadPicker();

  const [state, dispatch] = useReducer(backupSettingsReducer, initialState);
  const { settings, snapshot, isTogglingSync, scanMessage } = state;

  const isAutoSyncEnabled = Boolean(settings?.autoSyncEnabled);
  const mediaTypes = getSelectedMediaTypes(settings);
  const photos = mediaTypes.includes("photo");
  const videos = mediaTypes.includes("video");
  const files = mediaTypes.includes("file");
  const hasSelectedBackupType = mediaTypes.some((type) => BACKUP_TYPES.includes(type));
  const isBackupActive = hasSelectedBackupType && Boolean(settings?.autoSyncEnabled);

  const deviceId = state.resolvedDeviceId || getRegisteredDeviceId(currentUser, parentDevices);

  const childId = getLoggedInChildId(currentUser);

  const backupStats = useMemo(() => {
    const items = dedupeBackupItems(snapshot.items || []);
    const isLiveScanning = Boolean(
      snapshot.meta?.last_autosync_running && snapshot.meta?.last_autosync_phase === "scanning"
    );
    const scannedStats = {
      photo: {
        count: Number(snapshot.meta?.last_autosync_photo_count || 0),
        bytes: Number(snapshot.meta?.last_autosync_photo_bytes || 0),
        deviceCount: Number(snapshot.meta?.last_autosync_photo_device_count || 0),
      },
      video: {
        count: Number(snapshot.meta?.last_autosync_video_count || 0),
        bytes: Number(snapshot.meta?.last_autosync_video_bytes || 0),
        deviceCount: Number(snapshot.meta?.last_autosync_video_device_count || 0),
      },
      file: {
        count: Number(snapshot.meta?.last_autosync_file_count || 0),
        bytes: Number(snapshot.meta?.last_autosync_file_bytes || 0),
        deviceCount: Number(snapshot.meta?.last_autosync_file_count || 0),
      },
    };
    const queuedStats = {
      photo: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
      file: { count: 0, bytes: 0 },
    };
    const queueStats = {
      pending: 0,
      uploading: 0,
      complete: 0,
      failed: 0,
    };
    const uploadedStats = {
      photo: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
      file: { count: 0, bytes: 0 },
    };

    let totalQueueBytes = 0;
    let uploadedQueueBytes = 0;

    for (const item of items) {
      const kind = getFileKind(item);
      const size = Number(item.file_size || 0);
      const status = String(item.status || "").toUpperCase();

      queuedStats[kind].count += 1;
      queuedStats[kind].bytes += size;

      totalQueueBytes += size;
      uploadedQueueBytes += Math.min(Number(item.bytes_received || 0), size);

      if (status === "COMPLETE") {
        queueStats.complete += 1;
        uploadedStats[kind].count += 1;
        uploadedStats[kind].bytes += size;
      } else if (status === "FAILED") {
        queueStats.failed += 1;
      } else if (status === "UPLOADING") {
        queueStats.uploading += 1;
      } else {
        queueStats.pending += 1;
      }
    }

    const photoUploadedCount = isLiveScanning ? 0 : uploadedStats.photo.count;
    const videoUploadedCount = isLiveScanning ? 0 : uploadedStats.video.count;
    const fileUploadedCount = isLiveScanning ? 0 : uploadedStats.file.count;
    const getTotalCount = (kind) =>
      isLiveScanning && scannedStats[kind].count > 0
        ? scannedStats[kind].count
        : queuedStats[kind].count || scannedStats[kind].count;
    const photoTotalCount = getTotalCount("photo");
    const videoTotalCount = getTotalCount("video");
    const fileTotalCount = getTotalCount("file");

    return {
      photo: {
        uploadedCount: photoUploadedCount,
        totalCount: photoTotalCount,
        bytes:
          queuedStats.photo.bytes > 0
            ? queuedStats.photo.bytes
            : scannedStats.photo.bytes,
      },
      video: {
        uploadedCount: videoUploadedCount,
        totalCount: videoTotalCount,
        bytes:
          queuedStats.video.bytes > 0
            ? queuedStats.video.bytes
            : scannedStats.video.bytes,
      },
      file: {
        uploadedCount: fileUploadedCount,
        totalCount: fileTotalCount,
        bytes:
          queuedStats.file.bytes > 0
            ? queuedStats.file.bytes
            : scannedStats.file.bytes,
      },
      queue: queueStats,
      totalCount: items.length,
      percent: totalQueueBytes ? Math.min(100, Math.round((uploadedQueueBytes / totalQueueBytes) * 100)) : 0,
    };
  }, [snapshot]);

  useEffect(() => {
    let isCancelled = false;
    let intervalId;

    const loadState = async () => {
      if (isCancelled) return;
      const [nextSettings, nextSnapshot] = await Promise.all([
        backupAutoSyncService.getSettings(),
        backupService.getQueueSnapshot(),
      ]);

      if (!isCancelled) {
        dispatch({
          type: "SET_DATA",
          settings: nextSettings,
          snapshot: nextSnapshot,
        });
      }
    };

    const task = InteractionManager.runAfterInteractions(() => {
      if (isCancelled) return;

      loadState().catch(console.error);
      intervalId = setInterval(() => {
        loadState().catch(console.error);
      }, 1000);
    });

    return () => {
      isCancelled = true;
      task.cancel();
      if (intervalId) {
        clearInterval(intervalId);
      }
    };
  }, []);

  const getBackupContext = useCallback(async (nextSettings) => {
    if (!authToken || !currentUser) {
      dispatch({ type: "SCAN_PROGRESS", message: "Sign in before starting backup." });
      return null;
    }

    const resolvedDeviceId =
      deviceId ||
      (await ensureRegisteredDevice({
        authToken,
        currentUser,
        parentDevices,
        refreshDevices,
        childId,
        loadDeviceChildren,
      }).catch(() => null));

    if (!resolvedDeviceId) {
      dispatch({
        type: "SCAN_PROGRESS",
        message: isChildAccount(currentUser)
          ? "Unable to prepare child backup. Restart the backend and try again."
          : "Unable to prepare this device for backup.",
      });
      return null;
    }

    dispatch({ type: "SET_DEVICE_ID", deviceId: resolvedDeviceId });

    return {
      token: authToken,
      deviceId: resolvedDeviceId,
      childId,
      settings: nextSettings,
    };
  }, [
    authToken,
    childId,
    currentUser,
    deviceId,
    loadDeviceChildren,
    parentDevices,
    refreshDevices,
  ]);

  const enqueuePickedFiles = useCallback(async (nextSettings, options = {}) => {
    const context = await getBackupContext(nextSettings);
    if (!context) {
      return false;
    }

    let assets = [];

    if (Platform.OS === "android") {
      dispatch({
        type: "SCAN_PROGRESS",
        message: options.requestFolder ? "Choose a folder for file backup..." : "Scanning selected folders...",
      });
      const scanResult = await backupFileScanService.scanStoredDirectories({
        requestIfEmpty: true,
        requestDirectory: Boolean(options.requestFolder),
      });

      if (scanResult.permissionError) {
        dispatch({ type: "SCAN_PROGRESS", message: scanResult.reason || "Choose a folder for file backup." });
        return false;
      }

      assets = scanResult.assets || [];
      if (!assets.length) {
        dispatch({ type: "SCAN_PROGRESS", message: "No supported files found in selected folders." });
        return true;
      }
    } else {
      const pickedFiles = await pickUploadFiles("files", { allowAllFiles: true });

      if (!pickedFiles.length) {
        dispatch({ type: "SCAN_PROGRESS", message: "Choose files to start file backup." });
        return false;
      }

      const now = Date.now();
      assets = pickedFiles.map((file, index) => ({
        ...file,
        id: `file-backup-${now}-${index}`,
        uri: file.uri,
        localUri: file.uri,
        local_uri: file.uri,
        name: file.name || file.fileName || `file-${now}-${index}`,
        fileName: file.fileName || file.name || `file-${now}-${index}`,
        originalFileName: file.fileName || file.name || `file-${now}-${index}`,
        original_file_name: file.fileName || file.name || `file-${now}-${index}`,
        mimeType: file.mimeType || file.type || "application/octet-stream",
        content_type: file.mimeType || file.type || "application/octet-stream",
        type: file.mimeType || file.type || "application/octet-stream",
        size: file.size || file.fileSize || 0,
        fileSize: file.size || file.fileSize || 0,
        file_size: file.size || file.fileSize || 0,
        mediaType: "file",
        kind: "file",
        dedup_key: `file:${file.name || file.fileName || file.uri}:${file.size || file.fileSize || 0}:${file.uri}`,
        dedupKey: `file:${file.name || file.fileName || file.uri}:${file.size || file.fileSize || 0}:${file.uri}`,
      }));
    }

    const queued = await backupService.enqueueAssets(assets, {
      device_id: context.deviceId,
      child_id: context.childId,
    });

    dispatch({ type: "SCAN_PROGRESS", message: `${queued.length} files queued for backup.` });
    return Platform.OS === "android" || queued.length > 0;
  }, [getBackupContext, pickUploadFiles]);

  const updateMediaType = async (type, enabled) => {
    if (isTogglingSync) {
      return;
    }

    dispatch({ type: "TOGGLE_SYNC_START" });

    const nextMediaTypes = new Set(mediaTypes);

    if (enabled) {
      nextMediaTypes.add(type);
    } else {
      nextMediaTypes.delete(type);
    }

    const selectedTypes = BACKUP_TYPES.filter((backupType) => nextMediaTypes.has(backupType));

    try {
      if (enabled && type !== "file") {
        await requestSelectedMediaPermissions([type]);
      }

      if (!selectedTypes.length) {
        const nextSettings = await backupAutoSyncService.updateSettings(
          getSettingsForMediaTypes([], {
            autoSyncEnabled: false,
            enabled: false,
          })
        );

        dispatch({ type: "UPDATE_SETTINGS", settings: nextSettings });
        await backupAutoSyncService.stopNow();
        await backupBackgroundTask.saveContext(null).catch(() => {});
        await backupBackgroundTask.unregister?.().catch(() => {});
        dispatch({ type: "SCAN_PROGRESS", message: `${type === "photo" ? "Photos" : type === "video" ? "Videos" : "Files"} backup stopped.` });
        return;
      }

      if (isAutoSyncEnabled) {
        await backupAutoSyncService.stopActiveRun({ phase: "updating_categories" });
      }

      const nextSettings = await backupAutoSyncService.updateSettings(
        getSettingsForMediaTypes(selectedTypes, {
          autoSyncEnabled: true,
          enabled: true,
        })
      );

      if (enabled && type === "file") {
        const queuedFiles = await enqueuePickedFiles(nextSettings, { requestFolder: true });
        if (!queuedFiles) {
          const rolledBackTypes = selectedTypes.filter((selectedType) => selectedType !== "file");
          const rolledBackSettings = await backupAutoSyncService.updateSettings(
            getSettingsForMediaTypes(rolledBackTypes, {
              autoSyncEnabled: rolledBackTypes.length > 0,
              enabled: rolledBackTypes.length > 0,
            })
          );
          dispatch({ type: "UPDATE_SETTINGS", settings: rolledBackSettings });
          return;
        }
      }

      dispatch({ type: "UPDATE_SETTINGS", settings: nextSettings });
      dispatch({
        type: "SCAN_PROGRESS",
        message: `${mediaTypeLabel(type)} backup ${enabled ? "started" : "stopped"}.`,
      });

      startBackupNow(nextSettings);
    } catch (error) {
      const message = error?.message || "Permission required";
      dispatch({ type: "SCAN_PROGRESS", message: `Error: ${message}` });

      if (error?.permanent) {
        Alert.alert(
          `${mediaTypeLabel(type)} permission required`,
          "Android is blocking permission prompts for this app. Open Settings, allow Photos and Videos access, then come back and turn backup on again.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Open Settings",
              onPress: () => {
                Linking.openSettings?.().catch(() => {});
              },
            },
          ]
        );
      }
    } finally {
      dispatch({ type: "TOGGLE_SYNC_END" });
      setTimeout(() => dispatch({ type: "SCAN_PROGRESS", message: "" }), 5000);
    }
  };

  const requestSelectedMediaPermissions = useCallback(async (selectedTypes) => {
    for (const type of selectedTypes) {
      if (type !== "photo" && type !== "video") {
        continue;
      }

      const permission = await backupAutoSyncService.ensureMediaTypePermission({
        type,
        shouldRequestIfLimited: true,
      });

      if (!permission?.granted) {
        const error = new Error(permission?.message || "Media permission is required to start backup.");
        error.permanent = Boolean(permission?.permanent || permission?.canAskAgain === false);
        error.permission = permission;
        throw error;
      }
    }
  }, []);

  const dispatchBackupProgress = useCallback((progress = {}) => {
    const phase = progress.phase || "scanning";
    const scanned = Math.max(0, Number(progress.scanned || 0));
    const discovered = Math.max(0, Number(progress.discovered || scanned));

    if (phase === "scanning") {
      const meta = {
        last_autosync_phase: "scanning",
        last_autosync_running: true,
      };

      if (scanned > 0 || progress.scanStage === "complete") {
        meta.last_autosync_scan_count = scanned;
      }

      if (discovered > 0) {
        meta.last_autosync_discovered_count = discovered;
      }

      if (progress.typeCounts) {
        meta.last_autosync_photo_count = Math.max(0, Number(progress.typeCounts.photo || 0));
        meta.last_autosync_video_count = Math.max(0, Number(progress.typeCounts.video || 0));
        meta.last_autosync_file_count = Math.max(0, Number(progress.typeCounts.file || 0));
      }

      dispatch({
        type: "SCAN_PROGRESS",
        message: "",
        meta,
      });
      return;
    }

    dispatch({
      type: "SCAN_PROGRESS",
      message: progress?.item?.file_name
        ? `Uploading ${progress.item.file_name}`
        : "Uploading scanned media...",
      meta: {
        last_autosync_phase: phase,
        last_autosync_running: true,
        last_autosync_current_file: progress?.item?.file_name || "",
      },
    });
  }, []);

  const startBackupNow = useCallback(async (nextSettings) => {
    const context = await getBackupContext(nextSettings);
    if (!context) {
      return;
    }

    await backupBackgroundTask.saveContext(context).catch(() => {});
    await backupBackgroundTask.register({
      intervalMinutes: nextSettings.intervalMinutes,
    }).catch(() => {});
    if (Platform.OS === "android") {
      await backupStatusNotifier.startAndroidWorker({
        body: "Backup is starting...",
      }).catch(() => {});
    }

    backupAutoSyncService.runOnce({
      ...context,
      forceRun: true,
      onProgress: dispatchBackupProgress,
    }).catch((error) => {
      dispatch({ type: "SCAN_PROGRESS", message: `Error: ${error?.message || "Unable to start backup."}` });
    });
  }, [dispatchBackupProgress, getBackupContext]);

  const showSkippedList = () => {
    const list = snapshot.meta?.last_autosync_skipped_list;
    if (!list || list.length === 0) {
      Alert.alert("No files skipped", "The last scan didn't skip any files.");
      return;
    }

    Alert.alert(
      "Skipped Files",
      `The following ${list.length} files were skipped because they were unreadable:\n\n${list
        .slice(0, 10)
        .join("\n")}${list.length > 10 ? "\n...and more" : ""}`
    );
  };

  const autoSyncRunning = isBackupActive && Boolean(snapshot.meta?.last_autosync_running);
  const attentionMessage = snapshot.meta?.last_autosync_error || snapshot.meta?.last_autosync_scan_error || "";
  const permissionRequired = isBackupActive && String(attentionMessage).toLowerCase().includes("permission");
  const statusTitle = !isBackupActive
    ? "Backup is off"
    : permissionRequired
      ? "Permission required"
      : attentionMessage
      ? "Backup needs attention"
      : autoSyncRunning
        ? `Backup ${String(snapshot.meta?.last_autosync_phase || "running").replace(/_/g, " ")}`
        : "Backup is on";
  const statusDetail = !isBackupActive
    ? "Turn on Photos, Videos, or Files to start backup."
    : attentionMessage
      ? attentionMessage
      : autoSyncRunning && snapshot.meta?.last_autosync_current_file
        ? snapshot.meta.last_autosync_current_file
        : `Last backup: ${formatLastBackup(snapshot.meta?.last_autosync_at)}`;
  const displayedScanCount =
    autoSyncRunning && snapshot.meta?.last_autosync_phase === "scanning"
      ? Math.max(
          Number(snapshot.meta?.last_autosync_scan_count || 0),
          Number(snapshot.meta?.last_autosync_discovered_count || 0)
        )
      : Number(snapshot.meta?.last_autosync_scan_count || 0);

  return (
    <View style={[styles.container, { backgroundColor: "#FFFFFF" }]}>
      {!settings ? (
        <View style={styles.loadingContainer}><ActivityIndicator size="large" color="#5B3FFF" /></View>
      ) : (
      <>
      <AppHeader
        title="Backup & Sync"
        onMenuPress={onOpenMenu ? onOpenMenu : () => navigation.goBack()}
        onProfilePress={() => navigation.navigate("Profile")}
        avatarUri={viewerProfile.image}
        avatarName={viewerProfile.name}
      />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.introCard}>
          <View style={styles.shieldIcon}>
            <Ionicons name={isBackupActive ? "shield" : "pause"} size={18} color="#FFFFFF" />
          </View>
          <View style={styles.flex}>
            <Text style={styles.cardTitle}>{isBackupActive ? "Backup enabled" : "Backup disabled"}</Text>
            <Text style={styles.cardSub}>
              Select Photos, Videos, or Files below to start backup.
            </Text>
          </View>
        </View>

        <View style={styles.heroCard}>
          <View style={styles.phoneMock}>
            <View style={styles.phoneSpeaker} />
            <Ionicons name="image" size={30} color="#5B3FFF" />
          </View>
          <View style={styles.signalWrap}>
            <View style={styles.dottedLine} />
            <Ionicons name={isBackupActive ? "wifi" : "pause-circle"} size={18} color="#5B3FFF" />
            <View style={styles.dottedLine} />
          </View>
          <View style={styles.driveMock}>
            <View style={styles.checkBubble}>
              <Ionicons
                name={autoSyncRunning ? "sync" : isBackupActive ? "checkmark" : "pause"}
                size={16}
                color="#FFFFFF"
              />
            </View>
            <Ionicons name="home-outline" size={16} color="#64748B" />
            <Text style={styles.homeScanText}>{formatCount(displayedScanCount)} scanned</Text>
          </View>
        </View>

        <Text style={styles.sectionTitle}>Backup by File Type</Text>
        <Text style={styles.sectionSub}>Turn on Photos, Videos, or Files to start backup automatically.</Text>

        <MediaToggle
          icon="image"
          title="Photos"
          stats={backupStats.photo}
          value={photos}
          onValueChange={(enabled) => updateMediaType("photo", enabled)}
          disabled={isTogglingSync}
        />
        <MediaToggle
          icon="videocam"
          title="Videos"
          stats={backupStats.video}
          value={videos}
          onValueChange={(enabled) => updateMediaType("video", enabled)}
          disabled={isTogglingSync}
        />
        <MediaToggle
          icon="document-text"
          title="Files"
          stats={backupStats.file}
          value={files}
          onValueChange={(enabled) => updateMediaType("file", enabled)}
          disabled={isTogglingSync}
        />

        <View style={styles.statusCard}>
          <View style={styles.statusLeft}>
            <Ionicons
              name={!isBackupActive ? "pause-circle" : attentionMessage ? "alert-circle" : "checkmark-circle"}
              size={22}
              color={!isBackupActive ? "#6B7280" : attentionMessage ? "#EF4444" : "#22C55E"}
            />
            <View style={styles.flex}>
              <Text style={styles.statusTitle}>{statusTitle}</Text>
              <Text style={styles.statusSub} numberOfLines={1}>
                {statusDetail}
              </Text>
              {isBackupActive && backupStats.totalCount > 0 && (
                <View style={styles.progressSection}>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${backupStats.percent}%` }]} />
                  </View>
                  <Text style={styles.progressPercentText}>{backupStats.percent}%</Text>
                </View>
              )}
            </View>
          </View>

          <View style={styles.autoBadge}>
            <Ionicons name={isBackupActive ? "sync" : "pause"} size={13} color="#5B3FFF" />
            <Text style={styles.autoBadgeText}>{isBackupActive ? "On" : "Off"}</Text>
          </View>
        </View>

        {Number(snapshot.meta?.last_autosync_skipped_count || 0) > 0 && (
          <TouchableOpacity style={styles.skippedRow} onPress={showSkippedList}>
            <Ionicons name="information-circle-outline" size={16} color="#6B7280" />
            <Text style={styles.skippedText}>
              {snapshot.meta.last_autosync_skipped_count} unreadable files skipped. Tap to view.
            </Text>
          </TouchableOpacity>
        )}

        {isBackupActive && !hasSelectedBackupType ? (
          <View style={styles.validationBanner}>
            <Ionicons name="information-circle-outline" size={15} color="#92400E" />
            <Text style={styles.validationBannerText}>Select at least one backup type.</Text>
          </View>
        ) : null}

        {scanMessage ? (
          <View style={styles.scanMessageBox}>
            <Text style={styles.scanMessageText}>{scanMessage}</Text>
          </View>
        ) : null}

        <Text style={styles.sectionTitle}>Destination</Text>

        <TouchableOpacity
          style={styles.destinationCard}
          onPress={() => navigation.navigate("BackupDashboard", { fromBackupSettings: true })}
        >
          <View style={styles.destinationLeft}>
            <View style={styles.mediaIcon}>
              <Ionicons name="folder" size={20} color="#5B3FFF" />
            </View>
            <View>
              <Text style={styles.mediaTitle}>Media</Text>
              <Text style={styles.mediaSub}>
                {deviceId
                  ? `${backupStats.queue.complete} complete, ${backupStats.queue.pending + backupStats.queue.uploading} pending`
                  : "Auto registration pending"}
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#8A8F9E" />
        </TouchableOpacity>

        <View style={styles.footerLine}>
          <Ionicons name="lock-closed-outline" size={13} color="#6B7280" />
          <Text style={styles.footerText}>All selected items are saved in Media on your LAN backup server.</Text>
        </View>
      </ScrollView>

      </>
      )}
    </View>
  );
}

const MediaToggle = ({ icon, title, stats, value, onValueChange, disabled }) => (
  <View style={[styles.mediaCard, disabled && styles.mediaCardDisabled]}>
    <View style={styles.mediaLeft}>
      <View style={styles.mediaIcon}>
        <Ionicons name={icon} size={20} color="#5B3FFF" />
      </View>
      <View>
        <Text style={styles.mediaTitle}>{title}</Text>
        <Text style={styles.mediaSub}>
          {formatCount(stats.uploadedCount)}/{formatCount(stats.totalCount)} backed up - {bytesToGb(stats.bytes)}
        </Text>
      </View>
    </View>
    <Switch
      value={value}
      onValueChange={onValueChange}
      trackColor={{ false: "#E5E7EB", true: "#5B3FFF" }}
      thumbColor="#FFFFFF"
      disabled={disabled}
    />
  </View>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    paddingBottom: Platform.OS === "ios" ? 40 : 90,
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: layout.screenPadding,
    marginBottom: spacing.lg,
  },
  headerButton: {
    width: moderateScale(28),
    height: moderateScale(28),
    alignItems: "center",
    justifyContent: "center",
  },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  logoBox: {
    width: moderateScale(28),
    height: moderateScale(28),
    borderRadius: borderRadius.sm,
    backgroundColor: "#5B3FFF",
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: typography.caption,
    fontWeight: "900",
    color: "#5B3FFF",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  avatar: {
    width: moderateScale(32),
    height: moderateScale(32),
    borderRadius: moderateScale(16),
  },
  pageTitle: {
    paddingHorizontal: layout.screenPadding,
    marginBottom: spacing.lg,
    color: "#111827",
    fontSize: typography.heading,
    fontWeight: "900",
  },
  introCard: {
    marginHorizontal: layout.screenPadding,
    marginBottom: spacing.lg,
    padding: spacing.lg,
    borderRadius: borderRadius.md,
    backgroundColor: "#F7F3FF",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  shieldIcon: {
    width: moderateScale(40),
    height: moderateScale(40),
    borderRadius: borderRadius.md,
    backgroundColor: "#4B22F4",
    alignItems: "center",
    justifyContent: "center",
  },
  flex: {
    flex: 1,
  },
  cardTitle: {
    color: "#101828",
    fontSize: typography.label,
    fontWeight: "900",
  },
  cardSub: {
    marginTop: spacing.xs,
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "600",
  },
  heroCard: {
    marginHorizontal: layout.screenPadding,
    marginBottom: spacing.lg,
    minHeight: moderateScale(136),
    borderRadius: borderRadius.md,
    backgroundColor: "#FBF9FF",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  phoneMock: {
    width: moderateScale(58),
    height: moderateScale(94),
    borderRadius: moderateScale(7),
    borderWidth: moderateScale(2),
    borderColor: "#111827",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  phoneSpeaker: {
    position: "absolute",
    top: moderateScale(6),
    width: moderateScale(18),
    height: moderateScale(2),
    borderRadius: moderateScale(1),
    backgroundColor: "#111827",
  },
  signalWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  dottedLine: {
    width: moderateScale(42),
    borderTopWidth: moderateScale(2),
    borderStyle: "dotted",
    borderColor: "#5B3FFF",
  },
  driveMock: {
    width: moderateScale(78),
    height: moderateScale(58),
    borderRadius: borderRadius.md,
    backgroundColor: "#E8E8E8",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#111827",
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: moderateScale(5) },
    elevation: 3,
  },
  homeScanText: {
    marginTop: spacing.xs,
    color: "#5B3FFF",
    fontSize: typography.caption,
    fontWeight: "900",
  },
  checkBubble: {
    position: "absolute",
    top: -moderateScale(22),
    right: moderateScale(14),
    width: moderateScale(34),
    height: moderateScale(34),
    borderRadius: moderateScale(17),
    backgroundColor: "#4B22F4",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: moderateScale(5),
    borderColor: "#EEE8FF",
  },
  sectionTitle: {
    paddingHorizontal: layout.screenPadding,
    color: "#111827",
    fontSize: typography.label,
    fontWeight: "900",
  },
  sectionSub: {
    paddingHorizontal: layout.screenPadding,
    marginTop: spacing.xs,
    marginBottom: spacing.lg,
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "600",
  },
  mediaCard: {
    marginHorizontal: layout.screenPadding,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#F0EEF8",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  mediaCardDisabled: {
    opacity: 0.52,
  },
  mediaLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  mediaIcon: {
    width: moderateScale(40),
    height: moderateScale(40),
    borderRadius: borderRadius.md,
    backgroundColor: "#F4F0FF",
    alignItems: "center",
    justifyContent: "center",
  },
  mediaTitle: {
    color: "#101828",
    fontSize: typography.label,
    fontWeight: "900",
  },
  mediaSub: {
    marginTop: spacing.xs,
    color: "#5B3FFF",
    fontSize: typography.caption,
    fontWeight: "700",
  },
  statusCard: {
    marginHorizontal: layout.screenPadding,
    marginTop: spacing.md,
    marginBottom: spacing.xl,
    padding: spacing.lg,
    borderRadius: borderRadius.md,
    backgroundColor: "#FBF9FF",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  statusLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  statusTitle: {
    color: "#111827",
    fontSize: typography.caption,
    fontWeight: "900",
  },
  statusSub: {
    marginTop: spacing.xs,
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "600",
  },
  autoBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: 999,
    backgroundColor: "#EFE8FF",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  autoBadgeText: {
    color: "#5B3FFF",
    fontSize: typography.caption,
    fontWeight: "900",
  },
  destinationCard: {
    marginHorizontal: layout.screenPadding,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#F0EEF8",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  destinationLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  footerLine: {
    marginTop: spacing.sm,
    marginHorizontal: layout.screenPadding,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  footerText: {
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "600",
  },
  scanMessageBox: {
    marginHorizontal: layout.screenPadding,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#DCFCE7",
  },
  scanMessageText: {
    color: "#166534",
    fontSize: typography.caption,
    fontWeight: "500",
    lineHeight: typography.caption * 1.4,
  },
  skippedRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.sm,
    gap: spacing.xs,
  },
  skippedText: {
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  progressSection: {
    marginTop: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  progressTrack: {
    flex: 1,
    height: moderateScale(6),
    borderRadius: 999,
    backgroundColor: "#E5E7EB",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: "#5B3FFF",
  },
  progressPercentText: {
    color: "#5B3FFF",
    fontSize: typography.caption,
    fontWeight: "800",
    minWidth: moderateScale(30),
  },
  validationBanner: {
    marginHorizontal: layout.screenPadding,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  validationBannerText: {
    color: "#92400E",
    fontSize: typography.caption,
    fontWeight: "800",
  },
});
