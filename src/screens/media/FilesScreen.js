import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  InteractionManager,
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Share as RNShare,
  Share,
  StyleSheet,
  RefreshControl,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import VideoThumbnail from "../../components/media/VideoThumbnail";
import CachedImage from "../../components/media/CachedImage";
import { FlashList } from "@shopify/flash-list";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import ThemedAvatar from "../../components/common/ThemedAvatar";
import FileViewer from "../../components/media/FileViewer";
import ImageViewer from "../../components/media/ImageViewer";
import MediaViewer from "../../components/media/MediaViewer";
import PdfThumbnail from "../../components/media/PdfThumbnail";
import AppHeader from "../../components/navigation/AppHeader";
import {
  SearchFilterBar,
  getFileTone,
  getFriendlyTitle,
  getReadableSize,
  softShadow,
  ui,
} from "../../components/media/MediaDesign";
import { moderateScale } from "../../theme/responsive";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { resolveMediaUri } from "../../services/api";
import { SCREEN_HORIZONTAL_PADDING } from "../../theme/spacing";
import { getMediaSource } from "../../utils/media";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getOrCreateVideoThumbnailUri } from "../../utils/videoThumbnails";
import { galleryService } from "../../services/gallery";
import { mediaTypeResolver } from "../../services/media";

const getFileItemKey = (item, index) => {
  const stablePart =
    item?.id ??
    item?.file_path ??
    item?.previewUri ??
    item?.stored_file_name ??
    item?.original_file_name ??
    "file";

  return `file-${stablePart}-${index}`;
};

const firstValue = (...values) => values.find((value) => Boolean(value));

const getFileExtension = (value) => {
  const stringValue = String(value || "").split("?")[0].toLowerCase();
  const match = stringValue.match(/\.([^.\/]+)$/);
  return match ? match[1] : "";
};

const getContentType = (item) =>
  String(item?.content_type || item?.mime_type || item?.mimeType || item?.type || "").toLowerCase();

const isMediaCategory = (category) =>
  typeof category === "string" && /(image|images|video|videos)/i.test(category);

const isImageExtension = (value) => {
  const extension = getFileExtension(value);
  return ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"].includes(extension);
};

const isVideoExtension = (value) => {
  const extension = getFileExtension(value);
  return ["mp4", "mov", "avi", "mkv", "webm", "3gp", "m4v"].includes(extension);
};

const isSvgFile = (item) => {
  const contentType = getContentType(item);
  const fileName = String(
    item?.original_file_name || item?.stored_file_name || item?.file_path || item?.path || item?.uri || ""
  );
  return contentType === "image/svg+xml" || getFileExtension(fileName) === "svg";
};

const getFileUri = (item) => {
  const serverPath = firstValue(
    item?.file_url,
    item?.fileUrl,
    item?.file_uri,
    item?.fileUri,
    item?.url,
    item?.download_url,
    item?.downloadUrl,
    item?.file_path,
    item?.path,
    item?.preview_url,
    item?.previewUrl,
    item?.preview_uri
  );

  return serverPath
    ? resolveMediaUri(serverPath)
    : firstValue(
        item?.previewUri,
        item?.preview_url,
        item?.previewUrl,
        item?.uri,
        item?.local_uri,
        item?.localUri,
        item?.file_path,
        item?.path
      ) || null;
};

const getFileOpenCategory = (item) => {
  const fileName = String(item?.original_file_name || item?.stored_file_name || item?.file_path || item?.path || "");
  const contentType = getContentType(item);
  const extension = getFileExtension(fileName || getFileUri(item));

  if (isSvgFile(item)) return "external";
  if (contentType.startsWith("image/") || isImageExtension(fileName)) return "image";
  if (contentType.startsWith("video/") || isVideoExtension(fileName)) return "video";
  if (extension === "pdf" || contentType.includes("pdf")) return "pdf";
  if (extension === "txt" || contentType.includes("text/plain")) return "txt";
  if (["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(extension)) return "office";
  return "external";
};

const getMediaChildId = (item) =>
  item?.child_id ??
  item?.childId ??
  item?.child_profile_id ??
  item?.childProfileId ??
  null;

const isFileUpload = (item) => {
  const contentType = getContentType(item);
  const fileName = String(
    item?.original_file_name || item?.stored_file_name || item?.file_path || item?.path || item?.uri || ""
  );

  return mediaTypeResolver.resolve({ ...item, name: fileName, mimeType: contentType }) === "file";
};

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

const formatShortDate = (date) =>
  date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

export default function FilesScreen({ navigation, onOpenMenu }) {
  const {
    viewerProfile,
    mediaItems = [],
    selectedChildId,
    canManageMedia,
    isChildAccount,
    authToken,
    currentUser,
    moveMediaToRecycleBin,
    syncState,
    requestGlobalRefresh,
  } = useProfile();

  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const [searchQuery, setSearchQuery] = useState("");
  const [isGridView, setIsGridView] = useState(true);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [filterVisible, setFilterVisible] = useState(false);
  const [datePickerTarget, setDatePickerTarget] = useState(null);
  const [startDate, setStartDate] = useState(null);
  const [endDate, setEndDate] = useState(null);
  const [isDateReversed, setIsDateReversed] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedImageFile, setSelectedImageFile] = useState(null);
  const [selectedVideoFile, setSelectedVideoFile] = useState(null);
  const [viewerVisible, setViewerVisible] = useState(false);
  const [selectedVideoThumbnailUri, setSelectedVideoThumbnailUri] = useState(null);
  const [sceneReady, setSceneReady] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const loadMoreFiles = useCallback(async () => {
    if (isLoadingMore) return;
    setIsLoadingMore(true);
    // paginate here
    setTimeout(() => setIsLoadingMore(false), 1500);
  }, [isLoadingMore]);

  const exitSelectionMode = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const toggleSelection = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        if (next.size === 0) setIsSelectionMode(false);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleBatchDelete = useCallback(() => {
    const itemsToDelete = files.filter(item => selectedIds.has(String(item.id)));
    Alert.alert("Delete Files", `Delete ${selectedIds.size} files?`, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: async () => {
          for (const item of itemsToDelete) await moveMediaToRecycleBin(item);
          exitSelectionMode();
      }}
    ]);
  }, [files, selectedIds, moveMediaToRecycleBin, exitSelectionMode]);

  const handleBatchShare = useCallback(async () => {
    const itemsToShare = files.filter(item => selectedIds.has(String(item.id)));
    const uris = itemsToShare.map(item => getFileUri(item)).filter(Boolean);

    try {
      await RNShare.share({
        message: `Sharing ${uris.length} files from Family Media Hub`,
        url: Platform.OS === 'ios' ? uris[0] : uris.join('\n'),
      });
    } catch (error) {
      Alert.alert("Error", "Could not share items.");
    }
  }, [files, selectedIds]);

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await requestGlobalRefresh({ reason: "manual_refresh" });
    } finally {
      setIsRefreshing(false);
    }
  }, [requestGlobalRefresh]);

  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => {
      setSceneReady(true);
    });
    return () => task.cancel();
  }, []);

  const getAuthenticatedFileSource = useCallback(
    (item) => getMediaSource(item, authToken, getFileUri(item)),
    [authToken]
  );

  const files = useMemo(() => {
    const items = Array.isArray(syncState?.media?.files) ? syncState.media.files : Array.isArray(mediaItems) ? mediaItems : [];
    const scoped = (sceneReady ? items : [])
      .filter(
        (item) => {
          if (!isChildAccount || !selectedChildId) {
            return true;
          }

          const itemChildId = getMediaChildId(item);
          return itemChildId !== null && String(itemChildId) === String(selectedChildId);
        }
      );

    return galleryService.buildGallery(scoped, {
      type: "files",
      searchQuery,
      startDate: startDate ? getStartOfDay(startDate) : null,
      endDate: endDate ? getEndOfDay(endDate) : null,
      reversed: isDateReversed,
    });
  }, [endDate, isChildAccount, mediaItems, sceneReady, searchQuery, selectedChildId, startDate, isDateReversed, syncState]);

  const hasActiveFilters = Boolean(startDate || endDate || isDateReversed);

  const handleDateChange = useCallback((_, selectedDate) => {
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
  }, [datePickerTarget, endDate, startDate]);

  const clearFilters = useCallback(() => {
    setStartDate(null);
    setEndDate(null);
    setDatePickerTarget(null);
    setIsDateReversed(false);
  }, []);

  const getFileTitle = useCallback(
    (item) => item?.original_file_name || item?.stored_file_name || "Document",
    []
  );

  const handleShareFile = useCallback(async (item) => {
    const fileUri = getFileUri(item);

    if (!fileUri) {
      Alert.alert("Share unavailable", "This file link is missing.");
      return;
    }

    try {
      await Share.share({
        title: getFileTitle(item),
        message: fileUri,
        url: Platform.OS === "ios" ? fileUri : undefined,
      });
    } catch {
      Alert.alert("Share unavailable", "This file could not be shared right now.");
    }
  }, [getFileTitle]);

  const confirmDeleteFile = useCallback((item) => {
    if (!canManageMedia) {
      return;
    }

    Alert.alert("Move to Recycle Bin", "This file will be moved to Recycle Bin.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Move",
        style: "destructive",
        onPress: () => moveMediaToRecycleBin(item),
      },
    ]);
  }, [canManageMedia, moveMediaToRecycleBin]);

  const showFileActions = useCallback((item) => {
    const actions = [
      { text: "Share", onPress: () => handleShareFile(item) },
      { text: "Cancel", style: "cancel" },
    ];

    if (canManageMedia) {
      actions.splice(1, 0, {
        text: "Delete",
        style: "destructive",
        onPress: () => confirmDeleteFile(item),
      });
    }

    Alert.alert(getFileTitle(item), "File actions", actions);
  }, [canManageMedia, confirmDeleteFile, getFileTitle, handleShareFile]);

  const openExternalFile = useCallback(async (item) => {
    const fileUri = getFileUri(item);

    if (!fileUri) {
      Alert.alert("Open unavailable", "This file link is missing.");
      return;
    }

    try {
      await Linking.openURL(fileUri);
    } catch {
      Alert.alert("Open unavailable", "This file cannot be opened on this device.");
    }
  }, []);

  const openFileDirectly = useCallback(async (item) => {
    const openCategory = getFileOpenCategory(item);

    if (openCategory === "image") {
      setSelectedImageFile(item);
      return;
    }

    if (openCategory === "video") {
      setSelectedVideoFile(item);
      setViewerVisible(true);
      setSelectedVideoThumbnailUri(null);
      const thumbnailUri = await getOrCreateVideoThumbnailUri(item, getFileUri(item), { token: authToken });
      setSelectedVideoThumbnailUri(thumbnailUri);
      return;
    }

    if (openCategory === "pdf" || openCategory === "txt" || Platform.OS === "ios") {
      setSelectedFile(item);
      return;
    }

    await openExternalFile(item);
  }, [openExternalFile]);

  const renderFileItem = useCallback(
    ({ item }) => {
      const fileName = item.original_file_name || item.stored_file_name || "Document";
      const contentType = getContentType(item);
      const isImage = !isSvgFile(item) && (contentType.startsWith("image/") || isImageExtension(fileName));
      const isVideo = contentType.startsWith("video/") || isVideoExtension(fileName);
      const isPdf = getFileOpenCategory(item) === "pdf";
      const itemId = String(item.id);
      const isSelected = selectedIds.has(itemId);

      return (
        <TouchableOpacity
          style={[
            styles.fileGridCard, 
            softShadow, 
            { 
              backgroundColor: theme.card,
              borderWidth: isSelected ? 3 : 0,
              borderColor: theme.primary,
              transform: [{ scale: isSelected ? 0.94 : 1 }]
            }
          ]}
          onPress={() => isSelectionMode ? toggleSelection(itemId) : openFileDirectly(item)}
          onLongPress={() => {
            if (!isSelectionMode) {
              setIsSelectionMode(true);
              setSelectedIds(new Set([itemId]));
            }
          }}
        >
          <View style={styles.cardPreview}>
            {isImage ? (
              <CachedImage source={getAuthenticatedFileSource(item)} style={styles.previewContent} resizeMode="cover" />
            ) : isVideo ? (
              <VideoThumbnail item={item} style={styles.previewContent} small />
            ) : isPdf ? (
              <PdfThumbnail uri={getFileUri(item)} token={authToken} style={styles.previewContent} />
            ) : (
              <View style={[styles.iconLarge, { backgroundColor: getFileTone(fileName, contentType).bg }]}>
                <Ionicons
                  name={getFileTone(fileName, contentType).icon}
                  size={42}
                  color={getFileTone(fileName, contentType).color}
                />
              </View>
            )}
            {isSelectionMode && (
              <View style={styles.selectionOverlay}>
                <View style={[styles.checkCircle, isSelected && { backgroundColor: theme.primary, borderColor: theme.primary }]}>
                  {isSelected && <Ionicons name="checkmark" size={10} color="#fff" />}
                </View>
              </View>
            )}
          </View>
          <View style={styles.cardInfo}>
            <Text style={[styles.fileName, { color: theme.text }]} numberOfLines={1}>
              {getFriendlyTitle(item, "File")}
            </Text>
            <Text style={[styles.fileMeta, { color: theme.subText }]} numberOfLines={1}>
              {getReadableSize(item)} • {formatShortDate(getItemDate(item))}
            </Text>
          </View>
      </TouchableOpacity>
    );
    }, [getAuthenticatedFileSource, openFileDirectly, showFileActions, theme]
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <AppHeader
        title="Documents & Files"
        onMenuPress={onOpenMenu}
        onProfilePress={() => navigation.navigate("Profile")}
        avatarUri={viewerProfile?.image}
        avatarName={viewerProfile?.name}
      />

      <SearchFilterBar
        value={searchQuery}
        onChangeText={setSearchQuery}
        onClear={() => setSearchQuery("")}
        onFilterPress={() => setFilterVisible(true)}
        placeholder="Search files..."
        active={hasActiveFilters}
      />

      <FlashList
        data={files}
        keyExtractor={getFileItemKey}
        key={isGridView ? "files-grid" : "files-list"}
        numColumns={isGridView ? 3 : 1}
        columnWrapperStyle={isGridView ? styles.gridRow : null}
        contentContainerStyle={styles.listContent}
        estimatedItemSize={160}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        removeClippedSubviews
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={onRefresh}
            colors={[theme.primary]}
            tintColor={theme.primary}
          />
        }
        onEndReached={loadMoreFiles}
        onEndReachedThreshold={0.5}
        ListFooterComponent={isLoadingMore ? <ActivityIndicator style={{ margin: 20 }} color={theme.primary} /> : null}
        renderItem={renderFileItem}
        ListEmptyComponent={
          !sceneReady ? null :
          <View style={[styles.emptyState, { backgroundColor: theme.card }]}>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>No files available</Text>
            <Text style={[styles.emptySubtitle, { color: theme.subText }]}>
              This tab will show document uploads once your backend exposes them.
            </Text>
          </View>
        }
      />

      <Modal visible={filterVisible} transparent animationType="fade" onRequestClose={() => setFilterVisible(false)}>
        <View style={styles.filterOverlay}>
          <TouchableOpacity style={styles.filterScrim} activeOpacity={1} onPress={() => setFilterVisible(false)} />
          <View style={[styles.filterPanel, { backgroundColor: theme.surface }]}>
            <View style={styles.filterHeader}>
              <Text style={[styles.filterTitle, { color: theme.text }]}>Filters</Text>
              <TouchableOpacity onPress={() => setFilterVisible(false)} style={styles.iconButton}>
                <Ionicons name="close" size={22} color={theme.text} />
              </TouchableOpacity>
            </View>

            <Text style={[styles.filterLabel, { color: theme.subText }]}>Date range</Text>
            <View style={styles.dateRangeRow}>
              <TouchableOpacity
                style={[styles.dateButton, { backgroundColor: theme.card, borderColor: theme.border }]}
                onPress={() => setDatePickerTarget("start")}
              >
                <Ionicons name="calendar-outline" size={17} color={theme.primary} />
                <Text style={[styles.dateButtonText, { color: theme.text }]} numberOfLines={1}>
                  {startDate ? formatShortDate(startDate) : "Start date"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.dateButton, { backgroundColor: theme.card, borderColor: theme.border }]}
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
                value={datePickerTarget === "start" ? startDate || new Date() : endDate || startDate || new Date()}
                mode="date"
                display="default"
                onChange={handleDateChange}
              />
            ) : null}

            <Text style={[styles.filterLabel, { color: theme.subText }]}>Sort Order</Text>
            <View style={[styles.segmentedControl, { backgroundColor: theme.card }]}>
              <TouchableOpacity
                style={[styles.segmentButton, !isDateReversed && { backgroundColor: theme.primary }]}
                onPress={() => setIsDateReversed(false)}
              >
                <Ionicons name="arrow-down" size={16} color={!isDateReversed ? theme.buttonText : theme.subText} />
                <Text style={[styles.segmentText, { color: !isDateReversed ? theme.buttonText : theme.subText }]}>Newest</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.segmentButton, isDateReversed && { backgroundColor: theme.primary }]}
                onPress={() => setIsDateReversed(true)}
              >
                <Ionicons name="arrow-up" size={16} color={isDateReversed ? theme.buttonText : theme.subText} />
                <Text style={[styles.segmentText, { color: isDateReversed ? theme.buttonText : theme.subText }]}>Oldest</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.filterActions}>
              <TouchableOpacity style={[styles.clearButton, { borderColor: theme.border }]} onPress={clearFilters}>
                <Text style={[styles.clearButtonText, { color: theme.text }]}>Clear all</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.applyButton, { backgroundColor: theme.primary }]} onPress={() => setFilterVisible(false)}>
                <Text style={[styles.applyButtonText, { color: theme.buttonText }]}>Apply</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <FileViewer
        file={selectedFile}
        visible={Boolean(selectedFile)}
        onClose={() => setSelectedFile(null)}
        onDelete={canManageMedia ? moveMediaToRecycleBin : null}
        getFileUri={getFileUri}
        getFileTitle={getFileTitle}
      />

      <ImageViewer
        images={selectedImageFile ? [selectedImageFile] : []}
        initialIndex={0}
        visible={Boolean(selectedImageFile)}
        onClose={() => setSelectedImageFile(null)}
        onDelete={canManageMedia ? moveMediaToRecycleBin : null}
        getImageUri={getFileUri}
        getImageSource={getAuthenticatedFileSource}
        getImageTitle={getFileTitle}
      />

      <MediaViewer
        mediaItems={selectedVideoFile ? [selectedVideoFile] : []}
        initialIndex={0}
        visible={viewerVisible}
        onClose={() => {
          setViewerVisible(false);
          setSelectedVideoFile(null);
        }}
        onDelete={canManageMedia ? confirmDeleteFile : null}
        progressOwner={currentUser}
        getImageUri={getFileUri}
        getImageSource={getAuthenticatedFileSource}
        getImageTitle={getFileTitle}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: ui.bg,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
    marginBottom: 10,
    paddingTop: 12,
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "#fff",
    borderRadius: 10,
    padding: 10,
    alignItems: "center",
  },
  input: {
    marginLeft: 8,
    flex: 1,
  },
  filterButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  listContent: {
    paddingBottom: 132,
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
  },
  headerContainer: {
    paddingTop: 8,
  },
  section: {
    marginVertical: 16,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "800",
    marginBottom: 8,
    marginLeft: 4,
  },
  recentScroll: {
    paddingLeft: 4,
    gap: 12,
  },
  recentCard: {
    width: moderateScale(110),
    padding: 12,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  recentIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#F3F0FF",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  recentName: {
    fontSize: 11,
    fontWeight: "700",
    textAlign: "center",
  },
  allFilesHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 8,
    marginBottom: 4,
  },
  fileCount: {
    fontSize: 12,
    fontWeight: "600",
  },
  fileGridCard: {
    flex: 1,
    margin: 4,
    borderRadius: moderateScale(16),
    overflow: "hidden",
  },
  cardPreview: {
    height: moderateScale(100),
    backgroundColor: "#F9FAFB",
    justifyContent: "center",
    alignItems: "center",
  },
  previewContent: {
    width: "100%",
    height: "100%",
  },
  iconLarge: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  cardInfo: {
    padding: 8,
  },
  fileName: {
    fontSize: 12,
    fontWeight: "700",
  },
  fileMeta: {
    marginTop: 2,
    fontSize: 10,
    fontWeight: "500",
  },
  emptyState: {
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 24,
    alignItems: "center",
    marginTop: 24,
  },
  emptyTitle: {
    fontWeight: "700",
    fontSize: 18,
    color: "#111827",
  },
  emptySubtitle: {
    marginTop: 8,
    color: "#6B7280",
    textAlign: "center",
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
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 22,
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
    marginBottom: 18,
  },
  filterTitle: {
    fontSize: 18,
    fontWeight: "800",
  },
  iconButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  filterLabel: {
    marginBottom: 8,
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  dateRangeRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 18,
  },
  dateButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dateButtonText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
  },
  segmentedControl: {
    flexDirection: "row",
    borderRadius: 14,
    padding: 4,
    marginBottom: 18,
  },
  segmentButton: {
    flex: 1,
    minHeight: 42,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: "800",
  },
  filterActions: {
    flexDirection: "row",
    gap: 10,
  },
  clearButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  clearButtonText: {
    fontWeight: "800",
  },
  applyButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  applyButtonText: {
    fontWeight: "800",
  },
});
