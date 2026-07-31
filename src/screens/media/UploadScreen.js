import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Animated, // Import Animated
} from "react-native";
import NetInfo from "@react-native-community/netinfo";
// TODO:
// Migrate this upload path to the Expo SDK 54 File/Directory API.
// Legacy API is temporarily retained to preserve production stability.
import * as FileSystem from "expo-file-system/legacy";





import { Ionicons } from "@expo/vector-icons"; // (existing import)

import MediaViewer from "../../components/media/MediaViewer"; // Import MediaViewer
import VideoThumbnail from "../../components/media/VideoThumbnail";
import { ErrorModal, SuccessModal, UploadProgressModal } from "../../components/modals";
import { UploadSuccessModal } from "../../components/upload";
import { softShadow, ui } from "../../components/media/MediaDesign";
import { mediaService } from "../../services/mediaService";
import { PermissionManager } from "../../services/PermissionManager";
import { UploadStates } from "../../services/upload/UploadStateMachine";
import { useAuth } from "../../hooks/useAuth";
import useUploadPicker from "../../hooks/useUploadPicker";
import { mapUploadError } from "../../services/upload/UploadErrorMapper";
import { prepareMediaForUpload } from "../../utils/mediaPreparation";




import { SCREEN_HORIZONTAL_PADDING } from "../../theme/spacing";

import { isParentAdminReady } from "../../utils/auth";
import {
  getUploadFileExtension,
  normalizeUploadCategory,
} from "../../utils/pickerUtils";

const uploadTypes = [
  { id: "images", label: "Image", icon: "image-outline" },
  { id: "videos", label: "Video", icon: "videocam-outline" },
  { id: "files", label: "File", icon: "document-outline" },
];

const getDetectedUploadCategory = (file, fallbackCategory = "files") => {
  const mimeType = String(file?.type || file?.mimeType || "").toLowerCase();
  const extension = getUploadFileExtension(file?.name || file?.fileName || file?.uri);

  if (mimeType.startsWith("video/") || ["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp"].includes(extension)) {
    return "videos";
  }

  if (mimeType.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp"].includes(extension)) {
    return "images";
  }

  return fallbackCategory || "files";
};
const uploadDestinationByCategory = {
  images: "Images",
  videos: "Videos",
  files: "Files",
};

const uploadActionTextByCategory = {
  images: "Upload Image",
  videos: "Upload Video",
  files: "Upload File",
};

const formatBytes = (bytes = 0) => {
  const value = Number(bytes || 0);

  if (!value) {
    return "";
  }

  if (value < 1024 * 1024) {
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }

  return `${(value / (1024 * 1024)).toFixed(value > 10 * 1024 * 1024 ? 0 : 1)} MB`;
};

const mergeSelectedFiles = (currentFiles, newFiles) => {
  const existingUris = new Set(currentFiles.map((file) => String(file?.uri || "").trim()));
  return [
    ...currentFiles,
    ...newFiles.filter((file) => {
      const uri = String(file?.uri || "").trim();
      return uri && !existingUris.has(uri);
    }),
  ];
};

// Reusable premium UI components (UI-only, no logic changes)
const UploadHeader = ({ stats = {}, onBack }) => {
  const { totalUploaded = 0, pendingCount = 0, failedCount = 0 } = stats;
  return (
    <View style={styles.headerWrap} accessibilityRole="header">
      {onBack && (
        <TouchableOpacity onPress={onBack} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color={ui.ink} />
        </TouchableOpacity>
      )}
      <View style={styles.headerTitleRow}>
        <Text style={styles.headerTitle}>Upload Center</Text>
        <Text style={styles.headerSubtitle}>Manage uploads, backups and media transfers</Text>
      </View>

      <View style={styles.headerStatsRow}>
        <View style={[styles.statCard, styles.statCardPrimary]}>
          <Text style={styles.statLabel}>Uploaded</Text>
          <Text style={styles.statValue}>{totalUploaded}</Text>
        </View>
        <View style={[styles.statCard, styles.statCardMuted]}>
          <Text style={styles.statLabel}>Pending</Text>
          <Text style={styles.statValue}>{pendingCount}</Text>
        </View>
        <View style={[styles.statCard, styles.statCardError]}>
          <Text style={styles.statLabel}>Failed</Text>
          <Text style={styles.statValue}>{failedCount}</Text>
        </View>
      </View>
    </View>
  );
};

const UploadStatsCard = ({ type = "images", total = 0, uploaded = 0, pending = 0, failed = 0 }) => {
  const icons = { images: "image-outline", videos: "videocam-outline", files: "document-text" };
  const uploadedPercent = total > 0 ? Math.round((uploaded / total) * 100) : 0;
  return (
    <View style={styles.smallCard} accessible accessibilityRole="summary">
      <View style={styles.smallCardHeader}>
        <Ionicons name={icons[type]} size={20} color={ui.purple} />
        <Text style={styles.smallCardTitle}>{type.charAt(0).toUpperCase() + type.slice(1)}</Text>
      </View>
      <View style={styles.smallCardBody}>
        <View style={styles.smallProgressTrack}>
          <View style={[styles.smallProgressFill, { width: `${uploadedPercent}%` }]} />
        </View>
        <View style={styles.smallCardStats}>
          <Text style={styles.smallStatText}>{total} total</Text>
          <Text style={styles.smallStatText}>{uploaded} uploaded</Text>
        </View>
      </View>
    </View>
  );
};

// New AnimatedPreviewCard component
const AnimatedPreviewCard = React.memo(function AnimatedPreviewCard({
  file,
  index,
  category,
  isRemoving,
  onRemove, // This is the original remove handler for the button
  onAnimationEnd, // This is called when exit animation finishes
  onPress, // For opening full-screen viewer
}) {
  const animValue = useRef(new Animated.Value(0)).current;
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    let anim;
    if (isRemoving) {
      anim = Animated.timing(animValue, {
        toValue: 0,
        duration: 250, // Exit animation duration
        useNativeDriver: true,
      });
      anim.start(() => {
        if (isMounted.current) {
          onAnimationEnd(file.uri); // Notify parent to actually remove
        }
      });
    } else {
      // Entry animation
      anim = Animated.spring(animValue, {
        toValue: 1,
        damping: 15,
        stiffness: 100,
        useNativeDriver: true,
      });
      anim.start();
    }

    return () => {
      isMounted.current = false;
      anim?.stop();
    };
  }, [isRemoving, animValue, onAnimationEnd, file.uri]);

  const animatedStyle = {
    opacity: animValue,
    transform: [
      {
        scale: animValue.interpolate({
          inputRange: [0, 1],
          outputRange: [0.8, 1],
        }),
      },
      {
        translateY: animValue.interpolate({
          inputRange: [0, 1],
          outputRange: [20, 0],
        }),
      },
    ],
  };

  const isChunked = mediaService.shouldUseChunkedUpload({ category, file });

  return (
    <Animated.View key={file.uri} style={[styles.previewCard, softShadow, animatedStyle]}>
      <TouchableOpacity
        style={styles.previewMediaWrap}
        onPress={() => onPress(index)} // Open viewer on tap
      >
        {category === "images" ? (
          <Image source={{ uri: file.uri }} style={styles.previewMedia} />
        ) : category === "videos" ? (
          <VideoThumbnail item={file} style={styles.previewMedia} />
        ) : (
          <View style={[styles.previewMedia, styles.fileIconPlaceholder]}>
            <Ionicons name="document-text" size={48} color={ui.purple} />
          </View>
        )}

        <TouchableOpacity // Remove button is still separate
          style={styles.removeBadge}
          onPress={(event) => {
            event.stopPropagation?.();
            onRemove(index);
          }}
          activeOpacity={0.7}
        >
          <Ionicons name="close" size={16} color="#fff" />
        </TouchableOpacity>

        {isChunked && (
          <View style={styles.chunkedBadge}>
            <Ionicons name="flash" size={12} color="#fff" />
            <Text style={styles.chunkedBadgeText}>Large</Text>
          </View>
        )}
      </TouchableOpacity>

      <View style={styles.previewInfo}>
        <Text style={styles.previewName} numberOfLines={1}>
          {file.name}
        </Text>
        <View style={styles.previewMetaRow}>
          <Text style={styles.previewSize}>{formatBytes(file.size)}</Text>
          {file.duration ? (
            <Text style={styles.previewDuration}>
              {" â€¢ "}
              {Math.round(file.duration)}s
            </Text>
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
});

const createUploadId = () =>
  `upload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const getUploadReadinessKey = (file = {}) =>
  [
    String(file.uri || file.localUri || ""),
    String(file.name || file.fileName || ""),
    String(file.size || file.fileSize || 0),
  ].join("|");

const getStageProgress = (phase, rawProgress = 0) => {
  const normalized = String(phase || "").toLowerCase();
  const progress = Math.max(0, Math.min(1, Number(rawProgress) || 0));

  if (normalized === "checking_file") return 0.05;
  if (normalized === "metadata_ready") return 0.1;
  if (normalized === "creating_session") return 0.2;
  if (normalized === "preparing_video" || normalized === "starting") return 0.25;
  if (normalized === "retrying" || normalized === "resuming" || normalized === "uploading") {
    return 0.25 + progress * 0.7;
  }
  if (normalized === "verifying") return 0.98;
  if (normalized === "finalizing") return 0.99;
  if (normalized === "complete") return 1;

  return Math.min(0.95, Math.max(0.25, progress));
};

const getUploadPhaseTitle = (phase) => {
  switch (String(phase || "").toLowerCase()) {
    case "checking_file":
      return "Checking file";
    case "metadata_ready":
      return "Metadata ready";
    case "creating_session":
      return "Creating upload session";
    case "preparing_video":
    case "starting":
      return "Preparing video";
    case "uploading":
      return "Uploading chunks";
    case "retrying":
      return "Retrying...";
    case "resuming":
      return "Resuming upload";
    case "verifying":
      return "Verifying upload";
    case "finalizing":
      return "Finalizing upload";
    case "complete":
      return "Completed";
    default:
      return "";
  }
};

const assertPreparedFileReady = async (file, index) => {
  if (!file?.uri) {
    throw new Error(`Item ${index + 1} is missing a file URI.`);
  }

  if (!file?.type && !file?.mimeType) {
    throw new Error(`Item ${index + 1} is missing a MIME type.`);
  }

  const fileSize = Number(file.size || file.fileSize || 0);
  if (!fileSize) {
    throw new Error(`Item ${index + 1} is missing a file size.`);
  }

  if (String(file.uri).startsWith("file://")) {
    const info = await FileSystem.getInfoAsync(file.uri, { size: true });
    if (!info?.exists) {
      throw new Error(`Item ${index + 1} is no longer available on this device.`);
    }
    if (Number(info.size || 0) <= 0) {
      throw new Error(`Item ${index + 1} has an invalid file size.`);
    }
  }

  return true;
};

export default function UploadScreen({ navigation, route }) {
  const { category: initialCategory, openPicker } = route?.params || {};
  const {
    currentUser,
    parentDevices,
    authToken,
    profile,
    canManageMedia,
    refreshDevices,
    uploadMedia,
    cancelMediaUpload,
  } = useAuth();
  const { pickUploadFiles } = useUploadPicker();
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [pendingRemovalFiles, setPendingRemovalFiles] = useState(new Set()); // New state for removal animation
  const [category, setCategory] = useState("images");
  const [selectedDeviceId, setSelectedDeviceId] = useState(null);
  const [selectedUploadChildId, setSelectedUploadChildId] = useState(null);
  const [isUploadStarting, setIsUploadStarting] = useState(false);
  const [isPickingFile, setIsPickingFile] = useState(false);
  const [isPermissionRequesting, setIsPermissionRequesting] = useState(false);
  const [activeUploadId, setActiveUploadId] = useState(null);
  const [activeUploadMode, setActiveUploadMode] = useState("standard");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadSpeedBps, setUploadSpeedBps] = useState(0);
  const [uploadRemainingSeconds, setUploadRemainingSeconds] = useState(null);
  const [uploadTransferredBytes, setUploadTransferredBytes] = useState(0);
  const [uploadTotalBytes, setUploadTotalBytes] = useState(0);
  const [uploadPhase, setUploadPhase] = useState("preparing");
  const [activeUploadChunk, setActiveUploadChunk] = useState(0);
  const [activeUploadChunksTotal, setActiveUploadChunksTotal] = useState(0);
  const [isCancellingUpload, setIsCancellingUpload] = useState(false);
  const [uploadStateMachineState, setUploadStateMachineState] = useState(UploadStates.INITIALIZING);

  // Coordinator-driven (no UploadScreen-managed NetInfo/AppState resume)
  const permissionRequestRef = useRef(false);
  const pickerOpenRef = useRef(false);
  const uploadInFlightRef = useRef(false);
  const activeUploadKeysRef = useRef(new Set());
  const uploadAbortControllerRef = useRef(null);
  const uploadCancelRequestedRef = useRef(false);
  const lastProgressRef = useRef(0);
  const lastProgressAtRef = useRef(0);
  const lastProgressBytesRef = useRef(0);
  const activeUploadIdRef = useRef(null);
  const activeUploadModeRef = useRef("standard");
  const activeUploadFileNameClearTimeoutRef = useRef(null);
  const [activeUploadFileName, setActiveUploadFileName] = useState("");
  const autoPickerTriggeredRef = useRef(false);
  const [activeUploadIndex, setActiveUploadIndex] = useState(0);
  const [activeUploadTotal, setActiveUploadTotal] = useState(0);
  const [previewViewerVisible, setPreviewViewerVisible] = useState(false); // State for preview viewer visibility
  const [previewViewerIndex, setPreviewViewerIndex] = useState(0); // State for preview viewer initial index
  const isMountedRef = useRef(true);
  const [uploadFeedback, setUploadFeedback] = useState(null);

  const isParentAccount = isParentAdminReady(currentUser);
  const loggedInChildId =
    currentUser?.child_id ??
    currentUser?.childId ??
    currentUser?.child_profile_id ??
    currentUser?.childProfileId ??
    currentUser?.child?.id ??
    currentUser?.child_profile?.id ??
    currentUser?.childProfile?.id ??
    currentUser?.profile?.id ??
    currentUser?.id ??
    null;
  const isViewOnly = !canManageMedia;
  const selectedFileCount = selectedFiles.length;

  useEffect(() => {
    if (isParentAccount) {
      refreshDevices().catch(() => {});
    }
  }, [isParentAccount, refreshDevices]);

  useEffect(() => {
    isMountedRef.current = true;
    const normalizedInitialCategory = initialCategory ? normalizeUploadCategory(initialCategory) : null;
    if (normalizedInitialCategory && normalizedInitialCategory !== category) {
      setCategory(normalizedInitialCategory);
      setSelectedFiles([]);
    }
  }, [category, initialCategory]);




  const childOptions = useMemo(() => {
    if (!isParentAccount) {
      return [{ id: loggedInChildId, label: `${profile.name} (current child account)` }];
    }

    return [];
  }, [isParentAccount, loggedInChildId, profile.name]);

  const uploadInProgress = isUploadStarting;
  const canShowCancelUpload = isUploadStarting && !isViewOnly;


  const machineStateToTitle = useCallback(
    (state) => {
      switch (state) {
        case UploadStates.INITIALIZING:
          return "Preparing upload";
        case UploadStates.UPLOADING:
          return activeUploadMode === "chunked"
            ? "Uploading large video"
            : "Uploading";
        case UploadStates.RETRYING:
          return "Retrying upload";
        case UploadStates.RESUMING:
          return "Resuming upload";
        case UploadStates.VERIFYING:
          return "Verifying";
        case UploadStates.COMPLETING:
          return "Completing";
        case UploadStates.COMPLETE:
          return "Upload complete";
        case UploadStates.FAILED:
          return "Upload failed";
        case UploadStates.CANCELLED:
          return "Upload cancelled";
        default:
          return "Uploading";
      }
    },
    [activeUploadMode]
  );

  const machineStateToTitleWithNetwork = useCallback(
    (state) => {
      if (state === UploadStates.WAITING_FOR_NETWORK) {
        return "Waiting for Network";
      }
      return machineStateToTitle(state);
    },
    [machineStateToTitle]
  );

  const syncMachineState = useCallback((nextState) => {
    setUploadStateMachineState(nextState || UploadStates.UPLOADING);
  }, []);


  // machineStateToTitle now derived from coordinator-backed state








  useEffect(() => {
    if (!isParentAccount) {
      setSelectedUploadChildId(loggedInChildId);
      return;
    }

    setSelectedUploadChildId(null);
  }, [
    childOptions,
    isParentAccount,
    loggedInChildId,
  ]);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      if (activeUploadFileNameClearTimeoutRef.current) {
        clearTimeout(activeUploadFileNameClearTimeoutRef.current);
        activeUploadFileNameClearTimeoutRef.current = null;
      }
      // Ensure AbortController is cleaned up on unmount if an upload is in flight
      uploadAbortControllerRef.current?.abort();
    };
  }, []);

  const showPermissionDeniedAlert = useCallback((permission, fallbackMessage) => {
    Alert.alert(
      permission?.permanent ? "Permission blocked" : "Permission needed",
      permission?.permanent
        ? "Open Settings and allow permissions for Family Media Hub to continue."
        : fallbackMessage,
      permission?.permanent
        ? [
            { text: "Not Now", style: "cancel" },
            {
              text: "Open Settings",
              onPress: () => {
                PermissionManager.openSettings?.();
                Linking.openSettings?.().catch(() => {});
              },
            },
          ]
        : [{ text: "OK" }]
    );
  }, []);

  const ensureUploadPermissions = useCallback(
    async (activeCategory) => {
      if (permissionRequestRef.current) {
        return false;
      }

      permissionRequestRef.current = true;
      setIsPermissionRequesting(true);

      try {
        const normalized = normalizeUploadCategory(activeCategory);
        const media =
          normalized === "files"
            ? await PermissionManager.checkFilePermissions()
            : await PermissionManager.checkMediaPermissions();

        if (media.granted) {
          return true;
        }

        const requestedMedia =
          normalized === "files"
            ? await PermissionManager.requestFilePermissions()
            : await PermissionManager.requestMediaPermissions();

        if (!requestedMedia.granted) {
          showPermissionDeniedAlert(
            requestedMedia,
            normalized === "files"
              ? "File access is required to select documents for upload."
              : "Media library access is required to select photos and videos for upload."
          );
          return false;
        }

        return true;
      } finally {
        permissionRequestRef.current = false;
        setIsPermissionRequesting(false);
      }
    },
    [showPermissionDeniedAlert]
  );

  const handlePickFile = useCallback(async (overrideCategory) => {
    if (isPickingFile || pickerOpenRef.current || isPermissionRequesting || uploadInProgress) {
      return;
    }

    const activeCategory = normalizeUploadCategory(overrideCategory || category);

    if (isViewOnly) {
      Alert.alert("View only", "Switch back to your own account to upload media.");
      return;
    }

    try {
      const permissionsGranted = await ensureUploadPermissions(activeCategory);
      if (!permissionsGranted) {
        return;
      }

      pickerOpenRef.current = true;
      setIsPickingFile(true);

      const files = await pickUploadFiles(activeCategory, { skipPermission: true });
      if (files.length) {
        setCategory(activeCategory);
        setSelectedFiles((previousFiles) =>
          previousFiles.length > 0 && activeCategory === category
            ? mergeSelectedFiles(previousFiles, files)
            : files
        );
      }
    } finally {
      pickerOpenRef.current = false;
      setIsPickingFile(false);
    }
  }, [
    isPickingFile,
    isPermissionRequesting,
    uploadInProgress,
    category,
    isViewOnly,
    ensureUploadPermissions,
    pickUploadFiles,
  ]);

  useEffect(() => {
    if (openPicker && initialCategory && !autoPickerTriggeredRef.current) {
      handlePickFile(normalizeUploadCategory(initialCategory));
      autoPickerTriggeredRef.current = true;
    }
  }, [openPicker, initialCategory, handlePickFile]);

  const handleRemoveFile = useCallback(
    (indexToRemove) => {
    const fileToRemove = selectedFiles[indexToRemove];
    if (fileToRemove) {
      setPendingRemovalFiles((prev) => new Set(prev).add(fileToRemove.uri));
    }
    },
    [selectedFiles]
  );

  const handleAnimationEnd = useCallback((fileUri) => {
    setSelectedFiles((prev) => prev.filter((file) => file.uri !== fileUri));
    setPendingRemovalFiles((prev) => {
      const next = new Set(prev);
      next.delete(fileUri);
      return next;
    });
  }, []);

  const handleOpenPreviewViewer = useCallback(
    (index) => {
      setPreviewViewerIndex(index);
      setPreviewViewerVisible(true);
    },
    [] // No dependencies, this function is stable
  );

  const handleClosePreviewViewer = useCallback(() => setPreviewViewerVisible(false), []);

  const closeUploadFeedback = useCallback(() => {
    setUploadFeedback(null);
  }, []);

  const handleSuccessPrimary = useCallback(() => {
    const destinationTab = uploadFeedback?.destinationTab;
    setUploadFeedback(null);

    if (destinationTab) {
      const parentNavigation = navigation.getParent?.() || navigation;
      parentNavigation.navigate("MainTabs", {
        screen: "Gallery",
        params: { mediaTab: destinationTab },
      });
    }
  }, [navigation, uploadFeedback]);

  const handleUpload = useCallback(async () => {
    if (uploadInProgress || uploadInFlightRef.current) {
      return;
    }

    if (isViewOnly) {
      Alert.alert("View only", "Switch back to your own account to upload media.");
      return;
    }

    if (!isParentAccount && !loggedInChildId) {
      Alert.alert("Child required", "This child account could not be identified for upload.");
      return;
    }

    if (!selectedFiles.length) {
      Alert.alert("File required", "Choose a file to upload first.");
      return;
    }

    if (!authToken) {
      setUploadFeedback({
        type: "error",
        title: "Session expired",
        message: "Please sign in again to continue the upload.",
      });
      return;
    }

    const permissionsGranted = await ensureUploadPermissions(category);
    if (!permissionsGranted) {
      return;
    }

    const abortController =
      typeof AbortController !== "undefined" ? new AbortController() : null;

    if (!abortController) {
      setUploadFeedback({
        type: "error",
        title: "Upload Failed",
        message: "We couldn't prepare upload cancellation controls. Please restart the app and try again.",
      });
      return;
    }

    uploadInFlightRef.current = true;
    uploadAbortControllerRef.current = abortController;
    uploadCancelRequestedRef.current = false;
    setUploadFeedback(null);
    activeUploadIdRef.current = null;
    activeUploadModeRef.current = "standard";
    setActiveUploadId(null);
    setActiveUploadMode("standard");
    setUploadProgress(0);
    setUploadSpeedBps(0);
    setUploadRemainingSeconds(null);
    setUploadTransferredBytes(0);
    setUploadTotalBytes(0);
    setUploadPhase("preparing");
    setActiveUploadChunk(0);
    setActiveUploadChunksTotal(0);
    lastProgressRef.current = 0;
    lastProgressAtRef.current = Date.now();
    lastProgressBytesRef.current = 0;
    setIsCancellingUpload(false);
    setIsUploadStarting(true);
    setActiveUploadTotal(selectedFiles.length);
    let preparedUploadFiles = selectedFiles;
    let totalUploadBytes = selectedFiles.reduce(
      (sum, file) => sum + Math.max(0, Number(file.size || file.fileSize || 0)),
      0
    );
    setUploadTotalBytes(totalUploadBytes);

    // Requirement 6: Initial trace for the upload batch
    if (__DEV__) {
      console.log("[UploadScreen] Starting batch upload for", selectedFiles.length, "items.");
    }

    try {
      if (uploadCancelRequestedRef.current || abortController?.signal?.aborted) {
        const abortError = new Error("Upload cancelled");
        abortError.name = "AbortError";
        throw abortError;
      }

      syncMachineState(UploadStates.INITIALIZING);
      setUploadPhase("checking_file");
      setUploadProgress(0.03);

      const networkState = await NetInfo.fetch();
      const isOnline = Boolean(networkState?.isConnected) && Boolean(networkState?.isInternetReachable !== false);
      if (!isOnline) {
        throw new Error("Unable to reach the server. Please check your internet connection and try again.");
      }

      const readinessStartedAt = Date.now();
      const seenUploadKeys = new Set();
      const readyFiles = [];

      for (let fileIndex = 0; fileIndex < selectedFiles.length; fileIndex += 1) {
        const sourceFile = selectedFiles[fileIndex];
        const effectiveCategory = getDetectedUploadCategory(sourceFile, category);
        const preparedFile = await prepareMediaForUpload(sourceFile, {
          category: effectiveCategory,
          computeSha256: false,
        });

        await assertPreparedFileReady(preparedFile, fileIndex);

        const readinessKey = getUploadReadinessKey(preparedFile);
        if (activeUploadKeysRef.current.has(readinessKey) || seenUploadKeys.has(readinessKey)) {
          throw new Error("This file is already being uploaded.");
        }

        seenUploadKeys.add(readinessKey);
        readyFiles.push({
          ...preparedFile,
          uploadReadinessKey: readinessKey,
        });

        if (__DEV__) {
          console.log("[UploadScreen] file ready", {
            index: fileIndex + 1,
            name: preparedFile.name,
            uri: preparedFile.uri,
            size: preparedFile.size,
            type: preparedFile.type,
            hashReady: Boolean(preparedFile.sha256_hash),
            hashSkippedReason: preparedFile.hashSkippedReason || "",
          });
        }
      }

      preparedUploadFiles = readyFiles;
      totalUploadBytes = preparedUploadFiles.reduce(
        (sum, file) => sum + Math.max(0, Number(file.size || file.fileSize || 0)),
        0
      );
      setUploadTotalBytes(totalUploadBytes);
      setUploadPhase("metadata_ready");
      setUploadProgress(0.1);

      for (const file of preparedUploadFiles) {
        activeUploadKeysRef.current.add(file.uploadReadinessKey);
      }

      if (__DEV__) {
        console.log("[UploadScreen] upload readiness complete", {
          fileCount: preparedUploadFiles.length,
          totalUploadBytes,
          preparingMs: Date.now() - readinessStartedAt,
        });
      }

      for (let fileIndex = 0; fileIndex < preparedUploadFiles.length; fileIndex += 1) {
        let file = preparedUploadFiles[fileIndex];
        const uploadId = createUploadId();


        // Requirement 4: Validate selected media object before uploading.
        // Native FormData requires 'uri', 'name', and 'type' to be valid for file parts.
        if (!file.uri) {
          throw new Error(`Item ${fileIndex + 1} is missing a file URI.`);
        }

        const effectiveCategory = getDetectedUploadCategory(file, category);
        const fileExt = getUploadFileExtension(file.name || file.fileName || file.uri) ||
          (effectiveCategory === "videos" ? "mp4" : effectiveCategory === "images" ? "jpg" : "bin");
        const resolvedFile = {
          ...file,
          name: file.name || file.fileName || `upload_${Date.now()}_${fileIndex}.${fileExt}`,
          type: file.type || file.mimeType ||
            (effectiveCategory === "videos"
              ? "video/mp4"
              : effectiveCategory === "images"
                ? "image/jpeg"
                : "application/octet-stream"),
        };

        const willUseChunkedUpload = mediaService.shouldUseChunkedUpload({
          category: effectiveCategory,
          file: resolvedFile,
        });
        const completedBytesBeforeFile = preparedUploadFiles
          .slice(0, fileIndex)
          .reduce((sum, previousFile) => sum + Math.max(0, Number(previousFile.size || previousFile.fileSize || 0)), 0);
        const currentFileSize = Math.max(0, Number(resolvedFile.size || resolvedFile.fileSize || 0));

        activeUploadIdRef.current = uploadId;
        activeUploadModeRef.current = willUseChunkedUpload ? "chunked" : "standard";
        setActiveUploadId(uploadId);
        setActiveUploadMode(willUseChunkedUpload ? "chunked" : "standard");
        setActiveUploadFileName(resolvedFile.name);
        setActiveUploadIndex(fileIndex + 1);
        setUploadPhase("preparing");
        setActiveUploadChunk(0);
        setActiveUploadChunksTotal(0);
        syncMachineState(UploadStates.INITIALIZING);
        const completedProgress = totalUploadBytes > 0

          ? completedBytesBeforeFile / totalUploadBytes
          : fileIndex / preparedUploadFiles.length;
        lastProgressRef.current = completedProgress;
        lastProgressBytesRef.current = completedBytesBeforeFile;
        lastProgressAtRef.current = Date.now();
        setUploadTransferredBytes(completedBytesBeforeFile);
        setUploadProgress(completedProgress);

        // Requirement 6: Log the media object specifically
        if (__DEV__) {
          console.log(`[UploadScreen] Dispatching item ${fileIndex + 1}/${selectedFiles.length}:`, file);
        }

        // Requirement 2 & 5: Construct payload matching backend API contract.
        // We include only the backend-accepted fields.
        const targetChildId = selectedUploadChildId || (isParentAccount ? null : loggedInChildId);

        const payload = {
          // Use the state-managed child ID to ensure explicit selections are respected.
          child_id: targetChildId ? Number(targetChildId) : null,
          device_id: isParentAccount && selectedDeviceId ? selectedDeviceId : null,
          category: effectiveCategory,
          file: resolvedFile,           // Hint: Field name must be 'file'
        };

        // Requirement 6: Clean the payload.
        // Prevents sending "undefined" or "null" strings which break Pydantic integer validation.
        const cleanPayload = Object.fromEntries(
          Object.entries(payload).filter(([_, v]) => v !== undefined && v !== null)
        );

        if (__DEV__) {
          console.log("[UploadScreen] FormData Fields:", Object.keys(cleanPayload));
          console.log("[UploadScreen] Payload Summary (Redacted):",
            JSON.stringify({ ...cleanPayload, file: `[File: ${file.name}]` }, null, 2)
          );
        }

        await uploadMedia(cleanPayload, {
          signal: abortController?.signal,
          onUploadStart: ({ uploadId: serverUploadId, mode, totalChunks }) => {
            if (serverUploadId) {
              activeUploadIdRef.current = serverUploadId;
              setActiveUploadId(serverUploadId);
            }
            activeUploadModeRef.current = mode || "standard";
            setActiveUploadMode(mode || "standard");
            setActiveUploadChunksTotal(Number(totalChunks || 0));
            setActiveUploadChunk(0);

            // State machine driving (no duplicate retry/resume logic)
            syncMachineState(UploadStates.UPLOADING);
          },
          onProgress: ({ progress, totalBytes, uploadSpeedBps, uploadedChunks, totalChunks, phase }) => {
            const itemProgress = Math.max(0, Math.min(1, Number(progress) || 0));
            const reportedPhase = phase || "uploading";
            const stagedItemProgress = getStageProgress(reportedPhase, itemProgress);
            const reportedFileTotal = Math.max(0, Number(totalBytes || currentFileSize || 0));
            const itemUploadedBytes = stagedItemProgress * (reportedFileTotal || currentFileSize);
            const overallUploadedBytes = totalUploadBytes > 0
              ? Math.min(totalUploadBytes, completedBytesBeforeFile + itemUploadedBytes)
              : 0;
            const overallProgress = totalUploadBytes > 0
              ? overallUploadedBytes / totalUploadBytes
              : (fileIndex + stagedItemProgress) / preparedUploadFiles.length;
            const now = Date.now();
            const elapsedSeconds = Math.max(0.25, (now - lastProgressAtRef.current) / 1000);
            const deltaBytes = Math.max(0, overallUploadedBytes - lastProgressBytesRef.current);
            const computedSpeed = deltaBytes > 0 ? deltaBytes / elapsedSeconds : 0;
            const speed = Number(uploadSpeedBps || 0) > 0 ? Number(uploadSpeedBps) : computedSpeed;
            const remainingBytes = totalUploadBytes > 0 ? Math.max(0, totalUploadBytes - overallUploadedBytes) : 0;
            const progressDelta = Math.max(0, overallProgress - lastProgressRef.current);
            const shouldUpdate =
              overallProgress >= 1 ||
              now - lastProgressAtRef.current >= 500 ||
              progressDelta >= 0.005 ||
              deltaBytes >= 512 * 1024;

            if (
              shouldUpdate
            ) {
              lastProgressRef.current = overallProgress;
              lastProgressAtRef.current = now;
              lastProgressBytesRef.current = overallUploadedBytes;
              setUploadTransferredBytes(overallUploadedBytes);
              setUploadSpeedBps(speed);
              setUploadRemainingSeconds(speed > 0 && remainingBytes > 0 ? remainingBytes / speed : null);
              setUploadProgress(overallProgress);
            }

            if (reportedPhase) {
              setUploadPhase(reportedPhase);
              // Map existing upload phases into state machine states
              if (String(reportedPhase).toLowerCase() === "retrying") {
                syncMachineState(UploadStates.RETRYING);
              } else if (String(reportedPhase).toLowerCase() === "resuming") {
                syncMachineState(UploadStates.RESUMING);
              } else if (
                ["starting", "checking_file", "metadata_ready", "creating_session", "preparing_video"].includes(
                  String(reportedPhase).toLowerCase()
                )
              ) {
                syncMachineState(UploadStates.INITIALIZING);
              } else if (String(reportedPhase).toLowerCase() === "finalizing") {
                syncMachineState(UploadStates.COMPLETING);
              } else if (String(reportedPhase).toLowerCase() === "uploading") {
                syncMachineState(UploadStates.UPLOADING);
              }
            }
            if (uploadedChunks !== undefined || totalChunks !== undefined) {
              setActiveUploadChunk(Number(uploadedChunks || 0));
              setActiveUploadChunksTotal((previousTotal) => Number(totalChunks || previousTotal || 0));
            }
          },
        });


        const completedBytesAfterFile = totalUploadBytes > 0
          ? Math.min(totalUploadBytes, completedBytesBeforeFile + currentFileSize)
          : 0;
        const completedOverallProgress = totalUploadBytes > 0
          ? completedBytesAfterFile / totalUploadBytes
          : (fileIndex + 1) / preparedUploadFiles.length;
        lastProgressRef.current = completedOverallProgress;
        lastProgressBytesRef.current = completedBytesAfterFile;
        lastProgressAtRef.current = Date.now();
        setUploadTransferredBytes(completedBytesAfterFile);
        setUploadProgress(completedOverallProgress);
        setUploadPhase("complete");

        // State machine completion
        syncMachineState(UploadStates.VERIFYING);
        syncMachineState(UploadStates.COMPLETING);
        syncMachineState(UploadStates.COMPLETE);
      }


      const uploadedCount = preparedUploadFiles.length;
      const destinationTab =
        uploadDestinationByCategory[getDetectedUploadCategory(preparedUploadFiles[0], category)] || "Gallery";
      setUploadFeedback({
        type: "success",
        title: "Upload complete",
        message:
          uploadedCount === 1
            ? "Your media was uploaded successfully."
            : `${uploadedCount} items were uploaded successfully.`,
        destinationTab,
        summary: {
          total: uploadedCount,
          images: preparedUploadFiles.filter((file) => getDetectedUploadCategory(file, category) === "images").length,
          videos: preparedUploadFiles.filter((file) => getDetectedUploadCategory(file, category) === "videos").length,
          files: preparedUploadFiles.filter((file) => getDetectedUploadCategory(file, category) === "files").length,
        },
      });
      setSelectedFiles([]);
    } catch (error) {
      if (uploadCancelRequestedRef.current || error?.name === "AbortError") {
        syncMachineState(UploadStates.CANCELLED);
        setUploadFeedback({
          type: "cancelled",
          title: "Upload cancelled",
          message: "Your upload was cancelled.",
        });
      } else {
        syncMachineState(UploadStates.FAILED);

        // Requirement 6 & 7: Log error details and show exact backend validation message.
        const status = error.status;
        const data = error.data;
        const mappedError = mapUploadError(error);

        console.error("[UploadScreen] Upload failed:", error);
        if (__DEV__) {
          console.error(`[UploadScreen] Upload failed. Status: ${status}`);
          console.error(`[UploadScreen] Error name:`, error?.name);
          console.error(`[UploadScreen] Backend data:`, data ? JSON.stringify(data, null, 2) : "No data");
        }

        setUploadFeedback({
          type: "error",
          title: mappedError.title || "Upload Failed",
          message: mappedError.message || "We couldn't start uploading your video because of a temporary network issue.\n\nPlease check your internet connection and try again.",
          details: data ? JSON.stringify(data, null, 2) : error?.stack,
          canRetry: mappedError.retryable !== false,
        });
      }
    } finally {
      for (const file of preparedUploadFiles || []) {
        if (file?.uploadReadinessKey) {
          activeUploadKeysRef.current.delete(file.uploadReadinessKey);
        }
      }
      uploadInFlightRef.current = false;
      uploadAbortControllerRef.current = null;
      uploadCancelRequestedRef.current = false;
      activeUploadIdRef.current = null;
      activeUploadModeRef.current = "standard";
      setActiveUploadId(null);
      setActiveUploadMode("standard");
      // Keep filename visible briefly before clearing to avoid flickering
      setActiveUploadIndex(0);
      setActiveUploadTotal(0);
      setUploadProgress(0);
      setUploadSpeedBps(0);
      setUploadRemainingSeconds(null);
      setUploadTransferredBytes(0);
      setUploadTotalBytes(0);
      setUploadPhase("preparing");
      setActiveUploadChunk(0);
      setActiveUploadChunksTotal(0);
      setIsCancellingUpload(false);
      setIsUploadStarting(false);
      // Clear filename after a short delay to prevent flickering
      activeUploadFileNameClearTimeoutRef.current = setTimeout(() => {
        setActiveUploadFileName("");
      }, 100);
    }
  }, [
    uploadInProgress,
    isViewOnly,

    isParentAccount,
    loggedInChildId,
    authToken,
    selectedFiles,
    ensureUploadPermissions,
    category,
    selectedUploadChildId,
    selectedDeviceId,
    uploadMedia,
    syncMachineState,
    setUploadFeedback, // Added for consistency
  ]);

  const handleCancelUpload = useCallback(async () => {

    const uploadIdToCancel = activeUploadIdRef.current || activeUploadId;
    const uploadModeToCancel = activeUploadModeRef.current || activeUploadMode;

    if (isCancellingUpload || !uploadInProgress) {
      return;
    }

    setIsCancellingUpload(true);
    uploadCancelRequestedRef.current = true;
    uploadAbortControllerRef.current?.abort();

    if (uploadModeToCancel === "chunked" && uploadIdToCancel) {
      try {
        await cancelMediaUpload(uploadIdToCancel, {
          chunked: true,
        });
      } catch (error) {
        if (!uploadCancelRequestedRef.current) {
          setUploadFeedback({
            type: "error",
            title: "Cancel failed",
            message: error.message,
          });
        }
      }
    }
  }, [
    activeUploadId,
    activeUploadMode,
    cancelMediaUpload,
    isCancellingUpload,
    uploadInProgress,
  ]);

  const uploadStats = useMemo(() => {
    const images = selectedFiles.filter((f) => getDetectedUploadCategory(f, category) === "images").length;
    const videos = selectedFiles.filter((f) => getDetectedUploadCategory(f, category) === "videos").length;
    const files = selectedFiles.filter((f) => getDetectedUploadCategory(f, category) === "files").length;
    return {
      totalUploaded: uploadFeedback?.summary?.total || 0,
      pendingCount: selectedFiles.length,
      failedCount: 0,
      counts: { images, videos, files },
    };
  }, [selectedFiles, uploadFeedback, category]);

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <UploadHeader stats={uploadStats} onBack={() => navigation.goBack()} />
        <View style={styles.statsCardRow}>
          <UploadStatsCard type="images" total={uploadStats.counts.images} uploaded={uploadFeedback?.summary?.images || 0} pending={0} />
          <UploadStatsCard type="videos" total={uploadStats.counts.videos} uploaded={uploadFeedback?.summary?.videos || 0} pending={0} />
          <UploadStatsCard type="files" total={uploadStats.counts.files} uploaded={uploadFeedback?.summary?.files || 0} pending={0} />
        </View>

        <Text style={styles.sectionLabel}>Media Type</Text>
        <View style={styles.chipRow}>
          {uploadTypes.map((item) => {
            const active = category === item.id;
            return (
              <TouchableOpacity
                key={item.id}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => {
                  setCategory(item.id);
                  setSelectedFiles([]);
                  handlePickFile(item.id);
                }}
              >
                <Ionicons
                  name={item.icon}
                  size={16}
                  color={active ? "#fff" : "#2563EB"}
                />
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {isParentAccount ? (
          <>
            <Text style={styles.sectionLabel}>Choose Device</Text>
            <View style={styles.targetList}>
              <TouchableOpacity
                key="current-device"
                style={[
                  styles.targetCard,
                  selectedDeviceId === null && styles.targetCardActive,
                ]}
                onPress={() => setSelectedDeviceId(null)}
              >
                <Text
                  style={[
                    styles.targetText,
                    selectedDeviceId === null && styles.targetTextActive,
                  ]}
                >
                  Current Device
                </Text>
                <Text
                  style={[
                    styles.targetMeta,
                    selectedDeviceId === null && styles.targetTextActive,
                  ]}
                >
                  Upload directly from this device without linking it to a parent device.
                </Text>
              </TouchableOpacity>

              {parentDevices.length ? (
                parentDevices.map((device) => {
                  const deviceId = device.id;
                  const active = selectedDeviceId === deviceId;
                  const deviceName =
                    device.device_name || device.name || device.model || `Device ${deviceId}`;
                  const deviceMeta =
                    device.device_type || device.platform || device.serial_number || "Linked device";

                  return (
                    <TouchableOpacity
                      key={String(deviceId)}
                      style={[styles.targetCard, active && styles.targetCardActive]}
                      onPress={() => setSelectedDeviceId(deviceId)}
                    >
                      <Text style={[styles.targetText, active && styles.targetTextActive]}>
                        {deviceName}
                      </Text>
                      <Text style={[styles.targetMeta, active && styles.targetTextActive]}>
                        {deviceMeta}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              ) : null}
            </View>

            <Text style={styles.helperText}>
              {selectedDeviceId
                ? "This upload will be saved to the admin account and associated with the selected device."
                : "This upload will be saved to the admin account."}
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.sectionLabel}>Upload For</Text>
            <View style={styles.targetList}>
              {childOptions.map((target) => (
                <View key={String(target.id)} style={[styles.targetCard, styles.targetCardActive]}>
                  <Text style={[styles.targetText, styles.targetTextActive]}>{target.label}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        {selectedFiles.length > 0 ? (
          <View style={styles.previewWrapper}>
            <View style={styles.previewHeaderRow}>
              <Text style={styles.previewCountLabel}>
                {selectedFileCount} {selectedFileCount === 1 ? "Item" : "Items"} Selected
              </Text>
              <TouchableOpacity
                style={styles.addMoreTextButton}
                onPress={() => handlePickFile(category)}
                disabled={isPickingFile}
              >
                <Text style={styles.addMoreTextButtonLabel}>Add more</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.previewCarousel}
              decelerationRate="fast"
              snapToInterval={280 + 16}
            >
              {selectedFiles.map((file, index) => (
                <AnimatedPreviewCard
                  key={file.uri} // Use file.uri as a stable key
                  file={file}
                  index={index}
                  category={category}
                  isRemoving={pendingRemovalFiles.has(file.uri)}
                  onRemove={handleRemoveFile}
                  onAnimationEnd={handleAnimationEnd}
                  onPress={handleOpenPreviewViewer}
                />
              ))}
            </ScrollView>
          </View>
        ) : (
          <Pressable
            style={({ pressed }) => [
              styles.filePicker,
              softShadow,
              pressed && styles.filePickerPressed,
              isPickingFile && styles.filePickerBusy,
            ]}
            onPress={() => handlePickFile(category)}
            disabled={isPickingFile || isPermissionRequesting}
            accessibilityRole="button"
            accessibilityLabel="Choose files to upload"
          >
            <View style={styles.emptyStateInline}>
              <View style={styles.emptyIconWrapInline}>
                <Ionicons name="cloud-upload-outline" size={40} color={ui.purple} />
              </View>
              <Text style={styles.emptyTitleInline}>No uploads yet</Text>
              <Text style={styles.emptySubtitleInline}>Upload photos, videos and files to securely store your memories.</Text>
              <View style={styles.emptyActionInline}>
                <Text style={styles.emptyActionTextInline}>{isPickingFile || isPermissionRequesting ? "Opening picker..." : "Tap to choose files"}</Text>
              </View>
            </View>
          </Pressable>
        )}

        <TouchableOpacity
          style={[
            styles.uploadButton,
            (selectedFiles.length === 0 || uploadInProgress || isPermissionRequesting || isViewOnly) &&
              styles.uploadButtonDisabled,
          ]}
          onPress={handleUpload}
          disabled={selectedFiles.length === 0 || uploadInProgress || isPermissionRequesting || isViewOnly}
        >
          {uploadInProgress ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.uploadButtonText}>
              {isViewOnly
                ? "View Only"
                : selectedFiles.length > 0
                ? selectedFileCount > 1
                  ? `Upload ${selectedFileCount} Items`
                  : uploadActionTextByCategory[category] || "Upload Now"
                : "Choose Media First"}
            </Text>
          )}
        </TouchableOpacity>

      </ScrollView>

      <MediaViewer
        mediaItems={selectedFiles}
        initialIndex={previewViewerIndex}
        visible={previewViewerVisible}
        onClose={handleClosePreviewViewer}
        authToken={authToken}
        // onDelete and other props can be passed if you want to allow deletion/sharing from this preview
      />
      <UploadProgressModal
        visible={uploadInProgress}
        progress={uploadProgress}
        title={getUploadPhaseTitle(uploadPhase) || machineStateToTitleWithNetwork(uploadStateMachineState)}

        fileName={activeUploadFileName}
        currentIndex={activeUploadIndex}
        total={activeUploadTotal}
        chunked={activeUploadMode === "chunked"}
        cancelling={isCancellingUpload || uploadStateMachineState === UploadStates.CANCELLED}
        speedBps={uploadSpeedBps}
        remainingSeconds={uploadRemainingSeconds}
        uploadedBytes={uploadTransferredBytes}
        totalBytes={uploadTotalBytes}
        phase={uploadPhase}
        currentChunk={activeUploadChunk}
        totalChunks={activeUploadChunksTotal}
        canCancel={canShowCancelUpload}
        onCancel={handleCancelUpload}
      />

      <UploadSuccessModal
        visible={uploadFeedback?.type === "success"}
        summary={uploadFeedback?.summary}
        onViewUploads={handleSuccessPrimary}
        onDone={closeUploadFeedback}
      />
      <SuccessModal
        visible={uploadFeedback?.type === "cancelled"}
        title={uploadFeedback?.title}
        message={uploadFeedback?.message}
        primaryLabel="OK"
        onPrimary={closeUploadFeedback}
        onClose={closeUploadFeedback}
      />
      <ErrorModal
        visible={uploadFeedback?.type === "error"}
        title={uploadFeedback?.title}
        message={uploadFeedback?.message}
        details={uploadFeedback?.details}
        primaryLabel={uploadFeedback?.canRetry ? "Try Again" : "OK"}
        secondaryLabel={uploadFeedback?.canRetry ? "Cancel" : undefined}
        onPrimary={uploadFeedback?.canRetry ? handleUpload : closeUploadFeedback}
        onSecondary={closeUploadFeedback}
        onClose={closeUploadFeedback}
      />
    </View>
  );
}

// Alias StyleSheet to 's' to match the usage in the T style object below

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: ui.bg,
  },

  content: {
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
    paddingTop: 38,
    paddingBottom: 120,
  },
  uploadTopBar: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginBottom: 20,
  },
  closeButton: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  uploadTitleWrap: {
    flex: 1,
    alignItems: "center",
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  heading: {
    fontSize: 15,
    fontWeight: "900",
    color: ui.ink,
  },
  subtitle: {
    marginTop: 7,
    color: ui.muted,
    lineHeight: 16,
    fontSize: 10,
    fontWeight: "700",
    textAlign: "center",
  },
  sectionLabel: {
    marginTop: 24,
    marginBottom: 12,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0,
    color: "#6B7280",
  },
  chipRow: {
    flexDirection: "row",
    gap: 12,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#E0ECFF",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 9,
  },
  chipActive: {
    backgroundColor: "#2563EB",
  },
  chipText: {
    color: "#2563EB",
    fontWeight: "600",
  },
  chipTextActive: {
    color: "#fff",
  },
  targetList: {
    gap: 10,
  },
  targetCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  targetCardActive: {
    borderColor: "#2563EB",
    backgroundColor: "#EEF4FF",
  },
  targetText: {
    color: "#111827",
    fontWeight: "500",
  },
  targetMeta: {
    marginTop: 4,
    color: "#6B7280",
    fontSize: 12,
  },
  targetTextActive: {
    color: "#2563EB",
  },
  emptyCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 16,
  },
  emptyText: {
    color: "#6B7280",
  },
  helperText: {
    marginTop: 10,
    color: "#6B7280",
    lineHeight: 20,
  },
  previewWrapper: {
    marginTop: 24,
    marginBottom: 8,
  },
  previewHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
    paddingHorizontal: 4,
  },
  previewCountLabel: {
    fontSize: 14,
    fontWeight: "800",
    color: ui.ink,
  },
  addMoreTextButton: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  addMoreTextButtonLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: ui.purple,
  },
  previewCarousel: {
    paddingBottom: 20,
    paddingHorizontal: 2,
  },
  previewCard: {
    width: 280,
    backgroundColor: "#fff",
    borderRadius: 20,
    marginRight: 16,
    overflow: "hidden",
  },
  previewMediaWrap: {
    height: 180,
    width: "100%",
    backgroundColor: "#F3F4F6",
    position: "relative",
  },
  previewMedia: {
    width: "100%",
    height: "100%",
  },
  fileIconPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  removeBadge: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10,
  },
  chunkedBadge: {
    position: "absolute",
    bottom: 10,
    left: 10,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: ui.purple,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
  },
  chunkedBadgeText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  previewInfo: {
    padding: 14,
  },
  previewName: {
    fontSize: 14,
    fontWeight: "700",
    color: ui.ink,
    marginBottom: 4,
  },
  previewMetaRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  previewSize: {
    fontSize: 12,
    fontWeight: "600",
    color: ui.muted,
  },
  previewDuration: {
    fontSize: 12,
    fontWeight: "600",
    color: ui.muted,
  },
  filePicker: {
    marginTop: 24,
    backgroundColor: "#fff",
    borderRadius: 20,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#BBAEFF",
    minHeight: 250,
    padding: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  progressCard: {
    marginTop: 18,
    borderRadius: 8,
    padding: 14,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#ECE9F7",
  },
  progressTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  progressTitle: {
    color: ui.ink,
    fontSize: 12,
    fontWeight: "900",
  },
  progressHint: {
    marginTop: 8,
    color: ui.muted,
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 14,
    maxWidth: "100%",
  },
  uploadButton: {
    marginTop: 20,
    backgroundColor: ui.purple,
    borderRadius: 8,
    paddingVertical: 16,
    alignItems: "center",
  },
  uploadButtonDisabled: {
    opacity: 0.6,
  },
  uploadButtonText: {
    color: "#fff",
    fontWeight: "700",
    fontSize: 16,
  },
  cancelUploadButton: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: "#FCA5A5",
    backgroundColor: "#FEF2F2",
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
  },
  cancelUploadButtonText: {
    color: "#DC2626",
    fontWeight: "700",
    fontSize: 16,
  },
  /* Premium header and stats */
  headerWrap: {
    paddingHorizontal: 8,
    paddingTop: 18,
    paddingBottom: 12,
    backgroundColor: ui.bg,
  },
  backButton: {
    position: "absolute",
    top: 18,
    left: 0,
    padding: 8,
    zIndex: 1,
  },
  headerTitleRow: {
    alignItems: "center",
    marginBottom: 14,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: "900",
    color: ui.ink,
  },
  headerSubtitle: {
    fontSize: 12,
    color: ui.muted,
    marginTop: 4,
  },
  headerStatsRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
  },
  statCard: {
    flex: 1,
    padding: 12,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.04)",
  },
  statCardPrimary: {
    backgroundColor: "#F0F9FF",
  },
  statCardMuted: {
    backgroundColor: "#FFFBEB",
  },
  statCardError: {
    backgroundColor: "#FEF2F2",
  },
  statLabel: {
    fontSize: 11,
    color: ui.muted,
    fontWeight: "700",
  },
  statValue: {
    fontSize: 18,
    fontWeight: "900",
    color: ui.ink,
    marginTop: 6,
  },
  statsCardRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
    marginBottom: 6,
  },
  smallCard: {
    flex: 1,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.04)",
  },
  smallCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  smallCardTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: ui.ink,
  },
  smallCardBody: {
    gap: 8,
  },
  smallProgressTrack: {
    height: 6,
    borderRadius: 4,
    backgroundColor: "rgba(0,0,0,0.06)",
    overflow: "hidden",
  },
  smallProgressFill: {
    height: "100%",
    backgroundColor: ui.purple,
  },
  smallCardStats: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
  },
  smallStatText: {
    fontSize: 11,
    color: ui.muted,
    fontWeight: "600",
  },
  /* Empty state inline */
  emptyStateInline: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 36,
  },
  emptyIconWrapInline: {
    width: 72,
    height: 72,
    borderRadius: 18,
    backgroundColor: "#F3E8FF",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyTitleInline: {
    fontSize: 20,
    fontWeight: "800",
    color: ui.ink,
    marginBottom: 6,
  },
  emptySubtitleInline: {
    fontSize: 13,
    color: ui.muted,
    textAlign: "center",
    marginHorizontal: 14,
    marginBottom: 12,
  },
  emptyActionInline: {
    marginTop: 6,
    backgroundColor: ui.purple,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  emptyActionTextInline: {
    color: "#fff",
    fontWeight: "800",
  },
  /* Progress indicator */
  progressIndicator: {
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.04)",
  },
  progressHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  progressFileName: {
    fontSize: 13,
    fontWeight: "700",
    color: ui.ink,
    flex: 1,
    marginRight: 8,
  },
  progressPercent: {
    fontSize: 12,
    fontWeight: "800",
    color: ui.purple,
  },
  progressTrack: {
    height: 8,
    borderRadius: 6,
    backgroundColor: "#EFEFF1",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: ui.purple,
  },
  progressMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
  },
  progressMetaText: {
    fontSize: 11,
    color: ui.muted,
  },
});
