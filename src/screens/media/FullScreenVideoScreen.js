import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  AppState,
  View,
  StyleSheet,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  Dimensions,
  FlatList,
  Share,
  Alert,
  StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import VideoPlayer from '../../components/media/VideoPlayer';
import { Ionicons } from '@expo/vector-icons';
import ZoomableMedia from '../../components/media/ZoomableMedia';
import { ContinueWatchingModal } from '../../components/modals';
import { getMediaSource, getMediaUri, getVideoStreamSource, getVideoThumbnailSource } from '../../utils/media';
import {
  clearVideoProgress,
  getVideoProgressVideoKey,
  loadVideoProgress,
  saveVideoProgress,
  shouldOfferResume,
} from '../../utils/videoProgress';
import { useProfile } from '../../context/ProfileContext';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const PROGRESS_SAVE_INTERVAL_MS = 5000;

const getVideoKey = (item, index) =>
  String(
    item?.id ??
    item?.digital_file_id ??
    item?.file_path ??
    item?.stored_file_name ??
    item?.original_file_name ??
    index
  );

function VideoPage({ item, index, currentIndex, authToken, currentUser, onZoomChange }) {
  const [savedProgress, setSavedProgress] = useState(null);
  const [resumeChoice, setResumeChoice] = useState(null);
  const [progressLoading, setProgressLoading] = useState(true);
  const lastSavedAtRef = useRef(0);
  const lastProgressRef = useRef({ currentTime: 0, duration: 0 });
  const isActive = index === currentIndex;
  const isScreenFocused = useIsFocused();
  const videoSource = React.useMemo(
    () => (item ? getVideoStreamSource(item, authToken) || getMediaSource(item, authToken, getMediaUri(item)) : null),
    [authToken, item]
  );
  const currentMediaId = getVideoProgressVideoKey(item);
  const resolvedVideoKey = currentMediaId || getVideoKey(item, index);

  const handleZoomChange = useCallback(
    (scale) => {
      if (isActive) {
        onZoomChange(scale);
      }
    },
    [isActive, onZoomChange]
  );

  useEffect(() => {
    let cancelled = false;
    lastSavedAtRef.current = 0;
    setSavedProgress(null);
    setResumeChoice(null);
    setProgressLoading(true);

    if (!item) {
      setProgressLoading(false);
      return undefined;
    }

    loadVideoProgress(currentUser, item, { token: authToken }).then((progress) => {
      if (cancelled) return;
      console.log("[FullScreenVideoScreen] Video resume progress loaded", {
        videoKey: resolvedVideoKey,
        hasProgress: Boolean(progress),
        positionSeconds: progress?.positionSeconds,
        durationSeconds: progress?.durationSeconds,
      });
      setSavedProgress(progress);
      setResumeChoice(progress ? null : 'beginning');
      setProgressLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [authToken, currentUser, item, resolvedVideoKey]);

  const handleProgress = useCallback(
    ({ currentTime, duration }) => {
      if (!isActive || !item) return;

      const progress = { currentTime, duration };
      lastProgressRef.current = progress;

      const now = Date.now();
      if (now - lastSavedAtRef.current < PROGRESS_SAVE_INTERVAL_MS) return;

      lastSavedAtRef.current = now;
      saveVideoProgress(
        currentUser,
        item,
        {
          positionSeconds: currentTime,
          durationSeconds: duration,
        },
        { token: authToken }
      );
    },
    [authToken, currentUser, isActive, item]
  );

  useEffect(() => {
    return () => {
      if (item && lastProgressRef.current && lastProgressRef.current.currentTime > 0) {
        saveVideoProgress(
          currentUser,
          item,
          {
            positionSeconds: lastProgressRef.current.currentTime,
            durationSeconds: lastProgressRef.current.duration,
          },
          { token: authToken }
        );
      }
    };
  }, [authToken, currentUser, item]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" && item && lastProgressRef.current && lastProgressRef.current.currentTime > 0) {
        saveVideoProgress(
          currentUser,
          item,
          {
            positionSeconds: lastProgressRef.current.currentTime,
            durationSeconds: lastProgressRef.current.duration,
          },
          { token: authToken }
        );
      }
    });

    return () => subscription.remove?.();
  }, [authToken, currentUser, item]);

  const handlePlaybackEnd = useCallback((progress = {}) => {
    if (item) {
      const currentTime = Number(progress.currentTime || 0);
      const duration = Number(progress.duration || 0);
      if (!duration || duration - currentTime > 2) return;
      clearVideoProgress(currentUser, item, { token: authToken });
    }
  }, [authToken, currentUser, item]);

  const handleContinueWatching = useCallback(() => {
    setResumeChoice('continue');
  }, []);

  const handlePlayFromBeginning = useCallback(() => {
    if (item) {
      clearVideoProgress(currentUser, item, { token: authToken });
    }
    setSavedProgress(null);
    setResumeChoice('beginning');
  }, [authToken, currentUser, item]);

  const showResumePrompt =
    Boolean(currentMediaId) &&
    Boolean(isActive && savedProgress && !resumeChoice && !progressLoading) &&
    shouldOfferResume(savedProgress, currentMediaId);
  const shouldPlay = Boolean(isActive && videoSource && resumeChoice && !progressLoading && isScreenFocused);
  const initialPositionSeconds =
    resumeChoice === 'continue' && shouldOfferResume(savedProgress, currentMediaId)
      ? savedProgress?.lastPosition ?? savedProgress?.positionSeconds ?? 0
      : 0;

  // If there's no video source, this page should be completely blank.
  // This prevents a lingering video surface from covering up an adjacent image page.
  if (!videoSource) {
    return null;
  }

  return (
    <View style={styles.page}>
      <ZoomableMedia
        style={styles.videoWrapper}
        resetKey={`${getVideoKey(item, index)}-${currentIndex}`}
        controls={false}
        panActivation="zoomed"
        onZoomChange={handleZoomChange}
      >
        {/* Mount VideoPlayer only for the currently visible page.
            Prevents off-screen decoder/texture resources from accumulating on Android. */}
        {isActive ? (
          <VideoPlayer
            key={`${videoSource.uri}-${resumeChoice || 'waiting'}-${isActive ? 'active' : 'inactive'}`}
            source={videoSource}
            style={styles.video}
            contentFit="contain"
            shouldPlay={shouldPlay}
            initialPositionSeconds={initialPositionSeconds}
            surfaceType="textureView"
            nativeControls={true}
            loop={false}
            onPlaybackProgress={handleProgress}
            onPlaybackEnd={handlePlaybackEnd}
          />
        ) : null}


        {progressLoading && isActive && videoSource ? (
          <View style={styles.resumeOverlay}>
            <ActivityIndicator size="large" color="#FFFFFF" />
            <Text style={styles.loadingText}>Preparing video...</Text>
          </View>
        ) : null}

        <ContinueWatchingModal
          visible={showResumePrompt}
          thumbnailSource={getVideoThumbnailSource(item, authToken)}
          title={item?.original_file_name || item?.stored_file_name || item?.title || "Video"}
          positionSeconds={savedProgress?.positionSeconds}
          durationSeconds={savedProgress?.durationSeconds}
          onContinue={handleContinueWatching}
          onStartOver={handlePlayFromBeginning}
          onClose={handlePlayFromBeginning}
        />
      </ZoomableMedia>
    </View>
  );
}

export default function FullScreenVideoScreen({ route, navigation }) {
  const { mediaItems = [], initialIndex = 0 } = route.params || {};
  const { canManageMedia, moveMediaToRecycleBin, authToken, currentUser, syncState } = useProfile();
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 80 }).current;
  const safeInitialIndex = Math.min(Math.max(initialIndex, 0), Math.max(mediaItems.length - 1, 0));
  const [currentIndex, setCurrentIndex] = useState(safeInitialIndex);
  const [isZoomed, setIsZoomed] = useState(false);

  const currentItem = (Array.isArray(syncState?.media?.items) && syncState.media.items[currentIndex]) || mediaItems[currentIndex] || null;
  const currentVideoSource = currentItem ? getVideoStreamSource(currentItem, authToken) : null;

  useEffect(() => {
    setIsZoomed(false);
  }, [currentIndex]);

  const handleVideoZoomChange = useCallback((scale) => {
    setIsZoomed(scale > 1);
  }, []);

  const handleMomentumScrollEnd = useCallback((event) => {
    const nextIndex = Math.round(event.nativeEvent.contentOffset.x / SCREEN_WIDTH);
    if (nextIndex >= 0 && nextIndex < mediaItems.length) {
      console.log("[SWIPE_END]", { index: nextIndex });
      console.log("[IMAGE_INDEX]", nextIndex);
      setCurrentIndex(nextIndex);
    }
  }, [mediaItems.length]);

  const handleViewableItemsChanged = useRef(({ viewableItems }) => {
    const visibleItem = viewableItems.find((viewableItem) => viewableItem.isViewable);
    if (visibleItem?.index !== null && visibleItem?.index !== undefined) {
      setCurrentIndex(visibleItem.index);
    }
  }).current;

  const renderVideoPage = useCallback(
    ({ item, index }) => (
      <VideoPage
        item={item}
        index={index}
        currentIndex={currentIndex}
        authToken={authToken}
        currentUser={currentUser}
        onZoomChange={handleVideoZoomChange}
      />
    ),
    [authToken, currentIndex, currentUser, handleVideoZoomChange]
  );

  const getItemLayout = useCallback(
    (_, index) => ({
      length: SCREEN_WIDTH,
      offset: SCREEN_WIDTH * index,
      index,
    }),
    []
  );

  const handleShare = async () => {
    try {
      await Share.share({
        url: currentVideoSource?.uri,
        message: `Check out this video: ${currentItem?.original_file_name || 'video'}`,
      });
    } catch {
      Alert.alert("Error", "Could not share video");
    }
  };

  const handleDelete = () => {
    Alert.alert("Delete Video", "Move this video to recycle bin?", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => {
          moveMediaToRecycleBin(currentItem);
          navigation.goBack();
      }}
    ]);
  };

  if (!currentItem) {
    return (
      <View style={[styles.container, { justifyContent: 'center' }]}>
        <ActivityIndicator size="large" color="#FFFFFF" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <SafeAreaView style={styles.topBar}>
        <View style={styles.headerContent}>
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.iconBtn}>
            <Ionicons name="arrow-back" size={24} color="#FFFFFF" />
          </TouchableOpacity>
          <View style={styles.titleContainer}>
            <Text style={styles.indexText}>{currentIndex + 1} of {mediaItems.length}</Text>
            <Text style={styles.dateText}>{new Date(currentItem.created_at || Date.now()).toLocaleDateString()}</Text>
          </View>
          <View style={styles.rightIconsContainer}>
            <TouchableOpacity style={styles.iconBtn}>
              <Ionicons name="heart-outline" size={22} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.iconBtn}>
              <Ionicons name="ellipsis-vertical" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>

      <View style={styles.mediaContainer}>
        <FlatList
          data={mediaItems}
          renderItem={renderVideoPage}
          keyExtractor={getVideoKey}
          horizontal
          pagingEnabled
          scrollEnabled={!isZoomed}
          initialScrollIndex={safeInitialIndex}
          getItemLayout={getItemLayout}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onScrollBeginDrag={() => console.log("[SWIPE_START]", { index: currentIndex })}
          onViewableItemsChanged={handleViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          removeClippedSubviews={false}
        />
      </View>

      <View style={styles.actionBar}>
        <ActionItem icon="create-outline" label="Edit" onPress={() => {}} color="#FFFFFF" />
        <ActionItem icon="share-outline" label="Share" onPress={handleShare} color="#FFFFFF" />
        {canManageMedia && (
          <ActionItem icon="trash-outline" label="Delete" onPress={handleDelete} color="#EF4444" />
        )}
      </View>
    </View>
  );
}

const ActionItem = ({ icon, label, onPress, color = "#4B5563" }) => (
  <TouchableOpacity style={styles.actionItem} onPress={onPress}>
    <Ionicons name={icon} size={22} color={color} />
    <Text style={[styles.actionLabel, { color }]}>{label}</Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  topBar: {
    backgroundColor: '#000000',
    zIndex: 10,
  },
  headerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    height: 56,
  },
  titleContainer: {
    alignItems: 'center',
  },
  indexText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  dateText: {
    fontSize: 11,
    color: '#9CA3AF',
  },
  rightIconsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  mediaContainer: {
    flex: 1,
    backgroundColor: '#000000',
  },
  page: {
    flex: 1,
    width: SCREEN_WIDTH,
  },
  videoWrapper: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  video: {
    width: SCREEN_WIDTH,
    height: '100%',
  },
  resumeOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.68)',
    padding: 24,
  },
  loadingText: {
    marginTop: 8,
    color: '#FFFFFF',
    fontSize: 14,
    textAlign: 'center',
  },
  actionBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#1F2937',
    backgroundColor: '#000000',
  },
  actionItem: {
    alignItems: 'center',
    gap: 4,
  },
  actionLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  iconBtn: {
    padding: 8,
  },
  emptyState: {
    marginHorizontal: 24,
    padding: 20,
    borderRadius: 18,
    alignItems: 'center',
  },
});
