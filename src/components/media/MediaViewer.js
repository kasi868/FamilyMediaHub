import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Animated,
  AppState,
  FlatList,
  Modal,
  Platform,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Image as ExpoImage } from "expo-image";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import CachedImage from "./CachedImage";
import { MediaMetadataSheet } from "./MediaMetadataSheet";
import VideoPlayer from "./VideoPlayer";
import ZoomableMedia from "./ZoomableMedia";
import {
  getMediaSource,
  getMediaUri,
  getVideoStreamSource,
  getVideoThumbnailSource,
} from "../../utils/media";
import { useAuth } from "../../hooks/useAuth";
import {
  clearVideoProgress,
  getVideoProgressVideoKey,
  loadVideoProgress,
  saveVideoProgress,
  shouldOfferResume,
} from "../../utils/videoProgress";
import { ContinueWatchingModal } from "../modals";



const PROGRESS_SAVE_INTERVAL_MS = 5000;
const PREFETCH_CONCURRENCY = 2;
const PREFETCH_BATCH_SIZE = 4;
const PREFETCH_MEMORY_MAX = 80;

const isVideoValue = (value = "") => String(value).toLowerCase().startsWith("video/");
const isImageValue = (value = "") => String(value).toLowerCase().startsWith("image/");
const isRemoteUri = (uri) => /^https?:\/\//i.test(String(uri || ""));

const rememberBoundedKey = (set, key, maxSize) => {
  if (!key) return;
  if (set.has(key)) set.delete(key);
  set.add(key);
  while (set.size > maxSize) {
    set.delete(set.values().next().value);
  }
};

const getPrefetchRange = (items, currentIndex) => {
  if (!items.length) return [];

  const start = Math.max(currentIndex - 1, 0);
  const end = Math.min(currentIndex + 3, items.length);
  return items.slice(start, end).map((item, offset) => ({
    item,
    index: start + offset,
  }));
};

const isTransientPlaybackStop = (error) => {
  const message = String(error?.message || error || "").toLowerCase();
  return message.includes("operation stopped") || message.includes("operation was stopped");
};

export const getMediaViewerItemId = (item, index = 0) =>
  String(
    item?.id ??
      item?.file_path ??
      item?.previewUri ??
      item?.stored_file_name ??
      item?.original_file_name ??
      item?.uri ??
      item?.local_uri ??
      item?.localUri ??
      index
  );

const getMediaViewerType = (item) => {
  const explicitType = String(item?.type || "").toLowerCase();
  const category = String(item?.category || "").toLowerCase();
  const contentType = String(item?.content_type || item?.mime_type || item?.mimeType || "").toLowerCase();
  const uri = String(
    item?.uri ||
      item?.previewUri ||
      item?.localUri ||
      item?.local_uri ||
      item?.file_path ||
      item?.original_file_name ||
      item?.stored_file_name ||
      ""
  ).toLowerCase();

  if (explicitType === "video" || category === "videos" || category === "video" || isVideoValue(contentType)) {
    return "video";
  }

  if (explicitType === "image" || category === "images" || category === "image" || isImageValue(contentType)) {
    return "image";
  }

  if (/\.(mp4|mov|m4v|webm|mkv|3gp)(\?|$)/.test(uri)) {
    return "video";
  }

  return "image";
};

export const useMediaViewerData = ({
  mediaItems,
  images,
  initialIndex,
  sourceType,
}) => {
  const items = useMemo(
    () => (Array.isArray(mediaItems) ? mediaItems : Array.isArray(images) ? images : []),
    [images, mediaItems]
  );

  const safeInitialIndex = useMemo(() => {
    if (!items.length) {
      return 0;
    }

    return Math.min(Math.max(Number(initialIndex) || 0, 0), items.length - 1);
  }, [initialIndex, items.length]);

  return {
    items,
    safeInitialIndex,
    sourceType: sourceType || (mediaItems ? "gallery" : "images"),
  };
};

export const useActiveVideo = (items, currentIndex) =>
  useMemo(() => {
    const activeItem = items[currentIndex];
    return activeItem && getMediaViewerType(activeItem) === "video"
      ? getMediaViewerItemId(activeItem, currentIndex)
      : null;
  }, [currentIndex, items]);

export const useMediaNavigation = ({ items, initialIndex, visible, listRef, width }) => {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);

  useEffect(() => {
    if (!visible) {
      return;
    }

    if (!items.length) {
      setCurrentIndex(0);
      return;
    }

    const targetIndex = Math.min(Math.max(initialIndex, 0), items.length - 1);
    setCurrentIndex(targetIndex);
    requestAnimationFrame(() => {
      listRef.current?.scrollToIndex?.({
        index: targetIndex,
        animated: false,
      });
    });
  }, [initialIndex, items.length, listRef, visible]);

  const getItemLayout = useCallback(
    (_, index) => ({
      length: width,
      offset: width * index,
      index,
    }),
    [width]
  );

  const handleMomentumScrollEnd = useCallback(
    (event) => {
      const nextIndex = Math.round(event.nativeEvent.contentOffset.x / width);
      if (nextIndex >= 0 && nextIndex < items.length) {
        setCurrentIndex(nextIndex);
      }
    },
    [items.length, width]
  );

  const handleScrollToIndexFailed = useCallback(
    ({ index }) => {
      requestAnimationFrame(() => {
        listRef.current?.scrollToOffset?.({
          offset: width * Math.min(Math.max(index, 0), Math.max(items.length - 1, 0)),
          animated: false,
        });
      });
    },
    [items.length, listRef, width]
  );

  return {
    currentIndex,
    getItemLayout,
    handleMomentumScrollEnd,
    handleScrollToIndexFailed,
    setCurrentIndex,
  };
};

const areMediaViewerPagesEqual = (previous, next) => {
  const previousItemId = getMediaViewerItemId(previous.item, previous.index);
  const nextItemId = getMediaViewerItemId(next.item, next.index);
  const wasActiveVideo = previous.activeVideoId === previousItemId;
  const isActiveVideo = next.activeVideoId === nextItemId;

  return (
    previous.item === next.item &&
    previous.index === next.index &&
    previousItemId === nextItemId &&
    wasActiveVideo === isActiveVideo &&
    previous.authToken === next.authToken &&
    previous.mediaTitle === next.mediaTitle &&
    previous.height === next.height &&
    previous.width === next.width &&
    previous.progressOwner === next.progressOwner &&
    previous.getItemSource === next.getItemSource &&
    previous.getItemUri === next.getItemUri &&
    previous.onClose === next.onClose &&
    previous.onSingleTap === next.onSingleTap &&
    previous.onVideoInteraction === next.onVideoInteraction &&
    previous.onZoomChange === next.onZoomChange
  );
};

const MediaViewerPage = memo(function MediaViewerPage({
  item,
  index,
  activeVideoId,
  authToken,
  getItemSource,
  getItemUri,
  mediaTitle,
  height,
  progressOwner,
  onClose,
  onSingleTap,
  onVideoInteraction,
  onZoomChange,
  width,
}) {
  const itemId = getMediaViewerItemId(item, index);
  const type = getMediaViewerType(item);
  const currentMediaId = getVideoProgressVideoKey(item);
  const isActiveVideo = type === "video" && activeVideoId === itemId;
  const lastSavedAtRef = useRef(0);
  const lastProgressRef = useRef({ currentTime: 0, duration: 0 });
  const [savedProgress, setSavedProgress] = useState(null);
  const [resumeChoice, setResumeChoice] = useState(null);
  const [progressLoading, setProgressLoading] = useState(false);
  const [playerRecoveryNonce, setPlayerRecoveryNonce] = useState(0);
  const recoveryCountRef = useRef(0);

  const handleZoomChange = useCallback(
    (scale) => {
      onZoomChange(itemId, scale);
    },
    [itemId, onZoomChange]
  );

  const persistProgress = useCallback(
    (progress = lastProgressRef.current) => {
      if (type !== "video" || !item) return;
      const currentTime = Number(progress?.currentTime || 0);
      const duration = Number(progress?.duration || 0);
      if (currentTime <= 0) return;
      saveVideoProgress(
        progressOwner,
        item,
        {
          positionSeconds: currentTime,
          durationSeconds: duration,
        },
        { token: authToken }
      );
    },
    [authToken, item, progressOwner, type]
  );

  useEffect(() => {
    if (type !== "video" || !item || !isActiveVideo) {
      setSavedProgress(null);
      setResumeChoice(null);
      setProgressLoading(false);
      return undefined;
    }

    let cancelled = false;
    lastSavedAtRef.current = 0;
    lastProgressRef.current = { currentTime: 0, duration: 0 };
    setSavedProgress(null);
    setResumeChoice(null);
    setProgressLoading(true);

    loadVideoProgress(progressOwner, item, { token: authToken }).then((progress) => {
      if (cancelled) return;
      setSavedProgress(progress);
      setResumeChoice(progress ? null : "beginning");
      setProgressLoading(false);
    });

    return () => {
      cancelled = true;
      persistProgress();
    };
  }, [authToken, isActiveVideo, item, itemId, persistProgress, progressOwner, type]);

  useEffect(() => {
    if (type !== "video") return undefined;

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        persistProgress();
      }
    });

    return () => subscription.remove?.();
  }, [persistProgress, type]);

  const handlePlaybackProgress = useCallback(
    (progress) => {
      lastProgressRef.current = progress;
      if (!isActiveVideo) return;

      const now = Date.now();
      if (now - lastSavedAtRef.current < PROGRESS_SAVE_INTERVAL_MS) return;
      lastSavedAtRef.current = now;
      persistProgress(progress);
    },
    [isActiveVideo, persistProgress]
  );

  const handlePlaybackEnd = useCallback((progress = {}) => {
    if (type === "video" && item) {
      const currentTime = Number(progress.currentTime || 0);
      const duration = Number(progress.duration || 0);
      if (!duration || duration - currentTime > 2) return;
      clearVideoProgress(progressOwner, item, { token: authToken });
      setSavedProgress(null);
      setResumeChoice("beginning");
    }
  }, [authToken, item, progressOwner, type]);

  const handleFatalPlaybackError = useCallback((error) => {
    if (!isActiveVideo) return;
    const transientStop = isTransientPlaybackStop(error);
    const maxRecoveries = transientStop ? 3 : 1;
    if (recoveryCountRef.current >= maxRecoveries) {
      return;
    }
    recoveryCountRef.current += 1;
    setPlayerRecoveryNonce((current) => current + 1);
  }, [isActiveVideo]);

  const handleContinueWatching = useCallback(() => {
    setResumeChoice("continue");
  }, []);

  const handlePlayFromBeginning = useCallback(() => {
    if (item) {
      clearVideoProgress(progressOwner, item, { token: authToken });
    }
    setSavedProgress(null);
    setResumeChoice("beginning");
  }, [authToken, item, progressOwner]);

  const showResumePrompt =
    type === "video" &&
    isActiveVideo &&
    Boolean(savedProgress && !resumeChoice && !progressLoading) &&
    shouldOfferResume(savedProgress, currentMediaId);
  const shouldPlayVideo = isActiveVideo && Boolean(resumeChoice) && !progressLoading;
  const shouldMountVideoPlayer = isActiveVideo && !progressLoading && Boolean(resumeChoice);
  const initialPositionSeconds =
    resumeChoice === "continue" && shouldOfferResume(savedProgress, currentMediaId)
      ? savedProgress?.lastPosition ?? savedProgress?.positionSeconds ?? 0
      : 0;
  const posterSource = useMemo(
    () => getVideoThumbnailSource(item, authToken),
    [authToken, item]
  );
  const videoSource = useMemo(
    () =>
      type === "video"
        ? getVideoStreamSource(item, authToken) || getMediaSource(item, authToken, getItemUri(item))
        : null,
    [authToken, getItemUri, item, type]
  );
  const imageSource = useMemo(
    () => (type === "image" ? getItemSource(item) : null),
    [getItemSource, item, type]
  );
  const imageStyle = useMemo(() => [styles.image, { width, height }], [height, width]);
  const videoKey = useMemo(
    () => `${itemId}-${videoSource?.uri || "video"}-${initialPositionSeconds}-${playerRecoveryNonce}`,
    [initialPositionSeconds, itemId, playerRecoveryNonce, videoSource?.uri]
  );

  useEffect(() => {
    recoveryCountRef.current = 0;
    setPlayerRecoveryNonce(0);
  }, [itemId, videoSource?.uri]);

  if (type === "video" && isActiveVideo) {
    return (
      <View style={[styles.page, { width, height }]}>
        <ZoomableMedia
          style={styles.pageTapLayer}
          resetKey={itemId}
          onZoomChange={handleZoomChange}
          onSingleTap={showResumePrompt ? undefined : onSingleTap}
          onSwipeDown={onClose}
          panActivation="zoomed"
          controls={false}
        >
          {shouldMountVideoPlayer ? (
            <VideoPlayer
              key={videoKey}
              source={videoSource}
              style={styles.video}
              contentFit="contain"
              nativeControls
              shouldPlay={shouldPlayVideo}
              initialPositionSeconds={initialPositionSeconds}
              surfaceType="textureView"
              posterSource={posterSource}
              onPlaybackProgress={handlePlaybackProgress}
              onPlaybackEnd={handlePlaybackEnd}
              onFatalPlaybackError={handleFatalPlaybackError}
              onControlsInteraction={onVideoInteraction}
            />
          ) : (
            <View style={styles.videoLoadingWrap}>
              <CachedImage source={posterSource} style={styles.image} contentFit="contain" />
              <View style={styles.videoLoadingScrim}>
                <Ionicons name="play-circle" size={54} color="rgba(255,255,255,0.72)" />
              </View>
            </View>
          )}
        </ZoomableMedia>
        <ContinueWatchingModal
          visible={showResumePrompt}
          thumbnailSource={posterSource}
          title={mediaTitle}
          positionSeconds={savedProgress?.positionSeconds}
          durationSeconds={savedProgress?.durationSeconds}
          onContinue={handleContinueWatching}
          onStartOver={handlePlayFromBeginning}
          onClose={handlePlayFromBeginning}
        />
      </View>
    );
  }

  // For non-active video pages, render a simple thumbnail to avoid mounting the heavy VideoPlayer.
  if (type === "video" && !isActiveVideo) {
    return (
      <View style={[styles.page, { width, height }]}>
        <View style={styles.pageContent} onTouchEnd={onSingleTap}>
          <CachedImage
            source={posterSource}
            style={imageStyle}
            contentFit="contain"
          />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.page, { width, height }]}>
      <View style={styles.pageContent}>
        <ZoomableMedia
          resetKey={itemId}
          onZoomChange={handleZoomChange}
          onSingleTap={onSingleTap}
          onSwipeDown={onClose}
          panActivation="zoomed"
        >
          <CachedImage
            source={imageSource}
            placeholder={posterSource}
            style={imageStyle}
            pointerEvents="none"
            contentFit="contain"
            transition={80}
          />
        </ZoomableMedia>
      </View>
    </View>
  );
}, areMediaViewerPagesEqual);
export default function MediaViewer({
  mediaItems,
  images,
  initialIndex = 0,
  sourceType = "gallery",
  visible,
  onClose,
  onDelete,
  onRestore,
  deleteLabel = "Delete",
  deleteConfirmTitle = "Move to Recycle Bin",
  deleteConfirmMessage = "This item will be moved to Recycle Bin.",
  deleteConfirmAction = "Move",
  getImageUri,
  getImageSource,
  getImageTitle,
  getImageMetadata,
  progressOwner = null,
}) {
  const { authToken } = useAuth();
  const listRef = useRef(null);
  const autoHideTimer = useRef(null);
  const controlsOpacity = useRef(new Animated.Value(1)).current;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [menuVisible, setMenuVisible] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [metadataVisible, setMetadataVisible] = useState(false);
  const [zoomedItemId, setZoomedItemId] = useState(null);


  const { items, safeInitialIndex } = useMediaViewerData({
    mediaItems,
    images,
    initialIndex,
    sourceType,
  });
  const {
    currentIndex,
    getItemLayout,
    handleMomentumScrollEnd,
    handleScrollToIndexFailed,
  } = useMediaNavigation({
    items,
    initialIndex: safeInitialIndex,
    visible,
    listRef,
    width,
  });
  const activeVideoId = useActiveVideo(items, currentIndex);
  const activeItem = items[currentIndex] || null;
  const activeType = activeItem ? getMediaViewerType(activeItem) : "image";
  const isZoomed = Boolean(zoomedItemId);

  const getItemUri = useCallback(
    (item) => (getImageUri ? getImageUri(item) : getMediaUri(item)),
    [getImageUri]
  );

  const getItemSource = useCallback(
    (item) =>
      getImageSource ? getImageSource(item) : getMediaSource(item, authToken, getItemUri(item)),
    [authToken, getImageSource, getItemUri]
  );

  const getItemTitle = useCallback(
    (item) =>
      getImageTitle?.(item) ||
      item?.original_file_name ||
      item?.stored_file_name ||
      (getMediaViewerType(item) === "video" ? "Video" : "Image"),
    [getImageTitle]
  );

  const title = useMemo(() => getItemTitle(activeItem), [activeItem, getItemTitle]);
  const activeMetadata = useMemo(
    () => ({
      ...(activeItem || {}),
      ...(getImageMetadata?.(activeItem) || {}),
    }),
    [activeItem, getImageMetadata]
  );
  const subtitle = useMemo(
    () => (items.length ? `${currentIndex + 1} of ${items.length}` : ""),
    [currentIndex, items.length]
  );

  useEffect(() => {
    Animated.timing(controlsOpacity, {
      toValue: controlsVisible ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [controlsOpacity, controlsVisible]);

  useEffect(() => {
    if (!visible) {
      return undefined;
    }

    setControlsVisible(true);
    setMenuVisible(false);
    setMetadataVisible(false);
    setZoomedItemId(null);

    autoHideTimer.current = setTimeout(() => {
      setControlsVisible(false);
      setMenuVisible(false);
    }, 3500);

    return () => clearTimeout(autoHideTimer.current);
  }, [visible]);

  useEffect(() => {
    setZoomedItemId(null);
    setMetadataVisible(false);
  }, [currentIndex]);

  const prefetchGenerationRef = useRef(0);
  const prefetchInFlightKeysRef = useRef(new Set());
  const prefetchCompletedKeysRef = useRef(new Set());
  const prefetchQueueRef = useRef([]);
  const prefetchActiveCountRef = useRef(0);

  useEffect(() => {
    let disposed = false;

    const clearPrefetchBudget = () => {
      prefetchGenerationRef.current += 1;
      prefetchQueueRef.current = [];
    };

    if (!visible) {
      clearPrefetchBudget();
      return;
    }

    if (!items.length) {
      clearPrefetchBudget();
      return;
    }

    prefetchGenerationRef.current += 1;
    const generation = prefetchGenerationRef.current;

    const queueItems = getPrefetchRange(items, currentIndex)
      .slice(0, PREFETCH_BATCH_SIZE)
      .map(({ item, index }) => {
        const type = getMediaViewerType(item);
        const source =
          type === "video"
            ? getVideoThumbnailSource(item, authToken)
            : getMediaSource(item, authToken, getItemUri(item));
        const uri = source?.uri;
        const key = `${getMediaViewerItemId(item, index)}::${type}::${uri || ""}`;
        return { item, key, uri };
      })
      .filter(({ key, uri }) => {
        if (!uri || !isRemoteUri(uri)) return false;
        if (prefetchCompletedKeysRef.current.has(key)) return false;
        if (prefetchInFlightKeysRef.current.has(key)) return false;
        return true;
      });

    prefetchQueueRef.current = queueItems;

    const runQueue = async () => {
      if (disposed || !visible || prefetchGenerationRef.current !== generation) {
        return;
      }

      while (
        prefetchActiveCountRef.current < PREFETCH_CONCURRENCY &&
        prefetchQueueRef.current.length > 0
      ) {
        const next = prefetchQueueRef.current.shift();
        if (!next) break;

        prefetchActiveCountRef.current += 1;
        prefetchInFlightKeysRef.current.add(next.key);

        Promise.resolve()
          .then(async () => {
            const cachedPath = await ExpoImage.getCachePathAsync?.(next.uri).catch(() => null);
            if (cachedPath) {
              rememberBoundedKey(prefetchCompletedKeysRef.current, next.key, PREFETCH_MEMORY_MAX);
              return;
            }

            if (disposed || prefetchGenerationRef.current !== generation) {
              return;
            }

            await Promise.resolve(ExpoImage.prefetch?.([next.uri], "memory-disk"));
            rememberBoundedKey(prefetchCompletedKeysRef.current, next.key, PREFETCH_MEMORY_MAX);
          })
          .catch(() => {})
          .finally(() => {
            prefetchActiveCountRef.current = Math.max(0, prefetchActiveCountRef.current - 1);
            prefetchInFlightKeysRef.current.delete(next.key);
            runQueue();
          });
      }
    };

    runQueue();
    return () => {
      disposed = true;
      prefetchGenerationRef.current += 1;
      prefetchQueueRef.current = [];
    };
  }, [authToken, currentIndex, getItemUri, items, visible]);

  const resetAutoHide = useCallback(() => {
    clearTimeout(autoHideTimer.current);
    setControlsVisible(true);
    setMenuVisible(false);
    autoHideTimer.current = setTimeout(() => {
      setControlsVisible(false);
      setMenuVisible(false);
    }, 3500);
  }, []);

  const toggleControls = useCallback(() => {
    clearTimeout(autoHideTimer.current);
    setControlsVisible((current) => {
      const nextVisible = !current;
      if (nextVisible) {
        autoHideTimer.current = setTimeout(() => {
          setControlsVisible(false);
          setMenuVisible(false);
        }, 3500);
      } else {
        setMenuVisible(false);
      }
      return nextVisible;
    });
  }, []);

  const handleClose = useCallback(() => {
    clearTimeout(autoHideTimer.current);
    onClose?.();
  }, [onClose]);

  const handleZoomChange = useCallback((itemId, scale) => {
    setZoomedItemId(scale > 1 ? itemId : null);
  }, []);

  const handleShare = useCallback(async () => {
    if (!activeItem) {
      return;
    }

    const uri = getItemUri(activeItem);

    try {
      await Share.share({
        title: getItemTitle(activeItem),
        message: uri,
        url: Platform.OS === "ios" ? uri : undefined,
      });
    } catch {
      Alert.alert("Share unavailable", "This item could not be shared right now.");
    }
  }, [activeItem, getItemTitle, getItemUri]);

  const handleDelete = useCallback(() => {
    if (!activeItem || !onDelete) {
      return;
    }

    setMenuVisible(false);
    Alert.alert(deleteConfirmTitle, deleteConfirmMessage, [
      { text: "Cancel", style: "cancel" },
      {
        text: deleteConfirmAction,
        style: "destructive",
        onPress: () => {
          onDelete(activeItem);
          handleClose();
        },
      },
    ]);
  }, [activeItem, deleteConfirmAction, deleteConfirmMessage, deleteConfirmTitle, handleClose, onDelete]);

  const handleRestore = useCallback(() => {
    if (!activeItem || !onRestore) {
      return;
    }

    setMenuVisible(false);
    Alert.alert("Restore Item", "Restore this item from the Recycle Bin?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Restore",
        onPress: () => {
          onRestore(activeItem);
          handleClose();
        },
      },
    ]);
  }, [activeItem, handleClose, onRestore]);

  const handleMenuToggle = useCallback(() => {
    setMenuVisible((current) => !current);
    resetAutoHide();
  }, [resetAutoHide]);

  const handleVideoInteraction = useCallback(() => {
    resetAutoHide();
  }, [resetAutoHide]);

  const handleScrollBeginDrag = useCallback(() => {}, []);

  const handleFavorite = useCallback(() => {
    Alert.alert("Favorite", "Favorite will be available soon.");
  }, []);

  const handleInfo = useCallback(() => {
    clearTimeout(autoHideTimer.current);
    setControlsVisible(true);
    setMenuVisible(false);
    setMetadataVisible((current) => !current);
  }, []);

  const renderItem = useCallback(
    ({ item, index }) => (
      <MediaViewerPage
        item={item}
        index={index}
        activeVideoId={activeVideoId}
        authToken={authToken}
        getItemSource={getItemSource}
        getItemUri={getItemUri}
        mediaTitle={getItemTitle(item)}
        height={height}
        onClose={handleClose}
        progressOwner={progressOwner}
        onSingleTap={toggleControls}
        onVideoInteraction={handleVideoInteraction}
        onZoomChange={handleZoomChange}
        width={width}
      />
    ),
    [
      activeVideoId,
      authToken,
      getItemSource,
      getItemUri,
      getItemTitle,
      handleClose,
      handleVideoInteraction,
      handleZoomChange,
      height,
      progressOwner,
      toggleControls,
      width,
    ]
  );

  const keyExtractor = useCallback(
    (item, index) => {
      const id = getMediaViewerItemId(item, index);
      const type = getMediaViewerType(item);
      return `${sourceType}-${type}-${id}-${index}`;
    },
    [sourceType]
  );

  const flatListExtraData = useMemo(
    () => `${activeVideoId || ""}-${zoomedItemId || ""}`,
    [activeVideoId, zoomedItemId]
  );

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      onRequestClose={handleClose}
      presentationStyle="overFullScreen"
      statusBarTranslucent
    >
      <GestureHandlerRootView style={styles.gestureRoot}>
        <StatusBar hidden={visible} barStyle="light-content" translucent backgroundColor="transparent" />
        <View style={styles.container}>
        <FlatList
          ref={listRef}
          data={items}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          horizontal
          pagingEnabled
          scrollEnabled={!isZoomed}
          onScrollBeginDrag={handleScrollBeginDrag}
          initialScrollIndex={items.length ? safeInitialIndex : undefined}
          getItemLayout={getItemLayout}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          showsHorizontalScrollIndicator={false}
          windowSize={Platform.OS === "ios" ? 3 : 5}
          initialNumToRender={1}
          maxToRenderPerBatch={1}
          removeClippedSubviews={Platform.OS !== "ios"}
          extraData={flatListExtraData}
        />

        <Animated.View
          pointerEvents={controlsVisible ? "auto" : "none"}
          style={[
            styles.topOverlay,
            {
              paddingTop: insets.top + 8,
              paddingBottom: 12,
              opacity: controlsOpacity
            }
          ]}
        >
          <View style={styles.topBar}>
            <TouchableOpacity style={styles.iconButton} onPress={handleClose}>
              <Ionicons name="chevron-back" size={30} color="#fff" />
            </TouchableOpacity>
            <View style={styles.titleWrap}>
              <Text style={styles.titleText} numberOfLines={1}>
                {title}
              </Text>
              <Text style={styles.subtitleText}>
                {activeType === "video" ? `${subtitle} â€¢ Video` : subtitle}
              </Text>
            </View>
            <TouchableOpacity style={styles.iconButton} onPress={handleMenuToggle}>
              <Ionicons name="ellipsis-vertical" size={26} color="#fff" />
            </TouchableOpacity>
          </View>
          {menuVisible ? (
            <View style={styles.menuSheet}>
              <TouchableOpacity style={styles.menuItem} onPress={handleShare}>
                <Ionicons name="share-social-outline" size={18} color="#fff" />
                <Text style={styles.menuText}>Share</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.menuItem}
                onPress={handleFavorite}
              >
                <Ionicons name="heart-outline" size={18} color="#fff" />
                <Text style={styles.menuText}>Favorite</Text>
              </TouchableOpacity>

              {onDelete ? (
                <TouchableOpacity style={styles.menuItem} onPress={handleDelete}>
                  <Ionicons name="trash-outline" size={18} color="#FCA5A5" />
                  <Text style={[styles.menuText, styles.deleteText]}>{deleteLabel}</Text>
                </TouchableOpacity>
              ) : null}
              {onRestore ? (
                <TouchableOpacity style={styles.menuItem} onPress={handleRestore}>
                  <Ionicons name="refresh-outline" size={18} color="#86EFAC" />
                  <Text style={[styles.menuText, styles.restoreText]}>Restore</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
        </Animated.View>

        <Animated.View
          pointerEvents={controlsVisible ? "auto" : "none"}
          style={[styles.bottomOverlay, { paddingBottom: Math.max(insets.bottom, 16), opacity: controlsOpacity }]}
        >

          <TouchableOpacity style={styles.actionButton} onPress={handleShare}>



            <Ionicons name="share-social-outline" size={26} color="#fff" />
            <Text style={styles.actionLabel}>Share</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={handleFavorite}
          >
            <Ionicons name="heart-outline" size={26} color="#fff" />
            <Text style={styles.actionLabel}>Favorite</Text>
          </TouchableOpacity>
          {onDelete ? (
            <TouchableOpacity style={styles.actionButton} onPress={handleDelete}>
              <Ionicons name="trash-outline" size={26} color="#FCA5A5" />
              <Text style={[styles.actionLabel, styles.deleteText]}>{deleteLabel}</Text>
            </TouchableOpacity>
          ) : null}
          {onRestore ? (
            <TouchableOpacity style={styles.actionButton} onPress={handleRestore}>
              <Ionicons name="refresh-outline" size={26} color="#86EFAC" />
              <Text style={[styles.actionLabel, styles.restoreText]}>Restore</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={styles.actionButton}
            onPress={handleInfo}
          >
            <Ionicons name="information-circle-outline" size={26} color="#fff" />
            <Text style={styles.actionLabel}>Info</Text>
          </TouchableOpacity>
        </Animated.View>
        <MediaMetadataSheet
          visible={metadataVisible}
          title={title}
          metadata={activeMetadata}
        />
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({

  gestureRoot: {
    flex: 1,
    backgroundColor: "#000",
  },
  container: {
    flex: 1,
    backgroundColor: "#000",
  },
  page: {
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#000",
  },
  pageTapLayer: {
    flex: 1,
    width: "100%",
    height: "100%",
  },
  pageContent: {
    flex: 1,
    width: "100%",
    height: "100%",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  video: {
    width: "100%",
    height: "100%",
    backgroundColor: "#000",
  },
  videoLoadingWrap: {
    flex: 1,
    width: "100%",
    height: "100%",
    backgroundColor: "#000",
  },
  videoLoadingScrim: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.18)",
  },
  topOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 9,
    backgroundColor: "#000000",
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
  },
  iconButton: {
    width: 46,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
  },
  titleWrap: {
    flex: 1,
    marginHorizontal: 6,
  },
  titleText: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "800",
  },
  subtitleText: {
    color: "#D1D5DB",
    fontSize: 13,
    marginTop: 2,
  },
  menuSheet: {
    marginTop: 10,
    marginHorizontal: 14,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#000000",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  menuItem: {
    minHeight: 48,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  menuText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "600",
  },
  bottomOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 9,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    backgroundColor: "#000000",
  },
  actionButton: {
    flex: 1,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  actionLabel: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "700",
  },
  deleteText: {
    color: "#FCA5A5",
  },
  restoreText: {
    color: "#86EFAC",
  },
});
