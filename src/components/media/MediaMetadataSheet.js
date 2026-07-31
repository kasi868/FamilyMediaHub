import React, { memo, useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

const formatBytes = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  const digits = idx === 0 ? 0 : idx === 1 ? 1 : 2;
  return `${val.toFixed(digits)} ${units[idx]}`;
};

const formatDate = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const resolveFirst = (...values) => values.find((v) => v !== undefined && v !== null && v !== "");

const flattenMetadata = (meta = {}) => ({
  ...(meta?.file_metadata || {}),
  ...(meta?.fileMetadata || {}),
  ...(meta?.backup_metadata || {}),
  ...(meta?.backupMetadata || {}),
  ...(meta?.metadata || {}),
  ...meta,
});

const getDimensionText = (meta) => {
  const w = resolveFirst(meta?.width, meta?.pixel_width, meta?.image_width, meta?.video_width, meta?.dimensions?.width);
  const h = resolveFirst(meta?.height, meta?.pixel_height, meta?.image_height, meta?.video_height, meta?.dimensions?.height);
  const wf = Number(w);
  const hf = Number(h);
  if (Number.isFinite(wf) && Number.isFinite(hf) && wf > 0 && hf > 0) {
    return `${wf} × ${hf}`;
  }
  // Some backends store a combined string
  return resolveFirst(meta?.dimensions, meta?.dimension, meta?.resolution, "");
};

const getResolutionText = (meta) => {
  return resolveFirst(meta?.resolution, meta?.pixel_resolution, meta?.video_resolution, meta?.image_resolution, "");
};

const getDurationText = (meta) => {
  const seconds = Number(meta?.duration_seconds ?? meta?.durationSeconds ?? meta?.duration ?? meta?.length_seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
};

const buildFields = (meta) => {
  const flatMeta = flattenMetadata(meta);
  const size = resolveFirst(flatMeta?.size_bytes, flatMeta?.sizeBytes, flatMeta?.file_size, flatMeta?.fileSize, flatMeta?.bytes);
  const resolution = getResolutionText(flatMeta);
  const dimensions = getDimensionText(flatMeta);

  // Backup fields sometimes appear at different nesting levels.
  const backupDate = resolveFirst(flatMeta?.backup_date, flatMeta?.backupDate, flatMeta?.backup?.created_at, flatMeta?.backup?.date);
  const location = resolveFirst(flatMeta?.location, flatMeta?.gps_location, flatMeta?.geo_location, flatMeta?.lat, flatMeta?.lng);
  const album = resolveFirst(flatMeta?.album, flatMeta?.album_name, flatMeta?.collection, flatMeta?.album?.name);
  const childName = resolveFirst(
    flatMeta?.child_name,
    flatMeta?.childName,
    flatMeta?.child?.name,
    flatMeta?.child?.full_name,
    flatMeta?.child?.username
  );
  const childId = resolveFirst(
    flatMeta?.child_id,
    flatMeta?.childId,
    flatMeta?.child_profile_id,
    flatMeta?.childProfileId,
    flatMeta?.child?.id
  );

  return [
    { label: "Child", value: childName },
    { label: "Child ID", value: childId },
    { label: "Media ID", value: resolveFirst(flatMeta?.id, flatMeta?.media_id, flatMeta?.mediaId, flatMeta?.asset_id, flatMeta?.assetId) },
    { label: "File Name", value: resolveFirst(flatMeta?.original_file_name, flatMeta?.stored_file_name, flatMeta?.file_name, flatMeta?.name) },
    { label: "Type", value: resolveFirst(flatMeta?.type, flatMeta?.category, flatMeta?.content_type, flatMeta?.mime_type, flatMeta?.mimeType) },
    { label: "Size", value: formatBytes(size) },
    { label: "Resolution", value: resolution },
    { label: "Dimensions", value: dimensions },
    { label: "Created Date", value: formatDate(flatMeta?.created_at ?? flatMeta?.createdAt) },
    { label: "Modified Date", value: formatDate(flatMeta?.modified_at ?? flatMeta?.modifiedAt) },
    { label: "Uploaded Date", value: formatDate(flatMeta?.uploaded_at ?? flatMeta?.uploadedAt) },
    { label: "Backup Date", value: formatDate(backupDate) },
    { label: "Location", value: location ? String(location) : "" },
    { label: "Album", value: album ? String(album) : "" },
    { label: "Duration", value: getDurationText(flatMeta) },
    { label: "Device", value: resolveFirst(flatMeta?.device, flatMeta?.device_name, flatMeta?.deviceModel, flatMeta?.source_device) },
    { label: "Storage Path", value: resolveFirst(flatMeta?.storage_path, flatMeta?.storagePath, flatMeta?.file_path, flatMeta?.filePath, flatMeta?.path) },
    { label: "Owner", value: resolveFirst(flatMeta?.owner, flatMeta?.owner_name, flatMeta?.user, flatMeta?.user_name) },
  ].filter((f) => f.value !== "" && f.value !== undefined && f.value !== null);
};

export const MediaMetadataSheet = memo(function MediaMetadataSheet({
  visible,
  title = "Details",
  loading = false,
  metadata,
}) {
  const fields = useMemo(() => buildFields(metadata || {}), [metadata]);

  if (!visible) return null;

  return (
    <View style={styles.sheetRoot} pointerEvents="box-none">
      <View style={styles.grabber} />
      <View style={styles.header}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.headerSubtitle} numberOfLines={1}>
          {loading ? "Loading…" : fields.length ? `${fields.length} fields` : "No details"}
        </Text>
      </View>

      <View style={styles.content}>
        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="small" color="#fff" />
            <Text style={styles.loadingText}>Fetching metadata from backend</Text>
          </View>
        ) : fields.length ? (
          <View style={styles.fieldsWrap}>
            {fields.map((f) => (
              <View key={f.label} style={styles.fieldRow}>
                <Text style={styles.fieldLabel}>{f.label}</Text>
                <Text style={styles.fieldValue} numberOfLines={3}>
                  {String(f.value)}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyTitle}>No metadata available</Text>
            <Text style={styles.emptySubtitle}>The backend did not return any details for this item.</Text>
          </View>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  sheetRoot: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#050505",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    zIndex: 50,
    paddingBottom: 18,
    paddingTop: 6,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  grabber: {
    alignSelf: "center",
    width: 42,
    height: 5,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.22)",
    marginBottom: 10,
  },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerTitle: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "900",
  },
  headerSubtitle: {
    color: "#A1A1AA",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4,
  },
  content: {
    paddingHorizontal: 16,
  },
  loadingWrap: {
    paddingVertical: 18,
    alignItems: "center",
    gap: 10,
  },
  loadingText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  fieldsWrap: {
    gap: 10,
    paddingBottom: 4,
  },
  fieldRow: {
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.08)",
    paddingTop: 10,
    paddingBottom: 2,
  },
  fieldLabel: {
    color: "#A1A1AA",
    fontSize: 11,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  fieldValue: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "600",
    marginTop: 4,
  },
  emptyWrap: {
    paddingVertical: 18,
    alignItems: "center",
  },
  emptyTitle: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "900",
  },
  emptySubtitle: {
    marginTop: 6,
    color: "#A1A1AA",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
    maxWidth: 300,
  },
});

