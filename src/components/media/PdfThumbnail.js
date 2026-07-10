import React, { memo, useEffect, useMemo, useState } from "react";
import { Image, NativeModules, Platform, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system/legacy";
import { WebView } from "react-native-webview";

const getPdfThumbnailHtml = ({ uri, base64, headers = {} } = {}) => {
  const sourceConfig = base64
    ? `{ data: base64ToUint8Array(${JSON.stringify(base64)}), disableWorker: true }`
    : `{ url: ${JSON.stringify(uri)}, httpHeaders: ${JSON.stringify(headers)}, disableWorker: true }`;

  return `<!DOCTYPE html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>
      body,html{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#f3f4f6}
      canvas{width:100%;height:100%;object-fit:cover;background:#fff}
      #fallback{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font:700 18px sans-serif;color:#dc2626}
    </style>
  </head>
  <body>
    <div id="fallback">PDF</div>
    <canvas id="page"></canvas>
    <script>
      function base64ToUint8Array(value) {
        const raw = atob(value || "");
        const bytes = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index += 1) {
          bytes[index] = raw.charCodeAt(index);
        }
        return bytes;
      }

      function renderPdfThumb() {
        if (!window.pdfjsLib) {
          document.getElementById("page").style.display = "none";
          return;
        }

        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "";
        window.pdfjsLib.getDocument(${sourceConfig}).promise
          .then(function(pdf){ return pdf.getPage(1); })
          .then(function(page){
          document.getElementById("fallback").style.display = "none";
          const base = page.getViewport({ scale: 1 });
          const scale = Math.max(window.innerWidth / base.width, window.innerHeight / base.height);
          const viewport = page.getViewport({ scale });
          const canvas = document.getElementById("page");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          return page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        })
        .catch(function(){ document.getElementById("page").style.display = "none"; });
      }
    </script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.122/pdf.min.js" onload="renderPdfThumb()" onerror="document.getElementById('page').style.display='none'"></script>
  </body>
</html>`;
};

const sanitizePdfCacheName = (value) =>
  String(value || "thumb.pdf").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100) || "thumb.pdf";

const nativeThumbnailCache = new Map();

const getNativePdfRenderer = () =>
  Platform.OS === "android" ? NativeModules?.FamilyPdfRenderer : null;

const getLocalPdfForThumbnail = async (uri, token) => {
  if (!uri) {
    return "";
  }

  if (!uri.startsWith("http://") && !uri.startsWith("https://")) {
    return uri;
  }

  const target = `${FileSystem.cacheDirectory || ""}pdf-thumb-native-${sanitizePdfCacheName(uri)}`;
  const cached = await FileSystem.getInfoAsync(target, { size: true });

  if (cached.exists && Number(cached.size || 0) > 0) {
    return target;
  }

  const downloaded = await FileSystem.downloadAsync(uri, target, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });

  return downloaded?.uri || target;
};

const renderNativePdfThumbnail = async (uri, token) => {
  const renderer = getNativePdfRenderer();

  if (!renderer?.render || !uri) {
    return null;
  }

  const cacheKey = `${uri}:${token ? "auth" : "public"}`;
  const cached = nativeThumbnailCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const localUri = await getLocalPdfForThumbnail(uri, token);
  const outputName = sanitizePdfCacheName(uri).replace(/\.pdf$/i, "");
  const pageUris = await renderer.render(localUri, `thumb-${outputName}`);
  const firstPageUri = Array.isArray(pageUris) ? pageUris[0] : pageUris?.[0];

  if (firstPageUri) {
    nativeThumbnailCache.set(cacheKey, firstPageUri);
    return firstPageUri;
  }

  return null;
};

const readThumbnailPdfAsBase64 = async (uri, token) => {
  if (!uri) {
    return "";
  }

  if (uri.startsWith("http://") || uri.startsWith("https://")) {
    const target = `${FileSystem.cacheDirectory || ""}pdf-thumb-${Date.now()}-${sanitizePdfCacheName(uri)}`;
    const downloaded = await FileSystem.downloadAsync(uri, target, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    return FileSystem.readAsStringAsync(downloaded?.uri || target, {
      encoding: FileSystem.EncodingType.Base64,
    });
  }

  return FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
};

const PdfThumbnail = memo(function PdfThumbnail({ uri, token, style }) {
  const [html, setHtml] = useState("");
  const [imageUri, setImageUri] = useState("");

  useEffect(() => {
    let isCancelled = false;

    const prepareThumbnail = async () => {
      try {
        const nativeImageUri = await renderNativePdfThumbnail(uri, token);
        if (!isCancelled && nativeImageUri) {
          setImageUri(nativeImageUri);
          setHtml("");
          return;
        }
      } catch {
        // Fall back to the WebView/PDF.js renderer below.
      }

      try {
        const base64 = await readThumbnailPdfAsBase64(uri, token);
        if (!isCancelled && base64) {
          setHtml(getPdfThumbnailHtml({ base64 }));
        }
      } catch {
        if (!isCancelled && uri?.startsWith?.("http")) {
          const headers = token ? { Authorization: `Bearer ${token}` } : {};
          setHtml(getPdfThumbnailHtml({ uri, headers }));
        }
      }
    };

    setHtml("");
    setImageUri("");
    prepareThumbnail();

    return () => {
      isCancelled = true;
    };
  }, [uri, token]);

  const fallback = useMemo(
    () => (
      <View style={[style, styles.fallback]}>
        <Ionicons name="document-text" size={34} color="#DC2626" />
      </View>
    ),
    [style]
  );

  if (!uri) {
    return fallback;
  }

  if (Platform.OS === "ios" && !imageUri) {
    return fallback;
  }

  if (imageUri) {
    return <Image source={{ uri: imageUri }} style={style} resizeMode="cover" />;
  }

  if (!html) {
    return fallback;
  }

  return (
    <WebView
      originWhitelist={["*"]}
      source={{ html }}
      style={style}
      javaScriptEnabled
      domStorageEnabled
      scrollEnabled={false}
      pointerEvents="none"
    />
  );
});

export default PdfThumbnail;

const styles = StyleSheet.create({
  fallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FEE2E2",
  },
});
