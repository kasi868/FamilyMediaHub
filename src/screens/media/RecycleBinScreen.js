import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AppHeader from "../../components/navigation/AppHeader";
import CachedImage from "../../components/media/CachedImage";
import MediaViewer from "../../components/media/MediaViewer";
import VideoThumbnail from "../../components/media/VideoThumbnail";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { SCREEN_HORIZONTAL_PADDING } from "../../theme/spacing";
import { getMediaSource, getMediaUri } from "../../utils/media";

const RECYCLE_GRID_COLUMNS = 3;
const GRID_GAP = 3;

const getNormalizedCategory = (item) => {
  const category = String(item?.category || "").toLowerCase();
  const contentType = String(item?.content_type || item?.file_type || item?.mime_type || "").toLowerCase();

  if (category === "images" || category === "image" || contentType.startsWith("image/")) {
    return "image";
  }

  if (category === "videos" || category === "video" || contentType.startsWith("video/")) {
    return "video";
  }

  return "file";
};

const getRecycleItemKey = (item, index) => {
  const stablePart =
    item?.id ??
    item?.storage_path ??
    item?.recycle_storage_path ??
    item?.file_path ??
    item?.previewUri ??
    item?.stored_file_name ??
    item?.original_file_name ??
    "media";

  return `recycle-${stablePart}-${index}`;
};

const getRecycleRowKey = (row, index) =>
  `recycle-row-${row.map((item) => getRecycleItemKey(item, 0)).join("-") || index}`;

const appendCacheBuster = (uri, item) => {
  if (!uri || !/^https?:\/\//i.test(String(uri))) {
    return uri;
  }

  const version =
    item?.deleted_at ||
    item?.deletedAt ||
    item?.updated_at ||
    item?.storage_path ||
    item?.file_path ||
    Date.now();
  const separator = uri.includes("?") ? "&" : "?";
  return `${uri}${separator}recycle_v=${encodeURIComponent(String(version))}`;
};

const getDeletedTimestamp = (item) => {
  const date = new Date(
    item?.deleted_at ||
      item?.deletedAt ||
      item?.updated_at ||
      item?.uploaded_at ||
      item?.created_at ||
      Date.now()
  );

  return Number.isNaN(date.getTime()) ? Date.now() : date.getTime();
};

const formatDeletedDate = (item) => {
  const date = new Date(getDeletedTimestamp(item));

  if (Number.isNaN(date.getTime())) {
    return "Recently deleted";
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const formatSectionTitle = (timestamp) => {
  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  const isSameDay = (left, right) =>
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate();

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

const buildDateSections = (items) => {
  const sectionMap = new Map();

  items.forEach((item) => {
    const timestamp = getDeletedTimestamp(item);
    const date = new Date(timestamp);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const existing = sectionMap.get(key) || {
      title: formatSectionTitle(timestamp),
      timestamp,
      data: [],
    };

    existing.data.push(item);
    existing.timestamp = Math.max(existing.timestamp, timestamp);
    sectionMap.set(key, existing);
  });

  return Array.from(sectionMap.values())
    .map((section) => ({
      ...section,
      data: section.data
        .sort((first, second) => getDeletedTimestamp(second) - getDeletedTimestamp(first))
        .reduce((rows, item, index) => {
          if (index % RECYCLE_GRID_COLUMNS === 0) {
            rows.push([]);
          }
          rows[rows.length - 1].push(item);
          return rows;
        }, []),
    }))
    .sort((first, second) => second.timestamp - first.timestamp);
};

function RecycleImagePreview({ item, source }) {
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
  }, [source?.uri, item?.id]);

  if (!source?.uri || loadFailed) {
    return (
      <View style={[styles.preview, styles.filePreview]}>
        <Ionicons name="image-outline" size={26} color="#2563EB" />
      </View>
    );
  }

  return (
    <CachedImage
      source={source}
      style={styles.preview}
      contentFit="cover"
      cachePolicy="none"
      onError={() => setLoadFailed(true)}
    />
  );
}

export default function RecycleBinScreen({ navigation, onOpenMenu }) {
  const {
    viewerProfile,
    authToken,
    recycleBinItems = [],
    canManageMedia,
    loadRecycleBin,
    restoreMediaFromRecycleBin,
    permanentlyDeleteMedia,
  } = useProfile();
  const { theme } = useTheme();
  const [viewerVisible, setViewerVisible] = useState(false);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState(new Set());

  const exitSelectionMode = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedKeys(new Set());
  }, []);

  const toggleSelection = useCallback((item) => {
    const itemKey = getRecycleItemKey(item, 0);
    setSelectedKeys((currentKeys) => {
      const nextKeys = new Set(currentKeys);
      if (nextKeys.has(itemKey)) {
        nextKeys.delete(itemKey);
        if (nextKeys.size === 0) {
          setIsSelectionMode(false);
        }
      } else {
        nextKeys.add(itemKey);
      }
      return nextKeys;
    });
  }, []);

  useEffect(() => {
    if (authToken) {
      loadRecycleBin().catch((error) => {
        Alert.alert("Unable to load recycle bin", error?.message || "Please try again.");
      });
    }
  }, [authToken, loadRecycleBin]);

  const sections = useMemo(
    () => {
      const binItems = Array.isArray(recycleBinItems) ? recycleBinItems : [];
      const sortedItems = [...binItems].sort(
        (first, second) =>
          getDeletedTimestamp(second) - getDeletedTimestamp(first)
      );
      return buildDateSections(sortedItems);
    },
    [recycleBinItems]
  );

  const getAuthenticatedSource = useCallback(
    (item) => {
      const uri = appendCacheBuster(getMediaUri(item), item);
      return getMediaSource(item, authToken, uri);
    },
    [authToken]
  );

  const viewerItems = useMemo(
    () => sections.flatMap((section) => section.data).flat(),
    [sections]
  );

  const selectedItems = useMemo(
    () => viewerItems.filter((item) => selectedKeys.has(getRecycleItemKey(item, 0))),
    [selectedKeys, viewerItems]
  );

  const openViewer = useCallback((item) => {
    if (isSelectionMode) {
      toggleSelection(item);
      return;
    }
    const index = viewerItems.findIndex((currentItem) => getRecycleItemKey(currentItem, 0) === getRecycleItemKey(item, 0));
    setViewerIndex(index >= 0 ? index : 0);
    setViewerVisible(true);
  }, [isSelectionMode, toggleSelection, viewerItems]);

  const enterSelectionMode = useCallback((item) => {
    if (!canManageMedia) {
      return;
    }
    setIsSelectionMode(true);
    setSelectedKeys(new Set([getRecycleItemKey(item, 0)]));
  }, [canManageMedia]);

  const confirmRestore = useCallback((item) => {
    Alert.alert(
      "Restore Item",
      "Are you sure you want to restore this item from the recycle bin?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Restore",
          onPress: () => {
            restoreMediaFromRecycleBin(item).catch((error) => {
              Alert.alert("Unable to restore", error?.message || "Please try again.");
            });
          },
        },
      ]
    );
  }, [restoreMediaFromRecycleBin]);

  const confirmPermanentDelete = useCallback((item) => {
    Alert.alert(
      "Delete Permanently",
      "This will permanently delete the item from the server and database. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            permanentlyDeleteMedia(item).catch((error) => {
              Alert.alert("Unable to delete", error?.message || "Please try again.");
            });
          },
        },
      ]
    );
  }, [permanentlyDeleteMedia]);

  const confirmBatchRestore = useCallback(() => {
    if (!selectedItems.length) {
      return;
    }

    Alert.alert(
      "Restore Items",
      `Restore ${selectedItems.length} selected item${selectedItems.length === 1 ? "" : "s"} from Recycle Bin?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Restore",
          onPress: async () => {
            try {
              for (const item of selectedItems) {
                await restoreMediaFromRecycleBin(item);
              }
              exitSelectionMode();
            } catch (error) {
              Alert.alert("Unable to restore", error?.message || "Please try again.");
            }
          },
        },
      ]
    );
  }, [exitSelectionMode, restoreMediaFromRecycleBin, selectedItems]);

  const confirmBatchPermanentDelete = useCallback(() => {
    if (!selectedItems.length) {
      return;
    }

    Alert.alert(
      "Delete Permanently",
      `Permanently delete ${selectedItems.length} selected item${selectedItems.length === 1 ? "" : "s"}? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              for (const item of selectedItems) {
                await permanentlyDeleteMedia(item);
              }
              exitSelectionMode();
            } catch (error) {
              Alert.alert("Unable to delete", error?.message || "Please try again.");
            }
          },
        },
      ]
    );
  }, [exitSelectionMode, permanentlyDeleteMedia, selectedItems]);

  const renderPreview = useCallback((item) => {
    const category = getNormalizedCategory(item);

    if (category === "image") {
      return <RecycleImagePreview item={item} source={getAuthenticatedSource(item)} />;
    }

    if (category === "video") {
      return <VideoThumbnail item={item} style={styles.preview} />;
    }

    return (
      <View style={[styles.preview, styles.filePreview]}>
        <Ionicons name="document-text" size={24} color="#2563EB" />
      </View>
    );
  }, [getAuthenticatedSource]);

  const renderGridItem = useCallback((item) => {
    const category = getNormalizedCategory(item);
    const itemKey = getRecycleItemKey(item, 0);
    const isSelected = selectedKeys.has(itemKey);
    const itemName =
      item?.original_file_name ||
      item?.stored_file_name ||
      item?.filename ||
      item?.file_name ||
      `Deleted ${category}`;

    return (
      <View key={getRecycleItemKey(item, 0)} style={styles.gridCell}>
        <TouchableOpacity
          style={[
            styles.gridTile,
            {
              backgroundColor: theme.card,
              borderColor: theme.primary,
              borderWidth: isSelected ? 3 : 0,
              transform: [{ scale: isSelected ? 0.94 : 1 }],
            },
          ]}
          onPress={() => openViewer(item)}
          onLongPress={() => enterSelectionMode(item)}
          activeOpacity={0.88}
        >
          {renderPreview(item)}
          <View style={styles.tileScrim} />
          {isSelectionMode ? (
            <View style={styles.selectionOverlay}>
              <View style={[styles.checkCircle, isSelected && { backgroundColor: theme.primary, borderColor: theme.primary }]}>
                {isSelected ? <Ionicons name="checkmark" size={11} color="#FFFFFF" /> : null}
              </View>
            </View>
          ) : null}
          <View style={styles.tileMeta}>
            <Text style={styles.itemTitle} numberOfLines={1}>
              {itemName}
            </Text>
            <Text style={styles.itemMeta} numberOfLines={1}>
              {formatDeletedDate(item)}
            </Text>
          </View>
        </TouchableOpacity>
        {canManageMedia && !isSelectionMode ? (
          <View style={styles.tileActions}>
            <TouchableOpacity
              style={[styles.actionButton, { backgroundColor: theme.primary }]}
              onPress={() => confirmRestore(item)}
              activeOpacity={0.85}
            >
              <Ionicons name="refresh" size={15} color={theme.buttonText} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionButton, styles.deleteButton]}
              onPress={() => confirmPermanentDelete(item)}
              activeOpacity={0.85}
            >
              <Ionicons name="trash" size={15} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    );
  }, [
    canManageMedia,
    confirmPermanentDelete,
    confirmRestore,
    enterSelectionMode,
    isSelectionMode,
    openViewer,
    renderPreview,
    selectedKeys,
    theme,
  ]);

  const renderRow = useCallback(({ item: row }) => (
    <View style={styles.gridRow}>
      {row.map(renderGridItem)}
      {Array.from({ length: RECYCLE_GRID_COLUMNS - row.length }).map((_, index) => (
        <View key={`empty-${index}`} style={styles.gridCell} />
      ))}
    </View>
  ), [renderGridItem]);

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {isSelectionMode ? (
        <View style={[styles.selectionHeader, { backgroundColor: theme.card }]}>
          <TouchableOpacity onPress={exitSelectionMode} style={styles.headerIcon}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.selectionCountText, { color: theme.text }]}>
            {selectedKeys.size} Selected
          </Text>
          <View style={styles.headerActions}>
            <TouchableOpacity onPress={confirmBatchRestore} style={styles.headerIcon}>
              <Ionicons name="refresh" size={22} color={theme.primary} />
            </TouchableOpacity>
            <TouchableOpacity onPress={confirmBatchPermanentDelete} style={styles.headerIcon}>
              <Ionicons name="trash-outline" size={23} color="#EF4444" />
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <AppHeader
          title="Recycle Bin"
          onMenuPress={onOpenMenu}
          onProfilePress={() => navigation.navigate("Profile")}
          avatarUri={viewerProfile?.image}
          avatarName={viewerProfile?.name}
        />
      )}

      <SectionList
        sections={sections}
        keyExtractor={getRecycleRowKey}
        contentContainerStyle={styles.content}
        renderItem={renderRow}
        renderSectionHeader={({ section }) => (
          <Text style={[styles.sectionHeader, { color: theme.subText }]}>
            {section.title}
          </Text>
        )}
        ListEmptyComponent={
          <View style={[styles.emptyState, { backgroundColor: theme.card }]}>
            <Ionicons name="trash-outline" size={42} color={theme.primary} />
            <Text style={[styles.emptyTitle, { color: theme.text }]}>Recycle Bin is empty</Text>
            <Text style={[styles.emptySubtitle, { color: theme.subText }]}>
              Deleted media will appear here.
            </Text>
          </View>
        }
      />

      <MediaViewer
        mediaItems={viewerItems}
        initialIndex={viewerIndex}
        sourceType="recycle-bin"
        visible={viewerVisible}
        onClose={() => setViewerVisible(false)}
        onRestore={(item) => {
          restoreMediaFromRecycleBin(item).catch((error) => {
            Alert.alert("Unable to restore", error?.message || "Please try again.");
          });
        }}
        onDelete={(item) => {
          permanentlyDeleteMedia(item).catch((error) => {
            Alert.alert("Unable to delete", error?.message || "Please try again.");
          });
        }}
        deleteLabel="Delete Forever"
        deleteConfirmTitle="Delete Permanently"
        deleteConfirmMessage="This will permanently delete the item from the server and database. This cannot be undone."
        deleteConfirmAction="Delete"
        getImageSource={getAuthenticatedSource}
        getImageTitle={(item) => item?.original_file_name || item?.stored_file_name || "Deleted media"}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F6FA",
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  content: {
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
    paddingBottom: 24,
  },
  selectionHeader: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
    paddingTop: 8,
    paddingBottom: 8,
  },
  selectionCountText: {
    fontSize: 15,
    fontWeight: "900",
  },
  headerIcon: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  sectionHeader: {
    paddingTop: 16,
    paddingBottom: 8,
    fontSize: 13,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  gridRow: {
    flexDirection: "row",
    gap: GRID_GAP,
    marginBottom: GRID_GAP,
  },
  gridCell: {
    flex: 1,
    minWidth: 0,
  },
  gridTile: {
    aspectRatio: 1,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: "#E5E7EB",
  },
  preview: {
    width: "100%",
    height: "100%",
  },
  filePreview: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#DBEAFE",
  },
  tileScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.16)",
  },
  selectionOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(255,255,255,0.08)",
    padding: 6,
  },
  checkCircle: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: "#FFFFFF",
    backgroundColor: "rgba(0,0,0,0.22)",
    alignItems: "center",
    justifyContent: "center",
  },
  tileMeta: {
    position: "absolute",
    left: 6,
    right: 6,
    bottom: 6,
  },
  itemTitle: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  itemMeta: {
    marginTop: 2,
    color: "rgba(255,255,255,0.86)",
    fontSize: 10,
    fontWeight: "600",
  },
  tileActions: {
    position: "absolute",
    top: 5,
    right: 5,
    flexDirection: "row",
    gap: 5,
  },
  actionButton: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteButton: {
    backgroundColor: "#DC2626",
  },
  emptyState: {
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 24,
    alignItems: "center",
    marginTop: 24,
  },
  emptyTitle: {
    marginTop: 12,
    fontWeight: "800",
    fontSize: 18,
  },
  emptySubtitle: {
    marginTop: 8,
    textAlign: "center",
  },
});
