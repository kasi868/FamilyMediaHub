import { Alert, Platform } from "react-native";
import { PermissionManager } from "../services/PermissionManager";
import { UPLOAD_CATEGORIES, normalizeUploadCategory } from "../utils/pickerUtils";

export default function useUploadPermissions() {
  const requestUploadPermission = async (category) => {
    const normalized = normalizeUploadCategory(category);

    if (normalized === UPLOAD_CATEGORIES.FILES) {
      const permission = await PermissionManager.requestFilePermissions();
      return permission.granted;
    }

    const permission = await PermissionManager.requestMediaPermissions();

    if (!permission.granted) {
      Alert.alert(
        "Permission required",
        Platform.OS === "ios"
          ? "Allow photo library access to select media for upload."
          : "Allow media access to select files for upload.",
        permission.permanent
          ? [
              { text: "Not Now", style: "cancel" },
              { text: "Open Settings", onPress: PermissionManager.openSettings },
            ]
          : undefined
      );
      return false;
    }

    return true;
  };

  return { requestUploadPermission };
}
