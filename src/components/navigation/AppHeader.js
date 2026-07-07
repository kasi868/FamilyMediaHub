import React, { memo } from "react";
import { Image, StyleSheet, Text, TouchableOpacity, View, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SCREEN_HORIZONTAL_PADDING } from "../../theme/spacing";
import { useTheme } from "../../context/ThemeContext";
import { softShadow } from "../media/MediaDesign";
import ThemedAvatar from "../common/ThemedAvatar";
import logo from "../../../assets/logo.png";

const AppHeader = ({
  title,
  onMenuPress,
  leftIcon = "menu",
  onProfilePress,
  avatarUri,
  avatarName,
}) => {
  const { theme } = useTheme();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const onNotificationPress = () => navigation.navigate("Notifications");

  return (
    <View
      style={[
        styles.header,
        {
          backgroundColor: theme.header,
          paddingTop: insets.top + (Platform.OS === 'ios' ? 0 : 4),
          paddingBottom: 8,
        },
      ]}
    >
      {/* Left Cluster */}
      <View style={styles.leftCluster}>
        <TouchableOpacity style={styles.headerButton} onPress={onMenuPress} activeOpacity={0.82}>
          <Ionicons name={leftIcon} size={24} color={theme.primary} />
        </TouchableOpacity>
      </View>

      {/* Center Cluster */}
      <View style={styles.titleWrap}>
        <View style={[styles.brandMark, softShadow]}>
          <Image source={logo} style={styles.brandLogo} resizeMode="contain" />
        </View>
        <View style={styles.titleCopy}>
          <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1} ellipsizeMode="tail">
            {title}
          </Text>
        </View>
      </View>

      {/* Right Cluster */}
      <View style={styles.rightCluster}>
        <TouchableOpacity
          style={[styles.headerButton, styles.bellButton]}
          onPress={onNotificationPress}
          activeOpacity={0.82}
        >
          <Ionicons name="notifications-outline" size={24} color={theme.primary} />
          <View style={styles.notificationDot} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerButton} onPress={onProfilePress} activeOpacity={0.85}>
          <ThemedAvatar uri={avatarUri} name={avatarName} style={styles.avatar} />
        </TouchableOpacity>
      </View>
    </View>
  );
};

export default memo(AppHeader);

const styles = StyleSheet.create({
  header: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: SCREEN_HORIZONTAL_PADDING,
  },
  leftCluster: {
    justifyContent: "center",
    alignItems: "flex-start",
  },
  headerButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  titleWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    marginLeft: 8,
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: 11,
    backgroundColor: "#4C1DFF",
    alignItems: "center",
    justifyContent: "center",
  },
  brandLogo: {
    width: 30,
    height: 30,
  },
  titleCopy: {
    flex: 1,
    marginLeft: 12,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "900",
    color: "#111827",
    textAlign: "left",
  },

  rightCluster: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 0,
  },
  bellButton: {
    position: "relative",
  },
  notificationDot: {
    position: "absolute",
    right: 12,
    top: 12,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#FF3D7F",
    borderWidth: 1,
    borderColor: "#FFFFFF",
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
  },
});
