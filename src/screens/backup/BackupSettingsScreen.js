import React, { useCallback, useEffect, useMemo, useReducer } from "react";
import {
  ActivityIndicator,
  InteractionManager,
  Modal,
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
import { backupAutoSyncService } from "../../services/backupAutoSyncService";
import { backupBackgroundTask } from "../../services/backupBackgroundTask";
import { backupService } from "../../services/backupService";
import {
  getLoggedInChildId,
  getRegisteredDeviceId,
} from "../../utils/deviceRegistration";
import { borderRadius, layout, spacing, typography } from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";

const bytesToGb = (bytes = 0) => `${(Number(bytes || 0) / (1024 * 1024 * 1024)).toFixed(2)} GB`;

const formatCount = (value = 0) => Number(value || 0).toLocaleString();
const BACKUP_TYPES = ["photo", "video", "file"];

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
  isScanning: false,
  isTogglingSync: false,
  scanMessage: "",
  enableModalVisible: false,
  draftMediaTypes: BACKUP_TYPES,
  enableValidation: "",
};

function backupSettingsReducer(state, action) {
  switch (action.type) {
    case "SET_DATA":
      return { ...state, settings: action.settings, snapshot: action.snapshot };
    case "UPDATE_SETTINGS":
      return { ...state, settings: action.settings };
    case "SCAN_START":
      return { ...state, isScanning: true, scanMessage: action.message || "Preparing sync..." };
    case "SCAN_PROGRESS":
      return { ...state, scanMessage: action.message };
    case "SCAN_END":
      return { ...state, isScanning: false, scanMessage: action.message };
    case "TOGGLE_SYNC_START":
      return { ...state, isTogglingSync: true, scanMessage: "" };
    case "TOGGLE_SYNC_END":
      return { ...state, isTogglingSync: false };
    case "SHOW_MODAL":
      return { ...state, enableModalVisible: true, draftMediaTypes: action.draftMediaTypes, enableValidation: "" };
    case "HIDE_MODAL":
      return { ...state, enableModalVisible: false, enableValidation: "" };
    case "SET_DRAFT_MEDIA_TYPES":
      return { ...state, draftMediaTypes: action.draftMediaTypes, enableValidation: "" };
    case "SET_MODAL_VALIDATION":
      return { ...state, enableValidation: action.message };
    default:
      return state;
  }
}

export default function BackupSettingsScreen({ navigation, onOpenMenu }) {
  const { authToken, currentUser, parentDevices } = useAuth();
  const { viewerProfile } = useProfile();

  const [state, dispatch] = useReducer(backupSettingsReducer, initialState);
  const { settings, snapshot, isTogglingSync, scanMessage, enableModalVisible, draftMediaTypes, enableValidation } = state;

  const isAutoSyncEnabled = Boolean(settings?.enabled);
  const mediaTypes = settings?.mediaTypes || [];
  const photos = mediaTypes.includes("photo");
  const videos = mediaTypes.includes("video");
  const files = mediaTypes.includes("file");
  const hasSelectedBackupType = mediaTypes.some((type) => BACKUP_TYPES.includes(type));

  const deviceId = getRegisteredDeviceId(currentUser, parentDevices);

  const childId = getLoggedInChildId(currentUser);

  const backupStats = useMemo(() => {
    const items = dedupeBackupItems(snapshot.items || []);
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

    const photoUploadedCount = uploadedStats.photo.count;
    const videoUploadedCount = uploadedStats.video.count;
    const fileUploadedCount = uploadedStats.file.count;
    const photoTotalCount = queuedStats.photo.count || scannedStats.photo.count;
    const videoTotalCount = queuedStats.video.count || scannedStats.video.count;
    const fileTotalCount = queuedStats.file.count || scannedStats.file.count;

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
        dispatch({ type: "SET_DATA", settings: nextSettings, snapshot: nextSnapshot });
      }
    };

    const task = InteractionManager.runAfterInteractions(() => {
      if (isCancelled) return;

      loadState().catch(console.error);
      intervalId = setInterval(() => {
        loadState().catch(console.error);
      }, 5000);
    });

    return () => {
      isCancelled = true;
      task.cancel();
      if (intervalId) {
        clearInterval(intervalId);
      }
    };
  }, []);

  const updateMediaType = async (type, enabled) => {
    if (!isAutoSyncEnabled) {
      return;
    }

    const nextMediaTypes = new Set(settings?.mediaTypes || []);

    if (enabled) {
      nextMediaTypes.add(type);
    } else {
      nextMediaTypes.delete(type);
    }

    const nextSettings = await backupAutoSyncService.updateSettings({
      mediaTypes: Array.from(nextMediaTypes),
    });
    dispatch({ type: "UPDATE_SETTINGS", settings: nextSettings });
  };

  const toggleDraftMediaType = (type) => {
    const nextTypes = new Set(draftMediaTypes);
    if (nextTypes.has(type)) {
      nextTypes.delete(type);
    } else {
      nextTypes.add(type);
    }
    dispatch({ type: "SET_DRAFT_MEDIA_TYPES", draftMediaTypes: Array.from(nextTypes) });
  };

  const cancelEnableBackup = () => {
    dispatch({ type: "HIDE_MODAL" });
    dispatch({ type: "UPDATE_SETTINGS", settings: { ...(settings || {}), enabled: false } });
  };

  const enableBackup = async () => {
    if (!draftMediaTypes.length) {
      dispatch({ type: "SET_MODAL_VALIDATION", message: "Please select at least one backup type." });
      dispatch({ type: "UPDATE_SETTINGS", settings: { ...(settings || {}), enabled: false } });
      return;
    }

    dispatch({ type: "TOGGLE_SYNC_START" });

    try {
      const nextSettings = await backupAutoSyncService.updateSettings({
        enabled: true,
        mediaTypes: draftMediaTypes,
      });

      dispatch({ type: "UPDATE_SETTINGS", settings: nextSettings });
      dispatch({ type: "HIDE_MODAL" });
      dispatch({ type: "SCAN_PROGRESS", message: "Auto sync enabled." });

      if (authToken && deviceId) {
        await backupBackgroundTask.saveContext({
          token: authToken,
          deviceId,
          childId,
          settings: nextSettings,
        }).catch(() => {});
        await backupBackgroundTask.register({
          intervalMinutes: nextSettings.intervalMinutes,
        }).catch(() => {});
      }

      // Polling will update state
    } catch (error) {
      dispatch({ type: "SCAN_PROGRESS", message: `Error: ${error?.message || "Unable to enable backup."}` });
      // Polling will update state
    } finally {
      dispatch({ type: "TOGGLE_SYNC_END" });
      setTimeout(() => dispatch({ type: "SCAN_PROGRESS", message: "" }), 5000);
    }
  };

  const toggleAutoSync = useCallback(async (enabled) => {
    if (isTogglingSync) {
      return;
    }
    dispatch({ type: "TOGGLE_SYNC_START" });

    try {
      if (!enabled) {
        dispatch({ type: "UPDATE_SETTINGS", settings: { ...(settings || {}), enabled: false } });
        await backupAutoSyncService.stopNow();
        await backupBackgroundTask.saveContext(null).catch(() => {});
        await backupBackgroundTask.unregister?.().catch(() => {});
        dispatch({ type: "SCAN_PROGRESS", message: "Auto sync stopped." });
        // Polling will update state
        return;
      }
      const draftTypes = settings?.mediaTypes?.length ? settings.mediaTypes : BACKUP_TYPES;
      dispatch({ type: "SHOW_MODAL", draftMediaTypes: draftTypes });
    } catch (error) {
      dispatch({ type: "SCAN_PROGRESS", message: `Error: ${error?.message || "Unable to update auto sync."}` });
      // Polling will update state
    } finally {
      dispatch({ type: "TOGGLE_SYNC_END" });
      setTimeout(() => dispatch({ type: "SCAN_PROGRESS", message: "" }), 5000);
    }
  }, [isTogglingSync, settings]);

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

  const autoSyncRunning = isAutoSyncEnabled && Boolean(snapshot.meta?.last_autosync_running);
  const statusTitle = !isAutoSyncEnabled
    ? "Auto sync is off"
    : snapshot.meta?.last_autosync_error
      ? "Backup needs attention"
      : autoSyncRunning
        ? `Auto sync ${String(snapshot.meta?.last_autosync_phase || "running").replace(/_/g, " ")}`
        : "Auto sync is on";
  const statusDetail = !isAutoSyncEnabled
    ? "Sync is stopped. Turn on Auto sync to resume."
    : snapshot.meta?.last_autosync_error
      ? snapshot.meta.last_autosync_error
      : autoSyncRunning && snapshot.meta?.last_autosync_current_file
        ? snapshot.meta.last_autosync_current_file
        : `Last backup: ${formatLastBackup(snapshot.meta?.last_autosync_at)}`;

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
            <Ionicons name={isAutoSyncEnabled ? "shield" : "pause"} size={18} color="#FFFFFF" />
          </View>
          <View style={styles.flex}>
            <Text style={styles.cardTitle}>{isAutoSyncEnabled ? "Auto sync enabled" : "Auto sync disabled"}</Text>
            <Text style={styles.cardSub}>
              Storage: {snapshot.storageType} - {snapshot.meta?.last_autosync_scan_count || 0} scanned
            </Text>
          </View>
          <Switch
            value={isAutoSyncEnabled}
            onValueChange={toggleAutoSync}
            disabled={isTogglingSync}
            trackColor={{ false: "#E5E7EB", true: "#5B3FFF" }}
            thumbColor="#FFFFFF"
          />
        </View>

        <View style={styles.heroCard}>
          <View style={styles.phoneMock}>
            <View style={styles.phoneSpeaker} />
            <Ionicons name="image" size={30} color="#5B3FFF" />
          </View>
          <View style={styles.signalWrap}>
            <View style={styles.dottedLine} />
            <Ionicons name={isAutoSyncEnabled ? "wifi" : "pause-circle"} size={18} color="#5B3FFF" />
            <View style={styles.dottedLine} />
          </View>
          <View style={styles.driveMock}>
            <View style={styles.checkBubble}>
              <Ionicons
                name={autoSyncRunning ? "sync" : isAutoSyncEnabled ? "checkmark" : "pause"}
                size={16}
                color="#FFFFFF"
              />
            </View>
            <Ionicons name="home-outline" size={16} color="#64748B" />
          </View>
        </View>

        <Text style={styles.sectionTitle}>Backup by File Type</Text>
        <Text style={styles.sectionSub}>Toggle on or off to choose what gets backed up automatically.</Text>

        <MediaToggle
          icon="image"
          title="Photos"
          stats={backupStats.photo}
          value={photos}
          onValueChange={(enabled) => updateMediaType("photo", enabled)}
          disabled={!isAutoSyncEnabled || isTogglingSync}
        />
        <MediaToggle
          icon="videocam"
          title="Videos"
          stats={backupStats.video}
          value={videos}
          onValueChange={(enabled) => updateMediaType("video", enabled)}
          disabled={!isAutoSyncEnabled || isTogglingSync}
        />
        <MediaToggle
          icon="document-text"
          title="Files"
          stats={backupStats.file}
          value={files}
          onValueChange={(enabled) => updateMediaType("file", enabled)}
          disabled={!isAutoSyncEnabled || isTogglingSync}
        />

        <View style={styles.statusCard}>
          <View style={styles.statusLeft}>
            <Ionicons
              name={!isAutoSyncEnabled ? "pause-circle" : snapshot.meta?.last_autosync_error ? "alert-circle" : "checkmark-circle"}
              size={22}
              color={!isAutoSyncEnabled ? "#6B7280" : snapshot.meta?.last_autosync_error ? "#EF4444" : "#22C55E"}
            />
            <View style={styles.flex}>
              <Text style={styles.statusTitle}>{statusTitle}</Text>
              <Text style={styles.statusSub} numberOfLines={1}>
                {statusDetail}
              </Text>
              {isAutoSyncEnabled && backupStats.totalCount > 0 && (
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
            <Ionicons name={isAutoSyncEnabled ? "sync" : "pause"} size={13} color="#5B3FFF" />
            <Text style={styles.autoBadgeText}>{isAutoSyncEnabled ? "Auto" : "Off"}</Text>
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

        {isAutoSyncEnabled && !hasSelectedBackupType ? (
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

      <Modal
        visible={enableModalVisible}
        transparent
        animationType="slide"
        onRequestClose={cancelEnableBackup}
      >
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalDismissArea} activeOpacity={1} onPress={cancelEnableBackup} />
          <View style={styles.bottomSheet}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>Enable Backup</Text>
            <Text style={styles.sheetMessage}>Choose what you want to back up.</Text>

            <BackupTypeOption
              icon="image-outline"
              title="Photos"
              selected={draftMediaTypes.includes("photo")}
              onPress={() => toggleDraftMediaType("photo")}
            />
            <BackupTypeOption
              icon="videocam-outline"
              title="Videos"
              selected={draftMediaTypes.includes("video")}
              onPress={() => toggleDraftMediaType("video")}
            />
            <BackupTypeOption
              icon="document-text-outline"
              title="Files"
              selected={draftMediaTypes.includes("file")}
              onPress={() => toggleDraftMediaType("file")}
            />

            {enableValidation ? (
              <Text style={styles.validationText}>{enableValidation}</Text>
            ) : null}

            <View style={styles.sheetActions}>
              <TouchableOpacity style={styles.cancelButton} onPress={cancelEnableBackup} disabled={isTogglingSync}>
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.enableButton, isTogglingSync && styles.enableButtonDisabled]}
                onPress={enableBackup}
                disabled={isTogglingSync}
              >
                <Text style={styles.enableButtonText}>
                  {isTogglingSync ? "Enabling..." : "Enable Backup"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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

const BackupTypeOption = ({ icon, title, selected, onPress }) => (
  <TouchableOpacity style={styles.optionRow} onPress={onPress} activeOpacity={0.82}>
    <View style={[styles.optionCheckbox, selected && styles.optionCheckboxSelected]}>
      {selected ? <Ionicons name="checkmark" size={14} color="#FFFFFF" /> : null}
    </View>
    <View style={styles.optionIcon}>
      <Ionicons name={icon} size={19} color="#5B3FFF" />
    </View>
    <Text style={styles.optionTitle}>{title}</Text>
  </TouchableOpacity>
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
    height: moderateScale(48),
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
  modalOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(17, 24, 39, 0.42)",
  },
  modalDismissArea: {
    flex: 1,
  },
  bottomSheet: {
    paddingHorizontal: layout.screenPadding,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
    borderTopLeftRadius: borderRadius.lg,
    borderTopRightRadius: borderRadius.lg,
    backgroundColor: "#FFFFFF",
  },
  sheetHandle: {
    alignSelf: "center",
    width: moderateScale(42),
    height: moderateScale(4),
    borderRadius: 999,
    backgroundColor: "#D1D5DB",
    marginBottom: spacing.lg,
  },
  sheetTitle: {
    color: "#111827",
    fontSize: typography.heading,
    fontWeight: "900",
  },
  sheetMessage: {
    marginTop: spacing.xs,
    marginBottom: spacing.md,
    color: "#6B7280",
    fontSize: typography.body,
    fontWeight: "600",
  },
  optionRow: {
    minHeight: moderateScale(54),
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: "#F0EEF8",
    paddingHorizontal: spacing.md,
    marginTop: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: "#FFFFFF",
  },
  optionCheckbox: {
    width: moderateScale(22),
    height: moderateScale(22),
    borderRadius: moderateScale(6),
    borderWidth: 1,
    borderColor: "#C7C4D8",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
  },
  optionCheckboxSelected: {
    borderColor: "#5B3FFF",
    backgroundColor: "#5B3FFF",
  },
  optionIcon: {
    width: moderateScale(34),
    height: moderateScale(34),
    borderRadius: borderRadius.sm,
    backgroundColor: "#F4F0FF",
    alignItems: "center",
    justifyContent: "center",
  },
  optionTitle: {
    color: "#111827",
    fontSize: typography.body,
    fontWeight: "800",
  },
  validationText: {
    marginTop: spacing.sm,
    color: "#DC2626",
    fontSize: typography.caption,
    fontWeight: "700",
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
  sheetActions: {
    marginTop: spacing.lg,
    flexDirection: "row",
    gap: spacing.sm,
  },
  cancelButton: {
    flex: 1,
    minHeight: moderateScale(46),
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
  },
  cancelButtonText: {
    color: "#374151",
    fontSize: typography.body,
    fontWeight: "800",
  },
  enableButton: {
    flex: 1.35,
    minHeight: moderateScale(46),
    borderRadius: borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#5B3FFF",
  },
  enableButtonDisabled: {
    opacity: 0.65,
  },
  enableButtonText: {
    color: "#FFFFFF",
    fontSize: typography.body,
    fontWeight: "900",
  },
});
