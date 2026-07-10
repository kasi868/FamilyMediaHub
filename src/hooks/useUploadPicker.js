import { Alert } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import useUploadPermissions from "./useUploadPermissions";
import {
  filePickerMimeTypes,
  getPickerMediaTypes,
  normalizePickerAssets,
  normalizeUploadCategory,
  UPLOAD_CATEGORIES,
} from "../utils/pickerUtils";

export default function useUploadPicker() {
  const { requestUploadPermission } = useUploadPermissions();

  const pickUploadFiles = async (category, options = {}) => {
    const normalized = normalizeUploadCategory(category);
    if (!options.skipPermission) {
      const hasPermission = await requestUploadPermission(normalized);
      if (!hasPermission) return [];
    }

    if (normalized === UPLOAD_CATEGORIES.FILES) {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: true,
        type: options.allowAllFiles ? "*/*" : filePickerMimeTypes,
      });

      const rawAssets =
        !result.canceled && Array.isArray(result.assets)
          ? result.assets
          : result.type === "success" && result.uri
          ? [result]
          : [];
      const files = normalizePickerAssets(rawAssets, normalized);

      if (rawAssets.length && !files.length) {
        Alert.alert("Unsupported file", "Choose a PDF, Office document, text/CSV/RTF file, or archive.");
      }

      return files;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: getPickerMediaTypes(normalized),
      allowsMultipleSelection: true,
      quality: 1,
      videoQuality: ImagePicker.UIImagePickerControllerQualityType?.High,
    });

    if (result.canceled || !result.assets?.length) {
      return [];
    }

    const files = normalizePickerAssets(result.assets, normalized);
    if (!files.length) {
      Alert.alert(
        "Unsupported media",
        normalized === UPLOAD_CATEGORIES.VIDEOS
          ? "Choose a supported video file."
          : "Choose a supported image file."
      );
    }

    return files;
  };

  return { pickUploadFiles };
}
