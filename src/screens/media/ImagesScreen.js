import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  InteractionManager,
  Modal,
  Platform,
  StyleSheet,
  RefreshControl,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import AppHeader from "../../components/navigation/AppHeader";
import CachedImage from "../../components/media/CachedImage";
import ImageViewer from "../../components/media/MediaViewer";
import {
  FadeInView,
  MediaBadge,
  SearchFilterBar,
  softShadow,
  ui,
} from "../../components/media/MediaDesign";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { getImageThumbnailSource, getMediaItemId as getResolvedMediaItemId } from "../../utils/media";
import { borderRadius, layout, spacing, typography } from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";
import { galleryService } from "../../services/gallery";
import { resolveMediaUri } from "../../services/api";

const formatGroupTitle = (dateString) => {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) {
    return "Recent";
  }

  return date.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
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

const getImageUri = (item) => {
  const resolvedPath = item?.file_path || item?.path || item?.uri || item?.local_uri || item?.localUri || item?.previewUri;
  return resolvedPath ? resolveMediaUri(resolvedPath) : null;
};

const getMediaChildId = (item) =>
  item?.child_id ??
  item?.childId ??
  item?.child_profile_id ??
  item?.childProfileId ??
  null;

const getImageSectionKey = (section, index) => `image-section-${section.title}-${index}`;

const getImageTileKey = (item, index, rowId) => {
  const stablePart =
    item?.id ??
    item?.file_path ??
    item?.previewUri ??
    item?.stored_file_name ??
    item?.original_file_name ??
    "image";

  return `${rowId}-${stablePart}-${index}`;
};

const getImageSelectionId = (item) => {
  const stablePart =
    getResolvedMediaItemId(item) ??
    item?.file_path ??
    item?.previewUri ??
    item?.stored_file_name ??
    item?.original_file_name;

  return stablePart == null ? null : String(stablePart);
};

export default function ImagesScreen({ navigation, onOpenMenu }) {
  const {
    viewerProfile,
    mediaItems,
    children,
    selectedChildId,
    selectedChild,
    canManageMedia,
    isChildAccount,
    authToken,
    moveMediaToRecycleBin,
    syncState,
    requestGlobalRefresh,
  } = useProfile();
  const renderCounter = useRef(0);
  renderCounter.current += 1;

  const { theme } = useTheme();
  const [searchQuery, setSearchQuery] = useState("");
  const [filterVisible, setFilterVisible] = useState(false);
  const [datePickerTarget, setDatePickerTarget] = useState(null);
  const [startDate, setStartDate] = useState(null);
  const [endDate, setEndDate] = useState(null);
  const [isGridView, setIsGridView] = useState(true);
  const [isDateReversed, setIsDateReversed] = useState(false);
  const [viewerVisible, setViewerVisible] = useState(false);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [sceneReady, setSceneReady] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());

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

  const getAuthenticatedImageSource = useCallback(
    (item) => getImageThumbnailSource(item, authToken),
    [authToken]
  );

  const getImageMetadata = useCallback(
    (item) => {
      const childId = getMediaChildId(item);
      const matchedChild =
        childId !== null
          ? children?.find((child) => String(child?.id) === String(childId))
          : selectedChild;

      return {
        child_id: childId ?? selectedChildId,
        child_name:
          matchedChild?.name ||
          matchedChild?.full_name ||
          matchedChild?.username ||
          selectedChild?.name ||
          selectedChild?.full_name ||
          selectedChild?.username,
      };
    },
    [children, selectedChild, selectedChildId]
  );

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await requestGlobalRefresh({ reason: "manual_refresh" });
    } finally {
      setIsRefreshing(false);
    }
  }, [requestGlobalRefresh]);

  useEffect(() => {
    setSceneReady(false);
    const task = InteractionManager.runAfterInteractions(() => {
      setSceneReady(true);
    });

    return () => task.cancel();
  }, []);

  const images = useMemo(() => {
    const scoped = (sceneReady ? (Array.isArray(syncState?.media?.images) ? syncState.media.images : mediaItems) : [])
      .filter(
        (item) => {
          if (!item) return false;
          if (!isChildAccount || !selectedChildId) {
            return true;
          }

          const itemChildId = getMediaChildId(item);
          return itemChildId !== null && String(itemChildId) === String(selectedChildId);
        }
      );

    return galleryService.buildGallery(scoped, {
      type: "images",
      searchQuery,
      startDate: startDate ? getStartOfDay(startDate) : null,
      endDate: endDate ? getEndOfDay(endDate) : null,
      reversed: isDateReversed,
    });
  }, [endDate, isChildAccount, mediaItems, sceneReady, searchQuery, selectedChildId, startDate, isDateReversed, syncState]);

  const handleBatchDelete = useCallback(() => {
    const itemsToDelete = images.filter((item) => {
      const itemId = getImageSelectionId(item);
      return itemId && selectedIds.has(itemId);
    });
    Alert.alert("Move to Recycle Bin", `Move ${itemsToDelete.length} photos to Recycle Bin?`, [
      { text: "Cancel", style: "cancel" },
      { text: "Move", style: "destructive", onPress: async () => {
          for (const item of itemsToDelete) await moveMediaToRecycleBin(item);
          exitSelectionMode();
      }}
    ]);
  }, [images, selectedIds, moveMediaToRecycleBin, exitSelectionMode]);

  const groupedImages = useMemo(() => {
    const groups = {};

    images.forEach((item) => {
      const key = formatGroupTitle(item.created_at || item.createdAt || new Date().toISOString());
      if (!groups[key]) {
        groups[key] = { title: key, data: [], date: getItemDate(item) };
      }
      groups[key].data.push(item);
    });

    const result = Object.values(groups).sort((a, b) =>
      isDateReversed ? a.date - b.date : b.date - a.date
    );
    return result;
  }, [images, isDateReversed]);

  const layoutSections = useMemo(
    () => {
      const result = groupedImages.map((section) => {
        const rows = [];

        const itemsPerRow = isGridView ? 4 : 1;

        for (let index = 0; index < section.data.length; index += itemsPerRow) {
          const rowItems = section.data.slice(index, index + itemsPerRow);
          rows.push({
            id: `${section.title}-pair-${rows.length}`,
            items: rowItems,
          });
        }

        return {
          ...section,
          rows,
        };
      });
      return result;
    },
    [groupedImages, isGridView]
  );

  const openViewer = useCallback(
    (item) => {
      const targetId = getImageSelectionId(item);
      const index = images.findIndex((currentItem) => getImageSelectionId(currentItem) === targetId);
      setViewerIndex(index >= 0 ? index : 0);
      setViewerVisible(true);
    },
    [images]
  );

  const renderImageSection = useCallback(
    ({ item: section, index }) => (
      <FadeInView style={styles.section} delay={Math.min(index * 30, 150)}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>{section.title}</Text>
          </View>
          <Text style={[styles.sectionMeta, { color: theme.subText }]}>
            {section.data.length} Photos
          </Text>
        </View>

        {section.rows.map((row) => (
          <View key={row.id} style={styles.pairRow}>
            {row.items.map((item, itemIndex) => {
              const itemId = getImageSelectionId(item);
              const isSelected = itemId ? selectedIds.has(itemId) : false;

              return (
              <TouchableOpacity
                key={getImageTileKey(item, itemIndex, row.id)}
                activeOpacity={0.9}
                onPress={() => isSelectionMode ? itemId && toggleSelection(itemId) : openViewer(item)}
                onLongPress={() => {
                  if (!isSelectionMode && itemId) {
                    setIsSelectionMode(true);
                    setSelectedIds(new Set([itemId]));
                  }
                }}
                style={[
                  isGridView ? styles.pairTile : styles.listTile,
                  { 
                    backgroundColor: theme.card,
                    borderWidth: isSelected ? 3 : 0,
                    borderColor: theme.primary,
                    transform: [{ scale: isSelected ? 0.92 : 1 }]
                  },
                  isGridView && !isSelected && softShadow,
                ]}
              >
                {isGridView ? (
                  <>
                    <CachedImage source={getAuthenticatedImageSource(item)} style={styles.tileImage} />
                    <View style={styles.tileShade} />
                    <MediaBadge icon="image-outline" />
                    {isSelectionMode && (
                      <View style={styles.selectionOverlay}>
                        <View style={[styles.checkCircle, isSelected && { backgroundColor: theme.primary, borderColor: theme.primary }]}>
                          {isSelected && <Ionicons name="checkmark" size={10} color="#fff" />}
                        </View>
                      </View>
                    )}
                  </>
                ) : (
                  <View style={styles.listTileContent}>
                    <CachedImage source={getAuthenticatedImageSource(item)} style={styles.listTileImage} />
                    <View style={styles.listTileText}>
                      <Text style={[styles.listTileTitle, { color: theme.text }]} numberOfLines={1}>
                        {item.original_file_name || item.stored_file_name || "Photo"}
                      </Text>
                      <Text style={[styles.listTileMeta, { color: theme.subText }]}> 
                        {formatShortDate(getItemDate(item))}
                      </Text>
                    </View>
                  </View>
                )}
              </TouchableOpacity>
            );
            })}

            {isGridView
              ? Array.from({ length: 4 - row.items.length }).map((_, spacerIndex) => (
                  <View key={`spacer-${row.id}-${spacerIndex}`} style={styles.pairTileSpacer} />
                ))
              : null}
          </View>
        ))}
      </FadeInView>
    ),
    [getAuthenticatedImageSource, isGridView, isSelectionMode, openViewer, selectedIds, theme, toggleSelection]
  );

  const hasActiveFilters = Boolean(startDate || endDate || !isGridView || isDateReversed);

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

  const clearFilters = () => {
    setStartDate(null);
    setEndDate(null);
    setDatePickerTarget(null);
    setIsDateReversed(false);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {isSelectionMode ? (
        <View style={[styles.selectionHeader, { backgroundColor: theme.card, paddingTop: moderateScale(8) }]}>
          <TouchableOpacity onPress={exitSelectionMode} style={styles.headerIcon}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.selectionCountText, { color: theme.text }]}>
            {selectedIds.size} Selected
          </Text>
          {canManageMedia ? (
            <TouchableOpacity onPress={handleBatchDelete} style={styles.headerIcon}>
              <Ionicons name="trash-outline" size={23} color="#EF4444" />
            </TouchableOpacity>
          ) : (
            <View style={styles.headerIcon} />
          )}
        </View>
      ) : (
        <AppHeader
          title="All Images"
          onMenuPress={onOpenMenu}
          onProfilePress={() => navigation.navigate("Profile")}
          avatarUri={viewerProfile.image}
          avatarName={viewerProfile.name}
        />
      )}

      <FlashList
        data={layoutSections}
        keyExtractor={getImageSectionKey}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        estimatedItemSize={240}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={onRefresh}
            colors={[theme.primary]}
            tintColor={theme.primary}
          />
        }
        removeClippedSubviews
        renderItem={renderImageSection}
        ListHeaderComponent={
          <>
            <SearchFilterBar
              value={searchQuery}
              onChangeText={setSearchQuery}
              onClear={() => setSearchQuery("")}
              onFilterPress={() => setFilterVisible(true)}
              placeholder="Search images..."
              active={hasActiveFilters}
            />
            <View style={styles.librarySummary}>
              <Text style={[styles.summaryMonth, { color: theme.text }]}>April 2025</Text>
              <Text style={[styles.summaryCount, { color: theme.subText }]}>
                {images.length} Photos
              </Text>
            </View>
          </>
        }
        ListEmptyComponent={
          !sceneReady ? null :
          <View style={[styles.emptyState, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <View style={[styles.emptyIcon, { backgroundColor: theme.iconBg }]}>
              <Ionicons name="image-outline" size={42} color={theme.primary} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.text }]}>No images available</Text>
            <Text style={[styles.emptySubtitle, { color: theme.subText }]}>
              Turn on Photos backup to see images here.
            </Text>
          </View>
        }
      />

      <ImageViewer
        mediaItems={images}
        initialIndex={viewerIndex}
        sourceType="images"
        visible={viewerVisible}
        onClose={() => setViewerVisible(false)}
        onDelete={canManageMedia ? moveMediaToRecycleBin : null}
        getImageUri={getImageUri}
        getImageSource={getAuthenticatedImageSource}
        getImageTitle={(item) => item?.original_file_name || item?.stored_file_name || "Image"}
        getImageMetadata={getImageMetadata}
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
              <TouchableOpacity style={[styles.dateButton, { backgroundColor: theme.card, borderColor: theme.border }]} onPress={() => setDatePickerTarget("start")}>
                <Ionicons name="calendar-outline" size={17} color={theme.primary} />
                <Text style={[styles.dateButtonText, { color: theme.text }]} numberOfLines={1}>
                  {startDate ? formatShortDate(startDate) : "Start date"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.dateButton, { backgroundColor: theme.card, borderColor: theme.border }]} onPress={() => setDatePickerTarget("end")}>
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

            <Text style={[styles.filterLabel, { color: theme.subText }]}>View</Text>
            <View style={[styles.segmentedControl, { backgroundColor: theme.card }]}>
              <TouchableOpacity style={[styles.segmentButton, !isGridView && { backgroundColor: theme.primary }]} onPress={() => setIsGridView(false)}>
                <Ionicons name="list" size={18} color={!isGridView ? theme.buttonText : theme.subText} />
                <Text style={[styles.segmentText, { color: !isGridView ? theme.buttonText : theme.subText }]}>List</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.segmentButton, isGridView && { backgroundColor: theme.primary }]} onPress={() => setIsGridView(true)}>
                <Ionicons name="grid" size={18} color={isGridView ? theme.buttonText : theme.subText} />
                <Text style={[styles.segmentText, { color: isGridView ? theme.buttonText : theme.subText }]}>Grid</Text>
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: ui.bg,
  },
  content: {
    paddingBottom: 132,
  },
  librarySummary: {
    paddingHorizontal: layout.screenPadding,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  summaryMonth: {
    fontSize: typography.label,
    fontWeight: "900",
  },
  summaryCount: {
    fontSize: typography.caption,
    fontWeight: "800",
  },
  heroCard: {
    marginTop: spacing.sm,
    marginBottom: spacing.lg,
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    backgroundColor: "#0F172A",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  heroTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: spacing.lg,
  },
  heroCopy: {
    flex: 1,
    minHeight: moderateScale(124),
  },
  eyebrow: {
    color: "#93C5FD",
    fontSize: typography.caption,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  heroTitle: {
    marginTop: spacing.xs,
    color: "#FFFFFF",
    fontSize: typography.heading,
    fontWeight: "800",
  },
  heroSubtitle: {
    marginTop: spacing.sm,
    color: "#CBD5E1",
    fontSize: typography.body,
    lineHeight: typography.body * 1.35,
  },
  heroPreviewWrap: {
    width: moderateScale(112),
    height: moderateScale(124),
    position: "relative",
  },
  heroPreview: {
    position: "absolute",
    width: moderateScale(78),
    height: moderateScale(96),
    borderRadius: borderRadius.lg,
    borderWidth: moderateScale(3),
    borderColor: "rgba(255,255,255,0.84)",
    backgroundColor: "#DCE5F3",
  },
  heroPreviewMain: {
    right: 0,
    top: moderateScale(8),
    zIndex: 3,
  },
  heroPreviewSecond: {
    left: moderateScale(14),
    top: moderateScale(22),
    zIndex: 2,
    transform: [{ rotate: "-7deg" }],
    opacity: 0.9,
  },
  heroPreviewThird: {
    left: 0,
    top: moderateScale(38),
    zIndex: 1,
    transform: [{ rotate: "7deg" }],
    opacity: 0.78,
  },
  heroEmptyPreview: {
    width: moderateScale(104),
    height: moderateScale(104),
    borderRadius: borderRadius.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  heroBottomRow: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexWrap: "wrap",
  },
  statPill: {
    minHeight: moderateScale(34),
    borderRadius: moderateScale(17),
    paddingHorizontal: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  statPillText: {
    fontSize: typography.label,
    fontWeight: "700",
  },
  toolbarRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  searchShell: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: borderRadius.lg,
    paddingHorizontal: spacing.md,
    minHeight: moderateScale(50),
    borderWidth: 1,
    borderColor: "#E5EAF3",
  },
  searchInput: {
    flex: 1,
    marginLeft: spacing.sm,
    fontSize: typography.body,
    color: "#111827",
  },
  filterButton: {
    width: moderateScale(50),
    height: moderateScale(50),
    borderRadius: borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  section: {
    marginBottom: spacing.lg,
    paddingHorizontal: layout.screenPadding,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    color: "#111827",
    fontSize: typography.label,
    fontWeight: "900",
  },
  sectionSubTitle: {
    marginTop: spacing.xs,
    color: "#6B7280",
    fontSize: typography.caption,
    fontWeight: "500",
  },
  sectionCount: {
    minWidth: moderateScale(34),
    height: moderateScale(28),
    borderRadius: borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  sectionMeta: {
    color: "#6B7280",
    fontSize: typography.label,
    fontWeight: "800",
  },
  selectionHeader: {
    minHeight: moderateScale(58),
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: layout.screenPadding,
  },
  selectionCountText: {
    fontSize: typography.body,
    fontWeight: "900",
  },
  headerIcon: {
    width: moderateScale(44),
    height: moderateScale(44),
    alignItems: "center",
    justifyContent: "center",
  },
  pairRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  pairTile: {
    width: "23.4%",
    aspectRatio: 1,
    borderRadius: borderRadius.sm,
    overflow: "hidden",
    backgroundColor: "#DCE5F3",
  },
  pairTileSpacer: {
    width: "23.4%",
    aspectRatio: 1,
  },
  listTile: {
    width: "100%",
    minHeight: moderateScale(88),
    borderRadius: borderRadius.lg,
    overflow: "hidden",
    backgroundColor: "#FFFFFF",
  },
  listTileContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.md,
  },
  listTileImage: {
    width: moderateScale(68),
    height: moderateScale(68),
    borderRadius: borderRadius.md,
    backgroundColor: "#DCE5F3",
  },
  listTileText: {
    flex: 1,
    marginLeft: spacing.md,
  },
  listTileTitle: {
    fontWeight: "800",
    fontSize: typography.body,
  },
  listTileMeta: {
    marginTop: spacing.xs,
    fontSize: typography.caption,
    fontWeight: "600",
  },
  tileImage: {
    width: "100%",
    height: "100%",
  },
  tileShade: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15,23,42,0.10)",
  },
  selectionOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(255,255,255,0.1)",
    padding: moderateScale(6),
  },
  checkCircle: {
    width: moderateScale(20),
    height: moderateScale(20),
    borderRadius: moderateScale(10),
    borderWidth: 2,
    borderColor: "#fff",
    backgroundColor: "rgba(0,0,0,0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  selectionActionBar: {
    position: "absolute",
    bottom: moderateScale(30),
    left: moderateScale(20),
    right: moderateScale(20),
    minHeight: moderateScale(64),
    borderRadius: moderateScale(32),
    backgroundColor: "#111827",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingHorizontal: spacing.lg,
    zIndex: 100,
  },
  actionItem: {
    alignItems: "center",
    gap: spacing.xs,
  },
  actionText: {
    color: "#fff",
    fontSize: typography.caption,
    fontWeight: "800",
  },
  tileTopOverlay: {
    position: "absolute",
    top: moderateScale(10),
    right: moderateScale(10),
  },
  tileIconBubble: {
    width: moderateScale(28),
    height: moderateScale(28),
    borderRadius: moderateScale(14),
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.34)",
  },
  tileFooter: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    minHeight: moderateScale(44),
    justifyContent: "flex-end",
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.xs,
    backgroundColor: "rgba(0,0,0,0.30)",
  },
  tileTitle: {
    color: "#fff",
    fontSize: typography.caption,
    fontWeight: "700",
  },
  emptyState: {
    marginTop: spacing.lg,
    backgroundColor: "#FFFFFF",
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#E8EDF5",
  },
  emptyIcon: {
    width: moderateScale(82),
    height: moderateScale(82),
    borderRadius: borderRadius.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    marginTop: spacing.md,
    color: "#111827",
    fontSize: typography.title,
    fontWeight: "700",
  },
  emptySubtitle: {
    marginTop: spacing.sm,
    color: "#6B7280",
    lineHeight: typography.body * 1.25,
    textAlign: "center",
  },
  emptyButton: {
    marginTop: spacing.lg,
    minHeight: moderateScale(44),
    borderRadius: borderRadius.lg,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyButtonText: {
    fontWeight: "700",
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
    minHeight: moderateScale(46),
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  dateButtonText: {
    flex: 1,
    fontSize: typography.label,
    fontWeight: "700",
  },
  segmentedControl: {
    flexDirection: "row",
    borderRadius: borderRadius.lg,
    padding: spacing.xs,
    marginBottom: spacing.lg,
  },
  segmentButton: {
    flex: 1,
    minHeight: moderateScale(42),
    borderRadius: borderRadius.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  segmentText: {
    fontSize: typography.label,
    fontWeight: "800",
  },
  filterActions: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  clearButton: {
    flex: 1,
    minHeight: moderateScale(46),
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  clearButtonText: {
    fontWeight: "800",
  },
  applyButton: {
    flex: 1,
    minHeight: moderateScale(46),
    borderRadius: borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  applyButtonText: {
    fontWeight: "800",
  },
});
