import React, { useCallback, useEffect, useMemo, useRef, useState, useReducer } from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  InteractionManager,
  Platform,
  StyleSheet,
  Text,
  RefreshControl,
  Share as RNShare,
  TextInput,
  TouchableOpacity,
  View,
  Modal,
  useWindowDimensions,
  StatusBar,
} from "react-native";

import { FlashList } from "@shopify/flash-list";
// react-native-reanimated is not installed in this project.
// Replace reanimated usage with plain React Native components.
const Animated = { View: View };

import DateTimePicker from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import ThemedAvatar from "../../components/common/ThemedAvatar";
import AppHeader from "../../components/navigation/AppHeader";
import CachedImage from "../../components/media/CachedImage";
import FileViewer from "../../components/media/FileViewer";
import ImageViewer from "../../components/media/ImageViewer";
import PdfThumbnail from "../../components/media/PdfThumbnail";
import VideoThumbnail from "../../components/media/VideoThumbnail";
import {
  FadeInView,
  FileChip,
  ImageTile,
  MediaBadge,
  PlayButton,
  SearchFilterBar,
  getFileTone,
  formatDuration,
  getFriendlyTitle,
  getReadableSize,
  sharedStyles,
  softShadow,
  ui,
} from "../../components/media/MediaDesign";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { borderRadius, layout, spacing, typography } from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";
import { getImageThumbnailSource, getMediaSource, getMediaUri } from "../../utils/media";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getOrCreateVideoThumbnailUri } from "../../utils/videoThumbnails";
import { galleryService, GalleryThumbnailPipeline } from "../../services/gallery";

const GRID_COLUMNS = 3;
const GRID_GAP = 10;

const getItemFileName = (item) =>
  String(item?.original_file_name || item?.stored_file_name || item?.file_path || item?.path || item?.uri || "");

const getItemContentType = (item) =>
  String(item?.content_type || item?.mime_type || item?.mimeType || item?.type || "").toLowerCase();

const getFileExtension = (value) => {
  const match = String(value || "").split("?")[0].toLowerCase().match(/\.([^.\/]+)$/);
  return match ? match[1] : "";
};

const isPdfItem = (item) => {
  const fileName = getItemFileName(item);
  const contentType = getItemContentType(item);
  return contentType.includes("pdf") || getFileExtension(fileName || getMediaUri(item)) === "pdf";
};

const getNormalizedCategory = (item) => {
  return galleryService.getCategory(item);
};

const getMediaItemKey = (item, index, scope = "media") => {
  const stablePart =
    item?.id ??
    item?.file_path ??
    item?.previewUri ??
    item?.stored_file_name ??
    item?.original_file_name ??
    "item";

  return `${scope}-${stablePart}-${index}`;
};

const getMediaItemId = (item) =>
  item?.id ??
  item?.file_path ??
  item?.previewUri ??
  item?.stored_file_name ??
  item?.original_file_name;

const getMediaItemIdentity = (item) => {
  const uri = getMediaUri(item);
  const id = getMediaItemId(item);
  const fallback =
    item?.original_file_name ||
    item?.stored_file_name ||
    item?.file_path ||
    item?.uri ||
    item?.local_uri ||
    item?.localUri ||
    "unknown-media-item";

  return String(id || uri || fallback);
};

const getMediaChildId = (item) =>
  item?.child_id ??
  item?.childId ??
  item?.child_profile_id ??
  item?.childProfileId ??
  null;

const getMediaGroupKey = (group, index) => `group-${group.title}-${index}`;

const getItemDate = (item) => {
  const date = new Date(item?.created_at || item?.createdAt || Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

const getStartOfDay = (date) => {
  const nextDate = new Date(date);
  nextDate.setHours(0, 0, 0, 0);
  return nextDate;
};

const getEndOfDay = (date) => {
  const nextDate = new Date(date);
  nextDate.setHours(23, 59, 59, 999);
  return nextDate;
};

const isSameDay = (firstDate, secondDate) =>
  firstDate.getFullYear() === secondDate.getFullYear() &&
  firstDate.getMonth() === secondDate.getMonth() &&
  firstDate.getDate() === secondDate.getDate();

const formatGroupTitle = (date) => {
  const today = getStartOfDay(new Date());
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  if (isSameDay(date, today)) {
    return "Today";
  }

  if (isSameDay(date, yesterday)) {
    return "Yesterday";
  }

  return date.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
};

const formatMonthGroupTitle = (date) => {
  return date.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
};

const formatShortDate = (date) =>
  date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

// PHASE 7: Selection state reducer to prevent unnecessary re-renders
const selectionReducer = (state, action) => {
  switch (action.type) {
    case "ENTER_MODE":
      return { isMode: true, ids: new Set([action.id]) };
    case "EXIT_MODE":
      return { isMode: false, ids: new Set() };
    case "TOGGLE": {
      const next = new Set(state.ids);
      if (next.has(action.id)) {
        next.delete(action.id);
        if (next.size === 0) {
          return { isMode: false, ids: new Set() };
        }
      } else {
        next.add(action.id);
      }
      return { isMode: true, ids: next };
    }
    case "SELECT_ALL":
      return { isMode: true, ids: new Set(action.ids) };
    default:
      return state;
  }
};

// PHASE 7: Memoized Gallery Media Tile Component
const GalleryMediaTile = React.memo(
  ({
    mediaItem,
    imageIndex,
    isSelected,
    isSelectionMode,
    mediaTileSize,
    category,
    theme,
    onPress,
    onLongPress,
    isLastItem,
    itemKey,
    getAuthenticatedMediaSource,
    authToken,
  }) => {
    const fileName = mediaItem.original_file_name || mediaItem.stored_file_name || "Document";
    const mediaUri = getMediaUri(mediaItem);
    const isFile = category === "files";
    const isPdf = isFile && isPdfItem(mediaItem);

    return (
      <TouchableOpacity
        key={itemKey}
        activeOpacity={0.88}
        onPress={onPress}
        onLongPress={onLongPress}
        style={[
          isFile ? styles.fileCard : styles.mediaTile,
          {
            width: mediaTileSize,
            height: mediaTileSize,
            marginRight: isLastItem ? 0 : GRID_GAP,
            backgroundColor: theme.card,
            borderWidth: isSelected ? 3 : 0,
            borderColor: theme.primary,
            transform: [{ scale: isSelected ? 0.94 : 1 }],
          },
        ]}
      >
        {isFile ? (
          <>
            <View style={styles.cardPreview}>
              {isPdf ? (
                <PdfThumbnail uri={mediaUri} token={authToken} style={styles.mediaPreview} />
              ) : (
                <View
                  style={[
                    styles.iconLarge,
                    { backgroundColor: getFileTone(fileName, mediaItem.content_type).bg },
                  ]}
                >
                  <Ionicons
                    name={getFileTone(fileName, mediaItem.content_type).icon}
                    size={moderateScale(32)}
                    color={getFileTone(fileName, mediaItem.content_type).color}
                  />
                </View>
              )}
            </View>
            <View style={styles.cardInfo}>
              <Text style={[styles.fileName, { color: theme.text }]} numberOfLines={1}>
                {getFriendlyTitle(mediaItem, "File")}
              </Text>
              <Text style={[styles.fileMeta, { color: theme.subText }]} numberOfLines={1}>
                {getReadableSize(mediaItem)} • {formatShortDate(getItemDate(mediaItem))}
              </Text>
            </View>
          </>
        ) : (
          <View style={styles.mediaTileContent}>
            {category === "images" && mediaUri ? (
              <CachedImage
                source={getAuthenticatedMediaSource(mediaItem)}
                style={styles.mediaPreview}
              />
            ) : category === "videos" && mediaUri ? (
              <View style={styles.mediaPreview}>
                <VideoThumbnail item={mediaItem} style={styles.mediaPreview} small showDuration />
              </View>
            ) : (
              <View style={[styles.mediaPreview, styles.mediaFallback]}>
                <Ionicons
                  name={category === "images" ? "image-outline" : "videocam-off-outline"}
                  size={moderateScale(24)}
                  color={theme.subText}
                />
              </View>
            )}
            {category === "images" ? <MediaBadge icon="image-outline" /> : null}
            {isSelectionMode && (
              <View style={styles.selectionOverlay}>
                <View
                  style={[
                    styles.checkCircle,
                    isSelected && { backgroundColor: theme.primary, borderColor: theme.primary },
                  ]}
                >
                  {isSelected && <Ionicons name="checkmark" size={12} color="#fff" />}
                </View>
              </View>
            )}
          </View>
        )}
      </TouchableOpacity>
    );
  },
  (prevProps, nextProps) => {
    // PHASE 7: Custom memo comparison for performance
    return (
      prevProps.isSelected === nextProps.isSelected &&
      prevProps.isSelectionMode === nextProps.isSelectionMode &&
      prevProps.mediaItem === nextProps.mediaItem &&
      prevProps.mediaTileSize === nextProps.mediaTileSize &&
      prevProps.theme === nextProps.theme &&
      prevProps.authToken === nextProps.authToken
    );
  }
);

GalleryMediaTile.displayName = "GalleryMediaTile";

// PHASE 7: Memoized Highlights FlashList Component
const HighlightsList = React.memo(
  ({ highlightItems, theme, onViewerOpen, getAuthenticatedMediaSource }) => {
    const highlightKeyExtractor = useCallback(
      (item, index) => getMediaItemKey(item, index, "highlight"),
      []
    );

    const highlightRender = useCallback(
      ({ item }) => (
        <ImageTile
          uri={getMediaUri(item)}
          source={getAuthenticatedMediaSource(item)}
          style={styles.highlightCard}
          onPress={() => onViewerOpen(item)}
          title={getFriendlyTitle(item, "Garden Play")}
          meta={formatShortDate(getItemDate(item)).replace(",", "")}
        />
      ),
      [onViewerOpen, getAuthenticatedMediaSource]
    );

    if (!highlightItems.length) return null;

    return (
      <>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <Ionicons name="sparkles" size={13} color={theme.primary} />
            <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Highlights</Text>
          </View>
        </View>
        <FlashList
          data={highlightItems}
          horizontal
          showsHorizontalScrollIndicator={false}
          keyExtractor={highlightKeyExtractor}
          contentContainerStyle={styles.highlightsContent}
          estimatedItemSize={96}
          renderItem={highlightRender}
        />
      </>
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.highlightItems.length === nextProps.highlightItems.length &&
      prevProps.theme === nextProps.theme
    );
  }
);

HighlightsList.displayName = "HighlightsList";

export default function GalleryScreen({ navigation, onOpenMenu }) {
  const {
    viewerProfile,
    mediaItems,
    selectedChildId,
    selectedChild,
    canManageMedia,
    isChildAccount,
    authToken,
    moveMediaToRecycleBin,
    syncState,
    requestGlobalRefresh,
  } = useProfile();
  const insets = useSafeAreaInsets();
  const filteredItemsRef = useRef([]);

  // PHASE 7: Use useReducer for selection state to avoid Set object recreation
  const [selectionState, dispatchSelection] = useReducer(selectionReducer, {
    isMode: false,
    ids: new Set(),
  });

  // PHASE 7: Stable callbacks that don't depend on selectionState Set
  const exitSelectionMode = useCallback(() => {
    dispatchSelection({ type: "EXIT_MODE" });
  }, []);

  const enterSelectionMode = useCallback((id) => {
    dispatchSelection({ type: "ENTER_MODE", id });
  }, []);

  const toggleSelection = useCallback((id) => {
    dispatchSelection({ type: "TOGGLE", id });
  }, []);

  const selectAll = useCallback(
    (allIds) => {
      dispatchSelection({ type: "SELECT_ALL", ids: allIds });
    },
    []
  );

  const onItemsChanged = useCallback(({ viewableItems }) => {
    if (!viewableItems || viewableItems.length === 0) return;

    const lastItem = viewableItems[viewableItems.length - 1];
    const prefetchIndex = (lastItem.index ?? 0) + 1;
    const itemsToPrefetch = filteredItemsRef.current.slice(prefetchIndex, prefetchIndex + 4);

    if (itemsToPrefetch.length === 0) return;

    const mediaItems = itemsToPrefetch
      .flatMap((item) => (item.items ? item.items.map((i) => i.mediaItem) : item))
      .filter(Boolean);

    GalleryThumbnailPipeline.prefetchThumbnails(mediaItems, ["image", "video"], {
      token: authToken,
      allowRemoteDownload: false,
    }).catch(() => {});
  }, [authToken]);

  const { theme } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const [searchQuery, setSearchQuery] = useState("");
  const [filterVisible, setFilterVisible] = useState(false);
  const [datePickerTarget, setDatePickerTarget] = useState(null);
  const [startDate, setStartDate] = useState(null);
  const [endDate, setEndDate] = useState(null);
  const [isGridView, setIsGridView] = useState(true);
  const [mediaType, setMediaType] = useState("all");
  const [isDateReversed, setIsDateReversed] = useState(false);
  const [viewerVisible, setViewerVisible] = useState(false);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [selectedFile, setSelectedFile] = useState(null);
  const [isMediaLoading, setIsMediaLoading] = useState(false);
  const [mediaLoadError, setMediaLoadError] = useState("");
  const [sceneReady, setSceneReady] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await requestGlobalRefresh({ reason: "manual_refresh" });
    } finally {
      setIsRefreshing(false);
    }
  }, [requestGlobalRefresh]);

  const loadMoreMedia = useCallback(async () => {
    if (isLoadingMore) return;
    setIsLoadingMore(true);
    setTimeout(() => setIsLoadingMore(false), 1500);
  }, [isLoadingMore]);

  useEffect(() => {
    setSceneReady(false);
    const task = InteractionManager.runAfterInteractions(() => {
      setSceneReady(true);
    });

    return () => task.cancel();
  }, []);

  const scopedMediaItems = useMemo(() => {
    const sourceMediaItems = sceneReady
      ? Array.isArray(syncState?.media?.items)
        ? syncState.media.items
        : mediaItems
      : [];

    if (!isChildAccount || !selectedChildId) {
      return sourceMediaItems;
    }

    return sourceMediaItems.filter((item) => {
      const itemChildId = getMediaChildId(item);
      return itemChildId !== null && String(itemChildId) === String(selectedChildId);
    });
  }, [isChildAccount, mediaItems, sceneReady, selectedChildId, syncState]);

  const filteredMediaItems = useMemo(() => {
    return galleryService.buildGallery(scopedMediaItems, {
      type: mediaType,
      searchQuery,
      startDate: startDate ? getStartOfDay(startDate) : null,
      endDate: endDate ? getEndOfDay(endDate) : null,
      reversed: isDateReversed,
    });
  }, [endDate, mediaType, scopedMediaItems, searchQuery, startDate, isDateReversed]);

  useEffect(() => {
    filteredItemsRef.current = filteredMediaItems;
  }, [filteredMediaItems]);

  // PHASE 7: Memoize highlightItems separately to prevent dependency cascade
  const highlightItems = useMemo(() => {
    return filteredMediaItems
      .filter((item) => getNormalizedCategory(item) === "images")
      .slice(0, 8);
  }, [filteredMediaItems]);

  // PHASE 7: Memoize imageItems separately
  const imageItems = useMemo(() => {
    return filteredMediaItems.filter((item) => getNormalizedCategory(item) === "images");
  }, [filteredMediaItems]);

  const galleryViewerItems = useMemo(() => {
    return filteredMediaItems.filter((item) => {
      const category = getNormalizedCategory(item);
      return category === "images" || category === "videos";
    });
  }, [filteredMediaItems]);

  const imageItemIndexMap = useMemo(() => {
    const refMap = new Map();
    const identityMap = new Map();

    imageItems.forEach((item, index) => {
      refMap.set(item, index);
      const key = getMediaItemIdentity(item);
      if (!identityMap.has(key)) {
        identityMap.set(key, index);
      }
    });

    return { refMap, identityMap };
  }, [imageItems]);

  const getAuthenticatedMediaSource = useCallback(
    (item) => {
      const category = getNormalizedCategory(item);
      if (category === "images") {
        return getImageThumbnailSource(item, authToken);
      }

      return getMediaSource(item, authToken);
    },
    [authToken]
  );

  const getGalleryFileUri = useCallback((item) => getMediaUri(item), []);
  const getGalleryFileTitle = useCallback(
    (item) => item?.original_file_name || item?.stored_file_name || "Document",
    []
  );

  const mediaTileSize = useMemo(
    () =>
      (windowWidth - layout.screenPadding * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
    [windowWidth]
  );

  const groupedMedia = useMemo(() => {
    const groups = {};

    filteredMediaItems.forEach((item) => {
      const itemDate = getItemDate(item);
      const key = formatMonthGroupTitle(itemDate);

      if (!groups[key]) {
        groups[key] = {
          date: new Date(itemDate.getFullYear(), itemDate.getMonth(), 1),
          items: [],
        };
      }
      groups[key].items.push(item);
    });

    const grouped = Object.entries(groups).map(([key, group]) => {
      const items = [...group.items].sort((firstItem, secondItem) =>
        isDateReversed
          ? getItemDate(firstItem) - getItemDate(secondItem)
          : getItemDate(secondItem) - getItemDate(firstItem)
      );

      return {
        title: key,
        date: group.date,
        items,
      };
    });

    const result = grouped.sort((firstGroup, secondGroup) =>
      isDateReversed
        ? firstGroup.date - secondGroup.date
        : secondGroup.date - firstGroup.date
    );
    return result;
  }, [filteredMediaItems, isDateReversed]);

  const galleryListItems = useMemo(() => {
    const items = [];

    groupedMedia.forEach((group) => {
      items.push({
        type: "header",
        key: `group-header-${group.title}`,
        title: group.title,
        date: group.date,
        count: group.items.length,
      });

      for (let rowIndex = 0; rowIndex < group.items.length; rowIndex += GRID_COLUMNS) {
        const rowItems = group.items
          .slice(rowIndex, rowIndex + GRID_COLUMNS)
          .map((mediaItem) => ({
            mediaItem,
            imageIndex:
              getNormalizedCategory(mediaItem) === "images"
                ? imageItemIndexMap.identityMap.get(getMediaItemIdentity(mediaItem))
                : undefined,
          }));

        items.push({
          type: "mediaRow",
          key: `group-row-${group.title}-${rowIndex}`,
          items: rowItems,
        });
      }
    });

    return items;
  }, [groupedMedia, imageItemIndexMap.identityMap]);

  const openViewer = useCallback(
    (item) => {
      const targetIdentity = getMediaItemIdentity(item);
      const targetUri = getMediaUri(item);
      const index = galleryViewerItems.findIndex((currentItem) => {
        if (currentItem === item) {
          return true;
        }

        if (getMediaItemIdentity(currentItem) === targetIdentity) {
          return true;
        }

        try {
          return targetUri && getMediaUri(currentItem) === targetUri;
        } catch {
          return false;
        }
      });

      setViewerIndex(index >= 0 ? index : 0);
      setViewerVisible(true);
    },
    [galleryViewerItems]
  );

  const handleMediaPress = useCallback(
    (item, selectedIndex) => {
      const category = getNormalizedCategory(item);
      if (category === "images" || category === "videos") {
        openViewer(item);
      } else {
        setSelectedFile(item);
      }
    },
    [openViewer]
  );

  // PHASE 7: Optimized render callback with minimal dependency coupling
  const renderGalleryItem = useCallback(
    ({ item }) => {
      if (item.type === "header") {
        return (
          <FadeInView style={styles.group} delay={0}>
            <View style={styles.groupHeader}>
              <View style={styles.groupTitleWrap}>
                <Ionicons name="calendar-outline" size={13} color={theme.primary} />
                <Text style={[styles.groupTitle, { color: theme.text }]}>{item.title}</Text>
              </View>
              <Ionicons name="chevron-down" size={16} color={theme.primary} />
            </View>
          </FadeInView>
        );
      }

      return (
        <View style={[styles.gridRow, { marginBottom: GRID_GAP }]}>
          {item.items.map(({ mediaItem, imageIndex }, index) => {
            const isLastItem = index === item.items.length - 1;
            const category = getNormalizedCategory(mediaItem);
            const itemId = getMediaItemIdentity(mediaItem);
            const isSelected = selectionState.ids.has(itemId);

            return (
              <GalleryMediaTile
                key={getMediaItemKey(mediaItem, imageIndex ?? index, item.key)}
                mediaItem={mediaItem}
                imageIndex={imageIndex}
                isSelected={isSelected}
                isSelectionMode={selectionState.isMode}
                mediaTileSize={mediaTileSize}
                category={category}
                theme={theme}
                onPress={() => {
                  if (selectionState.isMode) {
                    toggleSelection(itemId);
                  } else {
                    handleMediaPress(mediaItem, imageIndex);
                  }
                }}
                onLongPress={() => {
                  if (!selectionState.isMode) {
                    enterSelectionMode(itemId);
                  }
                }}
                isLastItem={isLastItem}
                itemKey={getMediaItemKey(mediaItem, imageIndex ?? index, item.key)}
                getAuthenticatedMediaSource={getAuthenticatedMediaSource}
                authToken={authToken}
              />
            );
          })}
        </View>
      );
    },
    [
      theme,
      selectionState,
      mediaTileSize,
      handleMediaPress,
      toggleSelection,
      enterSelectionMode,
      getAuthenticatedMediaSource,
      authToken,
    ]
  );

  const getGalleryListKey = useCallback((item) => item.key, []);

  const hasActiveFilters = Boolean(startDate || endDate || !isGridView || isDateReversed);

  // PHASE 7: Fix memory leak - don't update ref on every render
  const requestGlobalRefreshRef = useRef(requestGlobalRefresh);
  const loadedChildMediaRef = useRef(null);

  useEffect(() => {
    requestGlobalRefreshRef.current = requestGlobalRefresh;
  }, [requestGlobalRefresh]);

  // PHASE 7: Proper cleanup for focus effect
  useFocusEffect(
    useCallback(() => {
      const activeChildId = isChildAccount ? selectedChildId : null;
      if (loadedChildMediaRef.current === activeChildId) {
        return;
      }

      loadedChildMediaRef.current = activeChildId;
      let isActive = true;

      const hydrateMedia = () =>
        InteractionManager.runAfterInteractions(async () => {
          if (!isActive) {
            return;
          }

          setIsMediaLoading(true);
          setMediaLoadError("");

          try {
            await requestGlobalRefreshRef.current({ reason: "screen_focus" });
          } catch (error) {
            if (isActive) {
              setMediaLoadError(error.message || "Unable to load media right now.");
            }
          } finally {
            if (isActive) {
              setIsMediaLoading(false);
            }
          }
        });

      const task = hydrateMedia();

      return () => {
        isActive = false;
        loadedChildMediaRef.current = null;
        task?.cancel?.();
      };
    }, [isChildAccount, selectedChildId])
  );

  const handleDateChange = (_, selectedDate) => {
    if (Platform.OS === "android") {
      setDatePickerTarget(null);
    }

    if (!selectedDate || !datePickerTarget) {
      return;
    }

    if (datePickerTarget === "start") {
      setStartDate(selectedDate);
      if (endDate && selectedDate > endDate) {
        setEndDate(selectedDate);
      }
    } else {
      setEndDate(selectedDate);
      if (startDate && selectedDate < startDate) {
        setStartDate(selectedDate);
      }
    }
  };

  const clearFilters = useCallback(() => {
    setStartDate(null);
    setEndDate(null);
    setDatePickerTarget(null);
    setIsDateReversed(false);
    setMediaType("all");
  }, []);

  const handleBatchDelete = useCallback(() => {
    const itemsToDelete = filteredMediaItems.filter((item) =>
      selectionState.ids.has(getMediaItemIdentity(item))
    );

    Alert.alert(
      "Delete Multiple",
      `Move ${selectionState.ids.size} items to Recycle Bin?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            for (const item of itemsToDelete) {
              await moveMediaToRecycleBin(item);
            }
            exitSelectionMode();
          },
        },
      ]
    );
  }, [filteredMediaItems, selectionState.ids, moveMediaToRecycleBin, exitSelectionMode]);

  const handleBatchShare = useCallback(async () => {
    const itemsToShare = filteredMediaItems.filter((item) =>
      selectionState.ids.has(getMediaItemIdentity(item))
    );
    const uris = itemsToShare.map((item) => getMediaUri(item)).filter(Boolean);

    try {
      await RNShare.share({
        message: `Sharing ${uris.length} files from Family Media Hub`,
        url: Platform.OS === "ios" ? uris[0] : uris.join("\n"),
      });
    } catch (error) {
      Alert.alert("Error", "Could not share items.");
    }
  }, [filteredMediaItems, selectionState.ids]);

  useFocusEffect(
    useCallback(() => {
      const backSubscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (viewerVisible) {
          setViewerVisible(false);
          return true;
        }

        Alert.alert("Exit App", "Are you sure you want to exit Family Media Hub?", [
          { text: "Cancel", style: "cancel", onPress: () => {} },
          { text: "Exit", onPress: () => BackHandler.exitApp() },
        ]);
        return true;
      });

      return () => backSubscription.remove();
    }, [viewerVisible])
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <StatusBar barStyle={theme.dark ? "light-content" : "dark-content"} />
      {selectionState.isMode ? (
        <View style={[styles.selectionHeader, { backgroundColor: theme.card, paddingTop: insets.top }]}>
          <TouchableOpacity onPress={exitSelectionMode} style={styles.headerIcon}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.selectionCountText, { color: theme.text }]}>
            {selectionState.ids.size} Selected
          </Text>
          <TouchableOpacity
            onPress={() => {
              const allIds = filteredMediaItems.map((item) => getMediaItemIdentity(item));
              selectAll(allIds);
            }}
            style={styles.headerIcon}
          >
            <Ionicons name="checkmark-done" size={22} color={theme.primary} />
          </TouchableOpacity>
        </View>
      ) : (
        <AppHeader
          title="Family Media Hub"
          onMenuPress={onOpenMenu}
          onProfilePress={() => navigation.navigate("Profile")}
          avatarUri={viewerProfile.image}
          avatarName={viewerProfile.name}
        />
      )}

      <FlashList
        data={galleryListItems}
        keyExtractor={getGalleryListKey}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={7}
        estimatedItemSize={180}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={onRefresh}
            colors={[theme.primary]}
            tintColor={theme.primary}
          />
        }
        removeClippedSubviews
        onViewableItemsChanged={onItemsChanged}
        onEndReached={loadMoreMedia}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          isLoadingMore ? <ActivityIndicator style={{ margin: 20 }} color={theme.primary} /> : null
        }
        ListHeaderComponent={
          <>
            <SearchFilterBar
              value={searchQuery}
              onChangeText={setSearchQuery}
              onClear={() => setSearchQuery("")}
              onFilterPress={() => setFilterVisible(true)}
              active={hasActiveFilters}
            />

            <HighlightsList
              highlightItems={highlightItems}
              theme={theme}
              onViewerOpen={openViewer}
              getAuthenticatedMediaSource={getAuthenticatedMediaSource}
            />
          </>
        }
        renderItem={renderGalleryItem}
        ListEmptyComponent={
          !sceneReady || isMediaLoading ? (
            <View style={[styles.emptyState, { backgroundColor: theme.card }]}>
              <ActivityIndicator size="large" color={theme.primary} />
              <Text style={[styles.emptyTitle, { color: theme.text }]}>Loading your media</Text>
              <Text style={[styles.emptySubtitle, { color: theme.subText }]}>
                Bringing in your latest family photos, videos, and files.
              </Text>
            </View>
          ) : (
            <View style={[styles.emptyState, { backgroundColor: theme.card }]}>
              <Ionicons
                name={mediaLoadError ? "alert-circle-outline" : "cloud-upload-outline"}
                size={40}
                color={theme.primary}
              />
              <Text style={[styles.emptyTitle, { color: theme.text }]}>
                {mediaLoadError ? "Unable to load media" : "No uploaded media yet"}
              </Text>
              <Text style={[styles.emptySubtitle, { color: theme.subText }]}>
                {mediaLoadError || "Use the Backup tab to upload your first image or video."}
              </Text>
            </View>
          )
        }
      />

      <ImageViewer
        mediaItems={galleryViewerItems}
        initialIndex={viewerIndex}
        sourceType="gallery"
        visible={viewerVisible}
        onClose={() => setViewerVisible(false)}
        onDelete={canManageMedia ? moveMediaToRecycleBin : null}
        getImageUri={getMediaUri}
        getImageSource={getAuthenticatedMediaSource}
        getImageTitle={(item) => item?.original_file_name || item?.stored_file_name || "Image"}
      />

      <FileViewer
        file={selectedFile}
        visible={Boolean(selectedFile)}
        onClose={() => setSelectedFile(null)}
        onDelete={canManageMedia ? moveMediaToRecycleBin : null}
        getFileUri={getGalleryFileUri}
        getFileTitle={getGalleryFileTitle}
      />

      {selectionState.isMode && (
        <View style={[styles.selectionActionBar, softShadow]}>
          <TouchableOpacity style={styles.actionItem} onPress={handleBatchShare}>
            <Ionicons name="share-social-outline" size={22} color="#fff" />
            <Text style={styles.actionText}>Share</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionItem} onPress={handleBatchDelete}>
            <Ionicons name="trash-outline" size={22} color="#FCA5A5" />
            <Text style={[styles.actionText, { color: "#FCA5A5" }]}>Delete</Text>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={filterVisible} transparent animationType="fade" onRequestClose={() => setFilterVisible(false)}>
        <View style={styles.filterOverlay}>
          <TouchableOpacity
            style={styles.filterScrim}
            activeOpacity={1}
            onPress={() => setFilterVisible(false)}
          />
          <View style={[styles.filterPanel, { backgroundColor: theme.surface }]}>
            <View style={styles.filterHeader}>
              <Text style={[styles.filterTitle, { color: theme.text }]}>Filters</Text>
              <TouchableOpacity
                onPress={() => setFilterVisible(false)}
                style={styles.iconButton}
              >
                <Ionicons name="close" size={22} color={theme.text} />
              </TouchableOpacity>
            </View>

            <Text style={[styles.filterLabel, { color: theme.subText }]}>Date range</Text>
            <View style={styles.dateRangeRow}>
              <TouchableOpacity
                style={[
                  styles.dateButton,
                  { backgroundColor: theme.card, borderColor: theme.border },
                ]}
                onPress={() => setDatePickerTarget("start")}
              >
                <Ionicons name="calendar-outline" size={17} color={theme.primary} />
                <Text style={[styles.dateButtonText, { color: theme.text }]} numberOfLines={1}>
                  {startDate ? formatShortDate(startDate) : "Start date"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.dateButton,
                  { backgroundColor: theme.card, borderColor: theme.border },
                ]}
                onPress={() => setDatePickerTarget("end")}
              >
                <Ionicons name="calendar" size={17} color={theme.primary} />
                <Text style={[styles.dateButtonText, { color: theme.text }]} numberOfLines={1}>
                  {endDate ? formatShortDate(endDate) : "End date"}
                </Text>
              </TouchableOpacity>
            </View>

            {datePickerTarget ? (
              <DateTimePicker
                value={
                  datePickerTarget === "start"
                    ? startDate || new Date()
                    : endDate || startDate || new Date()
                }
                mode="date"
                display="default"
                onChange={handleDateChange}
              />
            ) : null}

            <Text style={[styles.filterLabel, { color: theme.subText }]}>Media Type</Text>
            <View style={[styles.segmentedControl, { backgroundColor: theme.card }]}>
              {["all", "images", "videos", "files"].map((type) => (
                <TouchableOpacity
                  key={type}
                  style={[
                    styles.segmentButton,
                    mediaType === type && { backgroundColor: theme.primary },
                  ]}
                  onPress={() => setMediaType(type)}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      {
                        color: mediaType === type ? theme.buttonText : theme.subText,
                        textTransform: "capitalize",
                      },
                    ]}
                  >
                    {type}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.filterLabel, { color: theme.subText }]}>Sort Order</Text>
            <View style={[styles.segmentedControl, { backgroundColor: theme.card }]}>
              <TouchableOpacity
                style={[
                  styles.segmentButton,
                  !isDateReversed && { backgroundColor: theme.primary },
                ]}
                onPress={() => setIsDateReversed(false)}
              >
                <Ionicons
                  name="arrow-down"
                  size={16}
                  color={!isDateReversed ? theme.buttonText : theme.subText}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: !isDateReversed ? theme.buttonText : theme.subText,
                    },
                  ]}
                >
                  Newest
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.segmentButton,
                  isDateReversed && { backgroundColor: theme.primary },
                ]}
                onPress={() => setIsDateReversed(true)}
              >
                <Ionicons
                  name="arrow-up"
                  size={16}
                  color={isDateReversed ? theme.buttonText : theme.subText}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: isDateReversed ? theme.buttonText : theme.subText,
                    },
                  ]}
                >
                  Oldest
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.filterLabel, { color: theme.subText }]}>View</Text>
            <View style={[styles.segmentedControl, { backgroundColor: theme.card }]}>
              <TouchableOpacity
                style={[
                  styles.segmentButton,
                  !isGridView && { backgroundColor: theme.primary },
                ]}
                onPress={() => setIsGridView(false)}
              >
                <Ionicons
                  name="list"
                  size={18}
                  color={!isGridView ? theme.buttonText : theme.subText}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: !isGridView ? theme.buttonText : theme.subText,
                    },
                  ]}
                >
                  List
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.segmentButton,
                  isGridView && { backgroundColor: theme.primary },
                ]}
                onPress={() => setIsGridView(true)}
              >
                <Ionicons
                  name="grid"
                  size={18}
                  color={isGridView ? theme.buttonText : theme.subText}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: isGridView ? theme.buttonText : theme.subText,
                    },
                  ]}
                >
                  Grid
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.filterActions}>
              <TouchableOpacity
                style={[styles.clearButton, { borderColor: theme.border }]}
                onPress={clearFilters}
              >
                <Text style={[styles.clearButtonText, { color: theme.text }]}>Clear all</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.applyButton, { backgroundColor: theme.primary }]}
                onPress={() => setFilterVisible(false)}
              >
                <Text style={[styles.applyButtonText, { color: theme.buttonText }]}>Apply</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// PLACEHOLDER: Copy all styles from original file below...
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: ui.bg,
  },
  scrollContent: {
    paddingBottom: 132,
  },
  highlightsContent: {
    paddingHorizontal: layout.screenPadding,
    paddingBottom: spacing.xs,
  },
  sectionHeader: {
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
    marginHorizontal: layout.screenPadding,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  sectionTitle: {
    fontSize: typography.label,
    fontWeight: "800",
    color: "#111827",
  },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  group: {
    marginBottom: spacing.md,
  },
  groupHeader: {
    marginHorizontal: layout.screenPadding,
    marginBottom: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  groupTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  groupTitle: {
    color: ui.ink,
    fontSize: typography.label,
    fontWeight: "800",
  },
  gridRow: {
    flexDirection: "row",
    justifyContent: "flex-start",
    paddingHorizontal: layout.screenPadding,
  },
  mediaTile: {
    borderRadius: borderRadius.sm,
    overflow: "hidden",
    backgroundColor: "#E9E7F5",
  },
  fileCard: {
    borderRadius: moderateScale(12),
    overflow: "hidden",
    ...softShadow,
  },
  cardPreview: {
    flex: 1,
    backgroundColor: "#F9FAFB",
    justifyContent: "center",
    alignItems: "center",
  },
  cardInfo: {
    padding: moderateScale(6),
  },
  fileName: {
    fontSize: moderateScale(10),
    fontWeight: "700",
  },
  fileMeta: {
    marginTop: 2,
    fontSize: moderateScale(8),
    fontWeight: "500",
  },
  iconLarge: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  mediaPreview: {
    width: "100%",
    height: "100%",
  },
  mediaFallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#DBEAFE",
  },
  mediaTileContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "stretch",
  },
  selectionOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-start",
    alignItems: "flex-start",
    padding: spacing.xs,
  },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "rgba(0,0,0,0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  highlightCard: {
    width: moderateScale(72),
    height: moderateScale(72),
    marginRight: spacing.sm,
    borderRadius: borderRadius.md,
  },
  emptyState: {
    backgroundColor: "#fff",
    marginHorizontal: layout.screenPadding,
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    alignItems: "center",
    marginTop: spacing.sm,
  },
  emptyTitle: {
    marginTop: spacing.sm,
    fontWeight: "700",
    fontSize: typography.title,
    color: "#111827",
  },
  emptySubtitle: {
    marginTop: spacing.sm,
    color: "#6B7280",
    textAlign: "center",
    lineHeight: typography.body * 1.25,
  },
  selectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: layout.screenPadding,
    paddingBottom: spacing.sm,
  },
  selectionCountText: {
    fontSize: typography.label,
    fontWeight: "800",
  },
  headerIcon: {
    width: moderateScale(44),
    height: moderateScale(44),
    alignItems: "center",
    justifyContent: "center",
  },
  selectionActionBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#000",
    flexDirection: "row",
    justifyContent: "space-around",
    paddingVertical: spacing.md,
    paddingBottom: spacing.lg,
  },
  actionItem: {
    alignItems: "center",
    gap: spacing.xs,
  },
  actionText: {
    color: "#fff",
    fontSize: typography.caption,
    fontWeight: "600",
  },
  filterOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  filterScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "transparent",
  },
  filterPanel: {
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    shadowColor: "#111827",
    shadowOpacity: 0.14,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: -8 },
    elevation: 18,
  },
  filterHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.lg,
  },
  filterTitle: {
    fontSize: typography.title,
    fontWeight: "800",
  },
  iconButton: {
    width: moderateScale(36),
    height: moderateScale(36),
    alignItems: "center",
    justifyContent: "center",
  },
  filterLabel: {
    marginBottom: spacing.xs,
    fontSize: typography.caption,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  dateRangeRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  dateButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    gap: spacing.xs,
  },
  dateButtonText: {
    flex: 1,
    fontSize: typography.body,
  },
  segmentedControl: {
    flexDirection: "row",
    borderRadius: borderRadius.md,
    padding: 4,
    marginBottom: spacing.lg,
    gap: 4,
  },
  segmentButton: {
    flex: 1,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.xs,
  },
  segmentText: {
    fontSize: typography.body,
    fontWeight: "600",
  },
  filterActions: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  clearButton: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    alignItems: "center",
  },
  clearButtonText: {
    fontSize: typography.body,
    fontWeight: "700",
  },
  applyButton: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.md,
    alignItems: "center",
  },
  applyButtonText: {
    fontSize: typography.body,
    fontWeight: "700",
  },
});
