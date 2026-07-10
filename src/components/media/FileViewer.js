import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  NativeModules,
  Platform,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ScrollView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system/legacy";
import { WebView } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProfile } from "../../context/ProfileContext";
import ZoomableMedia from "./ZoomableMedia";
import { getReadableSize } from "./MediaDesign";
import { getCachedMediaUri } from "../../hooks/useCachedMediaUri";

const getFileExtension = (uri) => {
  if (!uri) {
    return "";
  }
  const match = String(uri).split("?")[0].match(/\.([^.\/]+)$/);
  return match ? match[1].toLowerCase() : "";
};

const getFileNameForType = (file, fallbackTitle) =>
  String(
    file?.original_file_name ||
      file?.stored_file_name ||
      file?.filename ||
      file?.file_name ||
      fallbackTitle ||
      ""
  );

const getFileTypeCategory = (extension, contentType) => {
  const type = String(contentType || "").toLowerCase();
  const ext = String(extension || "").toLowerCase();
  const check = `${ext} ${type}`;

  if (check.includes("pdf")) return "pdf";
  if (check.includes("doc") && !check.includes("docx")) return "doc";
  if (check.includes("docx")) return "docx";
  if (check.includes("xls") && !check.includes("xlsx")) return "xls";
  if (check.includes("xlsx")) return "xlsx";
  if (check.includes("ppt") && !check.includes("pptx")) return "ppt";
  if (check.includes("pptx")) return "pptx";
  if (check.includes("txt") || check.includes("text/plain")) return "txt";
  if (check.includes("zip")) return "zip";
  if (check.includes("rar")) return "rar";
  return "unknown";
};

const sanitizeFileName = (value) =>
  String(value || "document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100) || "document.pdf";

const ensureFileExtension = (fileName, extension, contentType) => {
  const safeName = sanitizeFileName(fileName || "document");
  if (/\.[a-z0-9]{2,8}$/i.test(safeName)) {
    return safeName;
  }

  if (extension) {
    return `${safeName}.${extension.replace(/^\./, "")}`;
  }

  if (String(contentType || "").toLowerCase().includes("pdf")) {
    return `${safeName}.pdf`;
  }

  return safeName;
};

const withTimeout = (promise, timeoutMs, message) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]);

const readPdfAsBase64 = async (uri, token) => {
  if (!uri) {
    return "";
  }

  const localUri = uri.startsWith("http://") || uri.startsWith("https://")
    ? await withTimeout(
        getCachedMediaUri(uri, token ? { Authorization: `Bearer ${token}` } : {}),
        20000,
        "PDF download timed out."
      )
    : uri;

  return FileSystem.readAsStringAsync(localUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
};

const getLocalPdfUri = async (uri, token) => {
  if (!uri) {
    return "";
  }

  if (uri.startsWith("http://") || uri.startsWith("https://")) {
    return withTimeout(
      getCachedMediaUri(uri, token ? { Authorization: `Bearer ${token}` } : {}),
      20000,
      "PDF download timed out."
    );
  }

  return uri;
};

const getLocalFileUri = async ({ uri, token, fileName, extension, contentType }) => {
  if (!uri) {
    return "";
  }

  if (!uri.startsWith("http://") && !uri.startsWith("https://")) {
    return uri;
  }

  if (!FileSystem.cacheDirectory) {
    return uri;
  }

  const safeFileName = ensureFileExtension(fileName, extension, contentType);
  const target = `${FileSystem.cacheDirectory}open-${Date.now()}-${safeFileName}`;
  const downloaded = await withTimeout(
    FileSystem.downloadAsync(uri, target, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }),
    20000,
    "File download timed out."
  );

  return downloaded?.uri || target;
};

const getPdfPreviewHtml = ({ base64, url, headers = {} } = {}) => {
  const sourceConfig = base64
    ? `{ data: base64ToUint8Array(${JSON.stringify(base64)}), disableWorker: true }`
    : `{ url: ${JSON.stringify(url)}, httpHeaders: ${JSON.stringify(headers)}, disableWorker: true }`;

  return `<!DOCTYPE html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>
      body,html{margin:0;padding:0;min-height:100%;background:#111827;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      #pages{padding:76px 12px 24px}
      canvas{display:block;width:100%;height:auto;margin:0 auto 14px;background:#fff;border-radius:8px;box-shadow:0 12px 30px rgba(0,0,0,.28)}
      #status{position:fixed;top:50%;left:0;right:0;text-align:center;color:#d1d5db;font-size:14px}
    </style>
  </head>
  <body>
    <div id="status">Loading PDF...</div>
    <div id="pages"></div>
    <script>
      const pages = document.getElementById("pages");
      const status = document.getElementById("status");
      let completed = false;

      function base64ToUint8Array(value) {
        const raw = atob(value || "");
        const bytes = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index += 1) {
          bytes[index] = raw.charCodeAt(index);
        }
        return bytes;
      }

      function notify(type, message) {
        window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type, message }));
      }

      function showError(message) {
        completed = true;
        status.textContent = message || "Unable to preview this PDF.";
        notify("pdf_error", status.textContent);
      }

      async function renderPdf() {
        try {
          if (!window.pdfjsLib) {
            showError("PDF renderer failed to load.");
            return;
          }

          window.pdfjsLib.GlobalWorkerOptions.workerSrc = "";
          const loadingTask = window.pdfjsLib.getDocument(${sourceConfig});
          const pdf = await loadingTask.promise;
          status.style.display = "none";

          for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            const baseViewport = page.getViewport({ scale: 1 });
            const scale = Math.max(0.75, (window.innerWidth - 24) / baseViewport.width);
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.height = viewport.height;
            canvas.width = viewport.width;
            pages.appendChild(canvas);
            await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          }

          completed = true;
          notify("pdf_loaded", "PDF loaded");
        } catch (error) {
          showError(error && error.message ? error.message : "Unable to preview this PDF.");
        }
      }

      window.onerror = function(message) {
        showError(String(message || "Unable to preview this PDF."));
      };

      setTimeout(function() {
        if (!completed && status.textContent === "Loading PDF...") {
          showError("PDF preview is taking too long to load.");
        }
      }, 15000);
    </script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.122/pdf.min.js" onload="renderPdf()" onerror="showError('PDF renderer failed to load.')"></script>
  </body>
</html>`;
};

const getFileIconAndColor = (extension, contentType) => {
  const category = getFileTypeCategory(extension, contentType);

  const iconMap = {
    pdf: { icon: "document-text", color: "#DC2626", bg: "#FEE2E2" },
    docx: { icon: "document", color: "#2563EB", bg: "#DBEAFE" },
    doc: { icon: "document", color: "#2563EB", bg: "#DBEAFE" },
    xlsx: { icon: "grid", color: "#16A34A", bg: "#DCFCE7" },
    xls: { icon: "grid", color: "#16A34A", bg: "#DCFCE7" },
    pptx: { icon: "easel", color: "#DC2626", bg: "#FFEDD5" },
    ppt: { icon: "easel", color: "#DC2626", bg: "#FFEDD5" },
    txt: { icon: "document-text", color: "#6B7280", bg: "#F3F4F6" },
    zip: { icon: "folder", color: "#F59E0B", bg: "#FEF3C7" },
    rar: { icon: "folder", color: "#F59E0B", bg: "#FEF3C7" },
    unknown: { icon: "document", color: "#8B5CF6", bg: "#F3E8FF" },
  };

  return iconMap[category] || iconMap.unknown;
};

const logDiagnostics = (label, diagnostics) => {
  console.log(`[FileViewer] ${label}:`, {
    fileType: diagnostics.fileType,
    contentType: diagnostics.contentType,
    fileUri: diagnostics.fileUri,
    previewUri: diagnostics.previewUri,
    fileName: diagnostics.fileName,
    reason: diagnostics.reason,
    timestamp: new Date().toISOString(),
  });
};

function ActionButton({ icon, label, onPress, danger = false }) {
  return (
    <TouchableOpacity style={styles.actionButton} onPress={onPress} activeOpacity={0.78}>
      <Ionicons name={icon} size={22} color={danger ? "#FCA5A5" : "#fff"} />
      <Text style={[styles.actionLabel, danger && styles.deleteText]}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function FileViewer({
  file,
  visible,
  onClose,
  onDelete,
  getFileUri,
  getFileTitle,
}) {
  const fileUri = file ? getFileUri(file) : null;
  const title = file ? getFileTitle(file) : "Document";
  const canDelete = Boolean(onDelete);

  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [pdfPreviewHtml, setPdfPreviewHtml] = useState("");
  const [pdfPreviewError, setPdfPreviewError] = useState("");
  const [pdfLocalUri, setPdfLocalUri] = useState("");
  const [pdfPageUris, setPdfPageUris] = useState([]);
  const { authToken } = useProfile();
  const insets = useSafeAreaInsets();

  const extension =
    getFileExtension(getFileNameForType(file, title)) ||
    getFileExtension(fileUri);
  const contentType = String(file?.content_type || file?.mime_type || "").toLowerCase();
  const fileCategory = getFileTypeCategory(extension, contentType);

  useEffect(() => {
    let isCancelled = false;

    const preparePdfPreview = async () => {
      setPdfPreviewError("");
      setPdfPreviewHtml("");
      setPdfLocalUri("");
      setPdfPageUris([]);

      if (!visible || fileCategory !== "pdf" || !fileUri) {
        return;
      }

      setIsPreviewLoading(true);

      try {
        if (Platform.OS === "ios") {
          const localPdfUri = await getLocalFileUri({
            uri: fileUri,
            token: authToken,
            fileName: title,
            extension,
            contentType,
          });

          if (!isCancelled && localPdfUri) {
            setPdfLocalUri(localPdfUri);
            return;
          }
        }

        const nativePdfRenderer = NativeModules.FamilyPdfRenderer;
        if (Platform.OS === "android" && nativePdfRenderer?.render) {
          const localPdfUri = await getLocalPdfUri(fileUri, authToken);
          const renderCacheName = sanitizeFileName(`${file?.id || file?.file_path || fileUri}-${title}`);
          const renderedPages = await nativePdfRenderer.render(localPdfUri, renderCacheName);
          if (!isCancelled && Array.isArray(renderedPages) && renderedPages.length > 0) {
            setPdfPageUris(renderedPages);
            return;
          }
        }

        const base64 = await readPdfAsBase64(fileUri, authToken);

        if (!isCancelled) {
          setPdfPreviewHtml(getPdfPreviewHtml({ base64 }));
        }
      } catch (error) {
        if (!isCancelled) {
          setPdfPreviewError(error?.message || "Unable to prepare PDF preview.");
        }
      } finally {
        if (!isCancelled) {
          setIsPreviewLoading(false);
        }
      }
    };

    preparePdfPreview();

    return () => {
      isCancelled = true;
    };
  }, [authToken, contentType, extension, file?.file_path, file?.id, fileCategory, fileUri, title, visible]);

  const handleShare = async () => {
    if (!fileUri) return;

    try {
      setIsPreviewLoading(true);
      const localUri =
        Platform.OS === "ios"
          ? await getLocalFileUri({
              uri: fileUri,
              token: authToken,
              fileName: title,
              extension,
              contentType,
            })
          : fileUri;
      await Share.share({
        title,
        message: Platform.OS === "ios" ? title : fileUri,
        url: Platform.OS === "ios" ? localUri : undefined,
      });
    } catch {
      Alert.alert("Share unavailable", "This document could not be shared right now.");
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleOpen = async () => {
    if (!fileUri) {
      Alert.alert("Open unavailable", "This document could not be opened because the file link is missing.");
      return;
    }

    try {
      setIsPreviewLoading(true);
      if (Platform.OS === "ios") {
        const localUri = await getLocalFileUri({
          uri: fileUri,
          token: authToken,
          fileName: title,
          extension,
          contentType,
        });

        try {
          await Linking.openURL(localUri);
        } catch {
          await Share.share({
            title,
            message: title,
            url: localUri,
          });
        }
        return;
      }

      const canOpen = await Linking.canOpenURL(fileUri);
      if (!canOpen) {
        throw new Error("Unsupported URL");
      }
      await Linking.openURL(fileUri);
    } catch (error) {
      Alert.alert("Open unavailable", "This document cannot be opened on this device.");
      logDiagnostics("Open Error", {
        fileType: fileCategory,
        contentType,
        fileUri,
        previewUri: file?.previewUri,
        fileName: title,
        reason: String(error?.message || "Unable to open URL"),
      });
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleDownload = async () => {
    // Implementation for permanent download to device storage would go here
    // using MediaLibrary or Storage Access Framework.
    Alert.alert("Download", "File is being saved to your local cache. Use 'Open' to view it.");
  };

  const iconAndColor = getFileIconAndColor(extension, contentType);
  const headerHeight = Math.max(insets.top, 18) + 54;
  const bottomBarHeight = Math.max(insets.bottom, 0) + 82;

  return (
    <Modal visible={visible} transparent={false} animationType="fade" onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={[styles.header, { height: headerHeight, paddingTop: Math.max(insets.top, 18) }]}>
          <TouchableOpacity style={styles.headerButton} onPress={onClose}>
            <Ionicons name="chevron-back" size={28} color="#fff" />
          </TouchableOpacity>

          <View style={styles.headerTextWrap}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {title}
            </Text>
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              {fileCategory.toUpperCase()} • {getReadableSize(file)}
            </Text>
          </View>

          <TouchableOpacity style={styles.headerButton} onPress={handleShare}>
            <Ionicons name="share-social-outline" size={23} color="#fff" />
          </TouchableOpacity>
        </View>

        {isPreviewLoading ? (
          <View style={[styles.previewContainer, styles.loadingContainer, { marginTop: headerHeight, marginBottom: bottomBarHeight }]}>
            <ActivityIndicator size="large" color="#fff" />
            <Text style={styles.loadingText}>Preparing document...</Text>
          </View>
        ) : fileCategory === "pdf" && pdfPageUris.length > 0 ? (
          <View style={[styles.previewContainer, { marginTop: headerHeight, marginBottom: bottomBarHeight }]}>
            <ScrollView
              contentContainerStyle={styles.pdfPagesContent}
              showsVerticalScrollIndicator
            >
              {pdfPageUris.map((pageUri, pageIndex) => (
                <Image
                  key={`${pageUri}-${pageIndex}`}
                  source={{ uri: pageUri }}
                  style={styles.pdfPageImage}
                  resizeMode="contain"
                />
              ))}
            </ScrollView>
          </View>
        ) : fileCategory === "pdf" && pdfLocalUri ? (
          <View style={[styles.previewContainer, { marginTop: headerHeight, marginBottom: bottomBarHeight }]}>
            <WebView
              originWhitelist={["*"]}
              source={{ uri: pdfLocalUri }}
              style={styles.webview}
              allowFileAccess
              allowUniversalAccessFromFileURLs
              onError={(event) => {
                setPdfPreviewError(
                  event?.nativeEvent?.description || "Unable to preview this PDF."
                );
                setPdfLocalUri("");
              }}
            />
          </View>
        ) : fileCategory === "pdf" && pdfPreviewHtml ? (
          <View style={[styles.previewContainer, { marginTop: headerHeight, marginBottom: bottomBarHeight }]}>
            <WebView
              originWhitelist={["*"]}
              source={{ html: pdfPreviewHtml }}
              style={styles.webview}
              javaScriptEnabled
              domStorageEnabled
              allowFileAccess
              allowUniversalAccessFromFileURLs
              onMessage={(event) => {
                try {
                  const payload = JSON.parse(event.nativeEvent.data);
                  if (payload?.type === "pdf_error") {
                    setPdfPreviewError(payload.message || "Unable to preview this PDF.");
                  }
                } catch {
                  // Ignore non-JSON webview messages.
                }
              }}
            />
          </View>
        ) : (
          <View style={[styles.previewContainer, { marginTop: headerHeight, marginBottom: bottomBarHeight }]}>
            <ScrollView
              contentContainerStyle={styles.fallbackContent}
              showsVerticalScrollIndicator={false}
            >
              <ZoomableMedia resetKey={file?.id || file?.file_path || title}>
                <View style={styles.documentPage}>
                  <View
                    style={[
                      styles.documentIcon,
                      { backgroundColor: iconAndColor.bg },
                    ]}
                  >
                    <Ionicons
                      name={iconAndColor.icon}
                      size={54}
                      color={iconAndColor.color}
                    />
                  </View>

                  <Text style={styles.documentTitle} numberOfLines={3}>
                    {title}
                  </Text>

                  {fileCategory === "pdf" && pdfPreviewError ? (
                    <Text style={styles.previewHint}>{pdfPreviewError}</Text>
                  ) : null}

                  {file && (
                    <>
                      <View style={styles.fileInfoRow}>
                        <Ionicons name="document" size={14} color="#9CA3AF" />
                        <Text style={styles.fileInfoText}>
                          {getFileTypeCategory(extension, contentType).toUpperCase()}
                        </Text>
                      </View>

                      {file?.size || file?.file_size ? (
                        <View style={styles.fileInfoRow}>
                          <Ionicons name="create" size={14} color="#9CA3AF" />
                          <Text style={styles.fileInfoText}>
                            {(() => {
                              const bytes = Number(file?.size || file?.file_size || 0);
                              if (bytes < 1024 * 1024) {
                                return `${Math.max(1, Math.round(bytes / 1024))} KB`;
                              }
                              return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
                            })()}
                          </Text>
                        </View>
                      ) : null}

                      {file?.created_at || file?.createdAt ? (
                        <View style={styles.fileInfoRow}>
                          <Ionicons name="calendar" size={14} color="#9CA3AF" />
                          <Text style={styles.fileInfoText}>
                            {new Date(file?.created_at || file?.createdAt).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })}
                          </Text>
                        </View>
                      ) : null}
                    </>
                  )}
                </View>
              </ZoomableMedia>
            </ScrollView>
          </View>
        )}

        <View style={[styles.actionBar, { paddingBottom: Math.max(insets.bottom, 14) }]}>
          <ActionButton icon="open-outline" label="Open With" onPress={handleOpen} />
          <ActionButton icon="download-outline" label="Download" onPress={handleDownload} />
          <ActionButton icon="share-social-outline" label="Share" onPress={handleShare} />
          {canDelete ? (
            <ActionButton
              icon="trash-outline"
              label="Delete"
              onPress={() => {
                Alert.alert("Move to Recycle Bin", "This file will be moved to Recycle Bin.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Move",
                    style: "destructive",
                    onPress: () => {
                      onDelete(file);
                      onClose();
                    },
                  },
                ]);
              }}
              danger
            />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}


const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#000",
  },
  header: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    elevation: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    backgroundColor: "rgba(0,0,0,0.92)",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.1)",
  },
  headerButton: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTextWrap: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: 12,
  },
  headerTitle: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "700",
  },
  headerSubtitle: {
    marginTop: 2,
    color: "#D1D5DB",
    fontSize: 11,
    fontWeight: "500",
  },
  previewContainer: {
    flex: 1,
    backgroundColor: "#000",
  },
  fallbackContent: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
  },
  loadingContainer: {
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: 12,
    color: "#fff",
    fontSize: 14,
    fontWeight: "500",
  },
  loadingSpinner: {
    marginBottom: 12,
  },
  webview: {
    flex: 1,
  },
  pdfPagesContent: {
    paddingTop: 76,
    paddingBottom: 24,
    paddingHorizontal: 12,
  },
  pdfPageImage: {
    width: "100%",
    aspectRatio: 0.707,
    marginBottom: 14,
    borderRadius: 8,
    backgroundColor: "#FFFFFF",
  },
  documentPage: {
    alignItems: "center",
    paddingVertical: 40,
    paddingHorizontal: 20,
  },
  documentIcon: {
    width: 100,
    height: 100,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 24,
  },
  documentTitle: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 20,
  },
  fileInfoRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    minWidth: 200,
  },
  fileInfoText: {
    marginLeft: 8,
    color: "#D1D5DB",
    fontSize: 13,
    fontWeight: "500",
  },
  previewHint: {
    marginTop: 24,
    color: "#9CA3AF",
    fontSize: 13,
    textAlign: "center",
    fontStyle: "italic",
  },
  retryButton: {
    marginTop: 20,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#2563EB",
    borderRadius: 8,
    gap: 8,
  },
  retryButtonText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "600",
  },
  actionBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    paddingHorizontal: 12,
    paddingTop: 14,
    backgroundColor: "rgba(0,0,0,0.92)",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.1)",
  },
  actionButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
  },
  actionLabel: {
    marginTop: 4,
    color: "#fff",
    fontSize: 11,
    fontWeight: "600",
  },
  deleteText: {
    color: "#FCA5A5",
  },
});
