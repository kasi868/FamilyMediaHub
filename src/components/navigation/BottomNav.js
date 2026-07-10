import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { Animated, View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../../context/ThemeContext";
import { softShadow } from "../media/MediaDesign";

const triggerSelectionFeedback = () => {
  try {
    const optionalRequire = eval("require");
    const Haptics = optionalRequire("expo-haptics");
    Haptics?.selectionAsync?.();
  } catch {
    // Haptics are optional; navigation should stay instant when unavailable.
  }
};

const tabs = [
  { id: "Gallery", icon: "images-outline", activeIcon: "images", label: "Gallery" },
  { id: "Images", icon: "image-outline", activeIcon: "image", label: "Images" },
  { id: "Videos", icon: "videocam-outline", activeIcon: "videocam", label: "Videos" },
  { id: "Files", icon: "folder-outline", activeIcon: "folder", label: "Files" },
  { id: "BackupSettings", icon: "cloud-upload-outline", activeIcon: "cloud-upload", label: "Backup" },
];

const mediaTabIds = new Set(["Gallery", "Images", "Videos", "Files"]);

const getFocusedTab = (activeTab, state) => {
  if (activeTab) {
    return activeTab;
  }

  const activeRoute = state?.routes?.[state.index];

  if (activeRoute?.name === "Gallery") {
    return activeRoute.params?.mediaTab || "Gallery";
  }

  return activeRoute?.name;
};

const NavTabButton = memo(function NavTabButton({
  isActive,
  navigation,
  tab,
  theme,
  isOnGalleryRoute,
}) {
  const activeProgress = useRef(new Animated.Value(isActive ? 1 : 0)).current;

  useEffect(() => {
    Animated.spring(activeProgress, {
      toValue: isActive ? 1 : 0,
      damping: 17,
      stiffness: 220,
      mass: 0.75,
      useNativeDriver: true,
    }).start();
  }, [activeProgress, isActive]);

  const handlePress = useCallback(() => {
    if (!isActive) {
      triggerSelectionFeedback();
      if (mediaTabIds.has(tab.id)) {
        if (isOnGalleryRoute) {
          navigation.setParams({ mediaTab: tab.id });
        } else {
          navigation.jumpTo("Gallery", { mediaTab: tab.id });
        }
      } else {
        navigation.navigate(tab.id);
      }
    }
  }, [isActive, navigation, tab.id, isOnGalleryRoute]);

  const scale = activeProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.06],
  });
  const translateY = activeProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -2],
  });

  return (
    <TouchableOpacity
      style={styles.navItem}
      onPress={handlePress}
      activeOpacity={0.82}
    >
      <Animated.View
        style={[
          styles.navPill,
          isActive && { backgroundColor: theme.iconBg },
          { transform: [{ scale }, { translateY }] },
        ]}
      >
        <Ionicons
          name={isActive ? tab.activeIcon : tab.icon}
          size={21}
          color={isActive ? theme.primary : theme.subText}
        />
        <Text
          style={[
            styles.navText,
            { color: isActive ? theme.primary : theme.subText },
          ]}
        >
          {tab.label}
        </Text>
      </Animated.View>
    </TouchableOpacity>
  );
});

const BottomNav = memo(function BottomNav({ activeTab, navigation: tabNavigation, state }) {
  const fallbackNavigation = useNavigation();
  const navigation = tabNavigation || fallbackNavigation;
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const focusedTab = useMemo(() => getFocusedTab(activeTab, state), [activeTab, state]);
  const currentRouteName = useMemo(() => state?.routes?.[state.index]?.name, [state]);
  const isOnGalleryRoute = currentRouteName === "Gallery";

  const bottomNavStyle = useMemo(
    () => [
      styles.bottomNav,
      softShadow,
      {
        backgroundColor: theme.isDark ? "#111827" : "#ffffff",
        bottom: Math.max(insets.bottom, 10),
      },
    ],
    [insets.bottom, theme.isDark]
  );

  return (
    <View style={bottomNavStyle}>
      {tabs.map((tab) => {
        const isActive =
          focusedTab === tab.id ||
          (tab.id === "BackupSettings" && focusedTab === "BackupDashboard");
        return (
          <NavTabButton
            key={tab.id}
            isActive={isActive}
            navigation={navigation}
            tab={tab}
            theme={theme}
            isOnGalleryRoute={isOnGalleryRoute}
          />
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  bottomNav: {
    position: "absolute",
    left: 14,
    right: 14,
    flexDirection: "row",
    justifyContent: "space-around",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 8,
    backgroundColor: "#fff",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.58)",
    shadowColor: "#111827",
    shadowOpacity: 0.14,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 14,
    zIndex: 40,
  },
  navItem: {
    flex: 1,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
  },
  navPill: {
    minWidth: 58,
    minHeight: 48,
    paddingHorizontal: 8,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  navItemDisabled: {
    opacity: 0.55,
  },
  navText: {
    fontSize: 9,
    fontWeight: "800",
  },
});

export default BottomNav;
