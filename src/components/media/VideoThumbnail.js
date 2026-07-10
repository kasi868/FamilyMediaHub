import React, { useEffect, useState, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import CachedImage from "./CachedImage";
import { getVideoThumbnailSource } from "../../utils/media";
import { getOrCreateVideoThumbnailUri } from "../../utils/videoThumbnails";
import { formatDuration, MediaBadge } from "./MediaDesign";
import { useAuth } from "../../hooks/useAuth";

function VideoFallback({ style }) {
  return (
    <View style={[styles.media, styles.fallback, style]}>
      <Ionicons name="videocam" size={26} color="#BFDBFE" />
    </View>
  );
}

export default function VideoThumbnail({
  item,
  style,
  thumbnailUri,
  showDuration = false,
  small = false,
}) {
  const { authToken } = useAuth();
  const remoteThumbSource = useMemo(() => {
    if (thumbnailUri) return { uri: thumbnailUri };
    return getVideoThumbnailSource(item, authToken);
  }, [item, thumbnailUri, authToken]);

  const [generatedThumb, setGeneratedThumb] = useState(null);
  const [remoteThumbLoadFailed, setRemoteThumbLoadFailed] = useState(false);

  useEffect(() => {
    setRemoteThumbLoadFailed(false);
  }, [remoteThumbSource?.uri, item?.id]);

  useEffect(() => {
    let isMounted = true;

    if (remoteThumbSource?.uri && !remoteThumbLoadFailed) {
      setGeneratedThumb(null);
      return () => {
        isMounted = false;
      };
    }

    if (!item) {
      return () => {
        isMounted = false;
      };
    }

    getOrCreateVideoThumbnailUri(item, null, {
      token: authToken,
      allowRemoteDownload: remoteThumbLoadFailed,
    }).then((uri) => {
      if (!isMounted) return;
      setGeneratedThumb((current) => (current === uri ? current : uri));
    });

    return () => {
      isMounted = false;
    };
  }, [item, remoteThumbSource?.uri, remoteThumbLoadFailed, authToken]);

  const displaySource =
    generatedThumb
      ? { uri: generatedThumb }
      : !remoteThumbLoadFailed
      ? remoteThumbSource
      : null;
  const durationSeconds = Number(item?.duration ?? item?.duration_seconds ?? item?.durationSeconds ?? 0);

  return (
    <View style={[styles.container, style]}>
      {displaySource ? (
        <CachedImage
          source={displaySource}
          style={styles.media}
          resizeMode="cover"
          placeholder={generatedThumb ? remoteThumbSource : undefined}
          onError={() => setRemoteThumbLoadFailed(true)}
        />
      ) : (
        <VideoFallback />
      )}

      <View style={styles.overlay}>
        <View style={[styles.playBadge, small && styles.playBadgeSmall]}>
          <Ionicons name={small ? "play" : "play-sharp"} size={small ? 12 : 20} color="#fff" />
        </View>
      </View>

      {showDuration && durationSeconds > 0 && (
        <MediaBadge icon="time-outline">
          {formatDuration(durationSeconds)}
        </MediaBadge>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
    backgroundColor: "#111827",
  },
  media: {
    width: "100%",
    height: "100%",
  },
  fallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.24)",
  },
  playBadge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.48)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.38)",
  },
  playBadgeSmall: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
});
