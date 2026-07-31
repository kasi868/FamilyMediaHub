import React from "react";
import {
  View,
  Image,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AppHeader from "../../components/navigation/AppHeader";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { borderRadius, layout, spacing, typography } from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";

const getMediaChildId = (item) =>
  item?.child_id ??
  item?.childId ??
  item?.child_profile_id ??
  item?.childProfileId ??
  null;

export default function ProfileScreen({ navigation, onOpenMenu }) {
  const {
    viewerProfile,
    mediaItems,
    children,
    logout,
    selectedChildId,
    isChildAccount,
  } = useProfile();
  const { theme } = useTheme();

  const scopedMediaItems = mediaItems.filter((item) => {
    if (!isChildAccount || !selectedChildId) {
      return true;
    }

    const itemChildId = getMediaChildId(item);
    return itemChildId !== null && String(itemChildId) === String(selectedChildId);
  });
  const imageCount = scopedMediaItems.filter((item) => item.category === "images").length;
  const videoCount = scopedMediaItems.filter((item) => item.category === "videos").length;

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <AppHeader
        title="Profile"
        onMenuPress={onOpenMenu}
        onProfilePress={() => {}} // Already on profile
        avatarUri={viewerProfile.image}
        avatarName={viewerProfile.name}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.profileSection}>
          <TouchableOpacity style={styles.imageWrapper} onPress={() => navigation.navigate("EditProfile")}>
            {viewerProfile.image ? (
              <Image source={{ uri: viewerProfile.image }} style={styles.profileImage} />
            ) : (
              <View style={[styles.profileImage, { backgroundColor: theme.iconBg }]}>
                <Ionicons name="person" size={moderateScale(40)} color={theme.primary} />
              </View>
            )}
            <View style={[styles.cameraIcon, { backgroundColor: theme.primary }]}>
              <Ionicons name="camera-outline" size={moderateScale(14)} color="#fff" />
            </View>
          </TouchableOpacity>

          <Text style={[styles.name, { color: theme.text }]}>{viewerProfile.name}</Text>
          <Text style={[styles.email, { color: theme.subText }]}>
            {viewerProfile.email || "No email available"}
          </Text>
        </View>

        <View style={styles.statsRow}>
          <StatItem number={String(imageCount)} label="Photos" theme={theme} />
          <StatItem number={String(videoCount)} label="Videos" theme={theme} />
          <StatItem number={String(children?.length ?? 0)} label="Children" theme={theme} />
        </View>

        <Section title="Account" theme={theme}>
          <Item icon="person-outline" title="Personal Information" subtitle="Name, email, phone" theme={theme} onPress={() => navigation.navigate("EditProfile")} />
          {!isChildAccount && (
            <Item
              icon="person-add-outline"
              title="Add User"
              subtitle="Add a new family member"
              theme={theme}
              onPress={() => navigation.navigate("AddFamilyMember")}
            />
          )}
          <Item icon="shield-checkmark-outline" title="Privacy & Security" subtitle="Password, 2FA" theme={theme} onPress={() => navigation.navigate("PrivacySecurity")} />
          <Item
            icon="notifications-outline"
            title="Notifications"
            subtitle="Push, email preferences"
            theme={theme}
            onPress={() => navigation.navigate("Notifications")}
          />
        </Section>

        <Section title="Preferences" theme={theme}>
          <Item
            icon="color-palette-outline"
            title="Appearance"
            subtitle="Change app theme"
            theme={theme}
            onPress={() => navigation.navigate("Appearance")}
          />
          <Item
            icon="cloud-upload-outline"
            title="Storage & Backup"
            subtitle="Manage auto-sync settings"
            theme={theme}
            onPress={() => navigation.navigate("BackupSettings")}
          />
          <Item icon="language-outline" title="Language" subtitle="English (US)" theme={theme} onPress={() => Alert.alert("Language", "Language settings will be available soon.")} />
        </Section>

        <Section title="Support" theme={theme}>
          <Item icon="help-circle-outline" title="Help Center" theme={theme} onPress={() => Alert.alert("Help Center", "The help center is not yet available.")} />
          <Item icon="document-text-outline" title="Terms & Privacy" theme={theme} onPress={() => Alert.alert("Terms & Privacy", "This will link to the terms and privacy policy.")} />
          <Item icon="information-circle-outline" title="About" subtitle="Version 2.4.1" theme={theme} />
        </Section>

        <TouchableOpacity
          style={styles.logout}
          onPress={async () => {
            Alert.alert("Log Out", "Are you sure you want to log out?", [
              { text: "Cancel", style: "cancel" },
              {
                text: "Log Out",
                style: "destructive",
                onPress: async () => {
                  await logout();
                  navigation.reset({ index: 0, routes: [{ name: "AuthProfile" }] });
                },
              },
            ]);
          }}
        >
          <Ionicons name="log-out-outline" size={20} color="#EF4444" />
          <Text style={styles.logoutText}>Log Out</Text>
        </TouchableOpacity>

      </ScrollView>
    </View>
  );
}
const StatItem = ({ number, label, theme }) => (
  <View style={styles.statItem}>
    <Text style={[styles.statNumber, { color: theme.text }]}>{number}</Text>
    <Text style={[styles.statLabel, { color: theme.subText }]}>{label}</Text>
  </View>
);

const Section = ({ title, children, theme }) => (
  <View style={styles.section}>
    <Text style={[styles.sectionTitle, { color: theme.text }]}>{title}</Text>
    <View style={[styles.card, { backgroundColor: theme.card }]}>{children}</View>
  </View>
);

const Item = ({ icon, title, subtitle, onPress, theme }) => (
  <TouchableOpacity
    style={styles.item}
    onPress={onPress}
    disabled={!onPress}
    activeOpacity={0.78}
  >
    <View style={styles.itemLeft}>
      <View style={[styles.itemIcon, { backgroundColor: theme.iconBg }]}>
        <Ionicons name={icon} size={18} color={theme.primary} />
      </View>
      <View>
        <Text style={[styles.itemTitle, { color: theme.text }]}>{title}</Text>
        {subtitle && <Text style={[styles.itemSub, { color: theme.subText }]}>{subtitle}</Text>}
      </View>
    </View>
    {onPress && <Ionicons name="chevron-forward" size={16} color={theme.subText} />}
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 120, // Added padding to ensure logout is visible above bottom nav
  },
  profileSection: {
    alignItems: "center",
    paddingVertical: spacing.lg,
  },
  imageWrapper: { position: "relative" },
  profileImage: {
    width: moderateScale(88),
    height: moderateScale(88),
    borderRadius: moderateScale(44),
    borderWidth: 3,
    borderColor: "#fff",
  },
  cameraIcon: {
    position: "absolute",
    bottom: 0,
    right: 0,
    width: moderateScale(28),
    height: moderateScale(28),
    borderRadius: moderateScale(14),
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  name: {
    fontSize: typography.title,
    fontWeight: "800",
    marginTop: spacing.md,
  },
  email: {
    fontSize: typography.body,
    marginTop: spacing.xs,
  },
  statsRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    marginHorizontal: layout.screenPadding,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.lg,
    backgroundColor: "rgba(0,0,0,0.02)",
  },
  statItem: {
    alignItems: "center",
  },
  statNumber: {
    fontSize: typography.title,
    fontWeight: "900",
  },
  statLabel: {
    marginTop: spacing.xs,
    fontSize: typography.caption,
    fontWeight: "700",
  },
  section: {
    marginTop: spacing.lg,
  },
  sectionTitle: {
    marginLeft: layout.screenPadding,
    marginBottom: spacing.sm,
    fontSize: typography.label,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  card: {
    borderRadius: 12,
    marginHorizontal: layout.screenPadding,
    paddingHorizontal: spacing.sm,
  },
  item: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: spacing.md,
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(0,0,0,0.05)",
  },
  itemLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  itemIcon: {
    width: moderateScale(36),
    height: moderateScale(36),
    borderRadius: moderateScale(18),
    alignItems: "center",
    justifyContent: "center",
  },
  itemTitle: {
    fontWeight: "700",
    fontSize: typography.body,
  },
  itemSub: {
    fontSize: typography.caption,
    marginTop: spacing.xs,
  },
  logout: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: spacing.md,
    marginTop: spacing.xl,
    marginHorizontal: layout.screenPadding,
    padding: spacing.lg,
    backgroundColor: "#FEF2F2",
    borderRadius: borderRadius.lg,
  },
  logoutText: {
    color: "#EF4444",
    fontWeight: "700",
    fontSize: typography.body,
  },
});
