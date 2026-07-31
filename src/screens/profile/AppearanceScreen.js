import React from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
} from "react-native";
import AppHeader from "../../components/navigation/AppHeader";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { borderRadius, layout, spacing, typography }from "../../theme/designSystem";
import { moderateScale } from "../../theme/responsive";

export default function AppearanceScreen({ navigation, onOpenMenu }) {
  const { theme, themes, themeName, changeTheme } = useTheme();
  const { viewerProfile } = useProfile();

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}> 
      <AppHeader
        title="Appearance"
        onMenuPress={onOpenMenu}
        onProfilePress={() => navigation.navigate("Profile")}
        avatarUri={viewerProfile.image}
        avatarName={viewerProfile.name}
      />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>

        <View style={styles.content}>
          <Text style={[styles.description, { color: theme.subText }]}>Select the theme you want to apply for the app.</Text>

          <View style={[styles.card, { backgroundColor: theme.card }]}> 
            {Object.values(themes).map((option) => {
              const selected = themeName === option.id;

              return (
                <TouchableOpacity
                key={option.id}
                style={[
                  styles.option,
                  {
                    backgroundColor: theme.card,
                    borderColor: selected ? theme.primary : theme.border,
                  },
                ]}
                activeOpacity={0.85}
                onPress={() => changeTheme(option.id)}
              >
                <View style={[styles.themePreview, { backgroundColor: option.background }]}>
                  <View style={[styles.themePreviewCard, { backgroundColor: option.card }]} />
                  <View style={[styles.themePreviewAccent, { backgroundColor: option.primary }]} />
                </View>
                <View style={styles.optionFooter}>
                  <Text style={[styles.optionTitle, { color: theme.text }]}>{option.name || option.id}</Text>
                  <View style={[styles.radioCircle, { borderColor: theme.border }]}>
                    {selected && <View style={[styles.radioDot, { backgroundColor: theme.primary }]} />}
                  </View>
                </View>
              </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 120,
  },
  content: {
    paddingHorizontal: layout.screenPadding,
    paddingTop: spacing.md,
  },
  description: {
    marginBottom: spacing.lg,
    fontSize: typography.body,
    lineHeight: typography.body * 1.4,
    textAlign: "center",
  },
  card: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  option: {
    width: "48%",
    marginBottom: spacing.md,
    borderRadius: borderRadius.lg,
    borderWidth: 2,
    overflow: "hidden",
  },
  themePreview: {
    height: moderateScale(120),
    position: "relative",
    overflow: "hidden",
  },
  themePreviewCard: {
    position: "absolute",
    left: "15%",
    right: "15%",
    bottom: "15%",
    height: "40%",
    borderRadius: borderRadius.sm,
  },
  themePreviewAccent: {
    position: "absolute",
    top: "20%",
    left: "25%",
    width: "30%",
    height: "15%",
    borderRadius: borderRadius.xs,
  },
  optionFooter: {
    padding: spacing.md,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  optionTitle: {
    fontSize: typography.body,
    fontWeight: "800",
  },
  radioCircle: {
    width: moderateScale(22),
    height: moderateScale(22),
    borderRadius: moderateScale(11),
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  radioDot: {
    width: moderateScale(12),
    height: moderateScale(12),
    borderRadius: moderateScale(6),
  },
});
