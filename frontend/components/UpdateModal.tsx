import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Linking,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../src/constants/Colors';
import { Button } from '../src/components/common/Button';
import { useSOS } from '../src/context/SOSContext';
import { checkLatestRelease, ReleaseUpdateInfo } from '../utils/updateChecker';

const STORAGE_DISMISSED_UPDATE = '@emergencysos_dismissed_update_version';

export interface UpdateModalProps {
  visible?: boolean;
  releaseInfo?: ReleaseUpdateInfo | null;
  onClose?: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  visible,
  releaseInfo,
  onClose,
}) => {
  const { themeColors } = useSOS();

  const isControlled = visible !== undefined;
  const [autoVisible, setAutoVisible] = useState(false);
  const [autoReleaseInfo, setAutoReleaseInfo] = useState<ReleaseUpdateInfo | null>(null);

  useEffect(() => {
    // Automatic startup check only runs when UpdateModal is mounted without a controlled `visible` prop
    if (isControlled) return;

    let isMounted = true;
    const runStartupUpdateCheck = async () => {
      try {
        const info = await checkLatestRelease();
        if (!isMounted || !info.hasUpdate) return;

        const dismissedVersion = await AsyncStorage.getItem(STORAGE_DISMISSED_UPDATE);
        if (dismissedVersion === info.latestVersion) return;

        setAutoReleaseInfo(info);
        setAutoVisible(true);
      } catch {
        // Silent failure on startup when offline
      }
    };

    runStartupUpdateCheck();
    return () => {
      isMounted = false;
    };
  }, [isControlled]);

  const activeInfo = releaseInfo ?? autoReleaseInfo;
  const isModalVisible = (isControlled ? Boolean(visible) : autoVisible) && Boolean(activeInfo);

  const handleClose = async () => {
    if (isControlled) {
      onClose?.();
      return;
    }

    setAutoVisible(false);
    if (activeInfo?.latestVersion) {
      try {
        await AsyncStorage.setItem(STORAGE_DISMISSED_UPDATE, activeInfo.latestVersion);
      } catch {}
    }
  };

  const handleDownloadAndInstall = async () => {
    if (!activeInfo?.apkUrl) return;
    try {
      await Linking.openURL(activeInfo.apkUrl);
    } catch {
      Alert.alert(
        'Unable to Open Link',
        `Please open ${activeInfo.apkUrl} in your browser to download the update.`
      );
    }
  };

  if (!activeInfo) {
    return null;
  }

  return (
    <Modal
      visible={isModalVisible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View style={styles.overlay}>
        <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={styles.safeArea}>
          <View
            style={[
              styles.card,
              {
                backgroundColor: themeColors.cardBackground,
                borderColor: themeColors.cardBorder,
              },
            ]}
          >
            {/* Header */}
            <View style={styles.headerRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="cloud-download" size={24} color={Colors.white} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={styles.pillBadge}>
                  <Text style={styles.pillBadgeText}>UPDATE AVAILABLE</Text>
                </View>
                <Text style={[styles.title, { color: themeColors.textPrimary }]}>
                  EmergencySOS v{activeInfo.latestVersion}
                </Text>
              </View>
              <TouchableOpacity
                onPress={handleClose}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel="Close update modal"
              >
                <Ionicons name="close" size={22} color={themeColors.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Version Comparison Row */}
            <View
              style={[
                styles.versionRow,
                {
                  backgroundColor: themeColors.cardNavyBackground,
                  borderColor: themeColors.cardBorderSubtle,
                },
              ]}
            >
              <View style={styles.versionCol}>
                <Text style={[styles.versionLabel, { color: themeColors.textMuted }]}>
                  INSTALLED
                </Text>
                <Text style={[styles.versionValue, { color: themeColors.textSecondary }]}>
                  v{activeInfo.currentVersion}
                </Text>
              </View>
              <Ionicons name="arrow-forward" size={18} color={Colors.emergency.primary} />
              <View style={[styles.versionCol, { alignItems: 'flex-end' }]}>
                <Text style={[styles.versionLabel, { color: themeColors.textMuted }]}>
                  LATEST RELEASE
                </Text>
                <Text style={[styles.versionValue, { color: Colors.emergency.light }]}>
                  v{activeInfo.latestVersion}
                </Text>
              </View>
            </View>

            {/* Changelog */}
            <Text style={[styles.notesHeading, { color: themeColors.textSecondary }]}>
              WHAT'S NEW
            </Text>
            <ScrollView
              style={[
                styles.notesScroll,
                {
                  backgroundColor: themeColors.cardNavyBackground,
                  borderColor: themeColors.cardBorderSubtle,
                },
              ]}
              showsVerticalScrollIndicator={true}
            >
              <Text style={[styles.notesBody, { color: themeColors.textPrimary }]}>
                {activeInfo.releaseNotes}
              </Text>
            </ScrollView>

            {/* Actions */}
            <View style={styles.actions}>
              <Button
                title="Download & Install Update"
                variant="danger"
                size="lg"
                onPress={handleDownloadAndInstall}
                icon={<Ionicons name="download-outline" size={18} color={Colors.white} />}
                style={styles.actionBtn}
              />
              <Button
                title="Later"
                variant="outline"
                size="md"
                onPress={handleClose}
                textStyle={{ color: themeColors.textPrimary }}
                style={styles.actionBtn}
              />
            </View>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
};

export default UpdateModal;

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(5, 11, 20, 0.85)',
    justifyContent: 'center',
    padding: 18,
  },
  safeArea: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 22,
    borderWidth: 1.5,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.45,
    shadowRadius: 20,
    elevation: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 16,
  },
  iconCircle: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: Colors.emergency.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(220, 38, 38, 0.16)',
    borderColor: 'rgba(248, 113, 113, 0.4)',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginBottom: 4,
  },
  pillBadgeText: {
    color: Colors.emergency.light,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  title: {
    fontSize: 19,
    fontWeight: '900',
  },
  closeBtn: {
    padding: 4,
  },
  versionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
  },
  versionCol: {
    gap: 2,
  },
  versionLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  versionValue: {
    fontSize: 15,
    fontWeight: '800',
  },
  notesHeading: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
    marginBottom: 6,
  },
  notesScroll: {
    maxHeight: 160,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 16,
  },
  notesBody: {
    fontSize: 13,
    lineHeight: 19,
  },
  actions: {
    gap: 10,
  },
  actionBtn: {
    width: '100%',
  },
});
