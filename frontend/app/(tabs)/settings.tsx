import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  StatusBar,
  ScrollView,
  TouchableOpacity,
  Switch,
  Modal,
  Alert,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../../src/constants/Colors';
import { Header } from '../../src/components/common/Header';
import { Card } from '../../src/components/common/Card';
import { Badge } from '../../src/components/common/Badge';
import { Input } from '../../src/components/common/Input';
import { Button } from '../../src/components/common/Button';
import { EmergencyPlanSection } from '../../src/components/plan/EmergencyPlanSection';
import { useSOS } from '../../src/context/SOSContext';
import { useAuth } from '../../src/context/AuthContext';
import { apiService } from '../../src/services/api';
import { getResolvedUserName, getSafeAvatarInitials } from '../../src/utils/userDisplay';
import { CountdownDuration, AppTheme } from '../../src/types';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { UpdateModal } from '../../components/UpdateModal';
import {
  checkLatestRelease,
  getInstalledVersion,
  ReleaseUpdateInfo,
} from '../../utils/updateChecker';

const COUNTDOWN_DURATIONS: { label: string; value: CountdownDuration }[] = [
  { label: 'Instant (0s)', value: 0 },
  { label: '3s', value: 3 },
  { label: '5s', value: 5 },
  { label: '10s', value: 10 },
  { label: '15s', value: 15 },
];

const DEFAULT_MESSAGE =
  'EMERGENCY SOS: I need immediate assistance! My current location is attached.';

export interface ThemeOption {
  id: AppTheme;
  label: string;
  previewColors: [string, string];
  icon: 'sunny-outline' | 'moon-outline';
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    id: 'light_white',
    label: 'Light White',
    previewColors: ['#FFFFFF', '#DC2626'],
    icon: 'sunny-outline',
  },
  {
    id: 'midnight_navy',
    label: 'Dark Navy',
    previewColors: ['#070D1F', '#EF4444'],
    icon: 'moon-outline',
  },
];

export default function SettingsScreen() {
  const {
    profile,
    settings,
    themeColors,
    contacts,
    history,
    currentLocation,
    refreshLocation,
    updateProfile,
    updateSettings,
    resetDemoData,
  } = useSOS();
  const { user: authUser, updateProfile: updateAuthProfile } = useAuth();

  const resolvedProfileName = getResolvedUserName(profile, authUser);

  // Modal State for Profile Editing
  const [isEditProfileModalOpen, setIsEditProfileModalOpen] = useState(false);
  const [profileName, setProfileName] = useState(resolvedProfileName === 'User' ? '' : resolvedProfileName);
  const [profilePhone, setProfilePhone] = useState(profile.phone_number || '');
  const [profileBloodGroup, setProfileBloodGroup] = useState(profile.blood_group || '');
  const [medicalNotes, setMedicalNotes] = useState(profile.medical_notes || '');
  const [formError, setFormError] = useState<string | null>(null);

  // App Version & GitHub Releases Update Checker State
  const installedVersion = getInstalledVersion();
  const [updateStatus, setUpdateStatus] = useState<
    'idle' | 'checking' | 'up_to_date' | 'update_available' | 'error'
  >('idle');
  const [updateInfo, setUpdateInfo] = useState<ReleaseUpdateInfo | null>(null);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);

  const handleCheckForUpdates = async () => {
    if (updateStatus === 'checking') return;
    setUpdateStatus('checking');
    try {
      const info = await checkLatestRelease();
      setUpdateInfo(info);
      if (info.hasUpdate) {
        setUpdateStatus('update_available');
        setIsUpdateModalOpen(true);
      } else {
        setUpdateStatus('up_to_date');
      }
    } catch {
      setUpdateStatus('error');
    }
  };

  const mainScrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const modalScrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const messageCardYRef = useRef(0);

  // Fetch current GPS coordinate for live broadcast preview if not yet cached
  useEffect(() => {
    if (!currentLocation) {
      refreshLocation().catch(() => {});
    }
  }, []);

  // Custom Emergency Message State
  const [customMessage, setCustomMessage] = useState(
    settings?.custom_emergency_message || DEFAULT_MESSAGE
  );
  const [messageSavedFeedback, setMessageSavedFeedback] = useState(false);

  useEffect(() => {
    if (settings?.custom_emergency_message) {
      setCustomMessage(settings.custom_emergency_message);
    }
  }, [settings?.custom_emergency_message]);

  const openEditProfileModal = () => {
    setProfileName(resolvedProfileName === 'User' ? '' : resolvedProfileName);
    setProfilePhone(profile.phone_number || '');
    setProfileBloodGroup(profile.blood_group || '');
    setMedicalNotes(profile.medical_notes || '');
    setFormError(null);
    setIsEditProfileModalOpen(true);
  };

  const handleSaveProfile = async () => {
    const trimmedName = profileName.trim();
    const trimmedPhone = profilePhone.trim();
    const trimmedBlood = profileBloodGroup.trim();
    const trimmedNotes = medicalNotes.trim();

    if (!trimmedName || trimmedName.length < 2) {
      setFormError('Please enter a valid name (at least 2 characters).');
      return;
    }

    await updateProfile({
      full_name: trimmedName,
      phone_number: trimmedPhone || undefined,
      blood_group: trimmedBlood || undefined,
      medical_notes: trimmedNotes || undefined,
    });

    await updateAuthProfile({
      full_name: trimmedName,
      phone_number: trimmedPhone || undefined,
      blood_group: trimmedBlood || undefined,
      medical_notes: trimmedNotes || undefined,
    });

    try {
      await apiService.saveProfile({
        full_name: trimmedName,
        phone_number: trimmedPhone || undefined,
        blood_group: trimmedBlood || undefined,
        medical_notes: trimmedNotes || undefined,
      });
    } catch {
      // Saved locally; backend sync will retry when online
    }

    setIsEditProfileModalOpen(false);
    Alert.alert('Profile Saved', 'Your emergency profile has been updated.');
  };

  const handleSelectCountdown = async (duration: CountdownDuration) => {
    await updateSettings({ countdown_seconds: duration });
  };

  const handleToggleVibration = async (value: boolean) => {
    await updateSettings({ vibrate_enabled: value });
  };

  const handleToggleAlarm = async (value: boolean) => {
    await updateSettings({ sound_alarm_enabled: value });
  };

  const handleSaveMessage = async () => {
    const trimmed = customMessage.trim() || DEFAULT_MESSAGE;
    await updateSettings({ custom_emergency_message: trimmed });
    setCustomMessage(trimmed);
    setMessageSavedFeedback(true);
    setTimeout(() => setMessageSavedFeedback(false), 2500);
    Alert.alert('Template Saved', 'Emergency broadcast message template updated.');
  };

  const handleResetDefaultMessage = async () => {
    await updateSettings({ custom_emergency_message: DEFAULT_MESSAGE });
    setCustomMessage(DEFAULT_MESSAGE);
    Alert.alert('Reset to Default', 'Emergency broadcast message reset to standard alert.');
  };

  const handleSelectTheme = async (theme: AppTheme) => {
    await updateSettings({ theme });
  };

  const confirmResetAppData = () => {
    Alert.alert(
      'Reset Local App Data?',
      'Are you sure you want to reset all saved data on this device? This will clear locally saved emergency contacts, alert history, and restore profile and preferences to defaults.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Yes, Reset All',
          style: 'destructive',
          onPress: async () => {
            await resetDemoData();
            Alert.alert(
              'Local Data Reset',
              'All local contacts, alert history, profile, and settings have been restored to defaults.'
            );
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: themeColors.background }]}>
      <StatusBar barStyle={themeColors.statusBarStyle} />

      <Header
        title="Profile & Settings"
        subtitle="Account Profile • Two Themes • Preferences"
        variant="navy"
      />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          ref={mainScrollRef}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: 220 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
        {/* ================================================================== */}
        {/* 1. Own Profile / Account Section (Top of Profile & Settings)       */}
        {/* ================================================================== */}
        <View style={styles.sectionHeader}>
          <Ionicons name="person-circle-outline" size={18} color={themeColors.textSecondary} />
          <Text style={[styles.sectionHeaderText, { color: themeColors.textSecondary }]}>
            OWN PROFILE / ACCOUNT
          </Text>
        </View>

        <Card variant="navy" style={styles.profileCard}>
          <View style={styles.profileHeaderRow}>
            {/* Avatar Circle */}
            <View style={styles.avatarCircle} accessible={true} accessibilityLabel={`Profile avatar for ${resolvedProfileName}`}>
              <Text style={styles.avatarText}>
                {getSafeAvatarInitials(resolvedProfileName, 'U')}
              </Text>
            </View>

            {/* Profile Info */}
            <View style={styles.profileInfoCol}>
              <Text style={[styles.profileName, { color: themeColors.textPrimary }]}>
                {resolvedProfileName}
              </Text>
              <Text style={[styles.profileRole, { color: themeColors.textSecondary }]}>
                {[
                  profile.phone_number || authUser?.phone_number || null,
                  profile.blood_group ? `Blood: ${profile.blood_group}` : null,
                  !profile.phone_number && !profile.blood_group
                    ? authUser?.email || 'EmergencySOS User'
                    : null,
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </Text>
            </View>

            {/* Edit Button */}
            <TouchableOpacity
              onPress={openEditProfileModal}
              style={[
                styles.editProfileBtn,
                { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder, borderWidth: 1 }
              ]}
              activeOpacity={0.8}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel="Edit Profile"
              accessibilityHint="Opens modal to edit full name and medical notes"
            >
              <Ionicons name="create-outline" size={15} color={themeColors.textPrimary} />
              <Text style={[styles.editProfileBtnText, { color: themeColors.textPrimary }]}>Edit</Text>
            </TouchableOpacity>
          </View>

          {/* Medical Notes Box */}
          <View style={[styles.medicalNotesBox, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorderSubtle }]}>
            <View style={styles.medicalNotesLabelRow}>
              <Ionicons name="medical" size={14} color={themeColors.emergencyPrimary} />
              <Text style={styles.medicalNotesLabel}>MEDICAL NOTES & ALLERGIES</Text>
            </View>
            <Text style={[styles.medicalNotesText, { color: themeColors.textPrimary }]}>
              {profile.medical_notes || 'No medical notes added. Tap Edit to add allergies or health conditions.'}
            </Text>
          </View>
        </Card>

        {/* ================================================================== */}
        {/* 2. Emergency Plan Section                                          */}
        {/* ================================================================== */}
        <EmergencyPlanSection
          onItemPress={(route) => {
            if (route === '/(tabs)/settings') {
              openEditProfileModal();
            } else {
              router.push(route as any);
            }
          }}
        />

        {/* ================================================================== */}
        {/* 3. SOS Preferences Section                                         */}
        {/* ================================================================== */}
        <View style={styles.sectionHeader}>
          <Ionicons name="options-outline" size={18} color={themeColors.textSecondary} />
          <Text style={[styles.sectionHeaderText, { color: themeColors.textSecondary }]}>SOS PREFERENCES</Text>
        </View>

        <Card variant="navy" style={styles.preferencesCard}>
          {/* Countdown Duration Picker */}
          <View style={styles.prefBlock}>
            <View style={styles.prefTextCol}>
              <Text style={styles.prefTitle}>Countdown Duration</Text>
              <Text style={styles.prefSub}>
                Seconds before emergency broadcast is triggered
              </Text>
            </View>
            <View style={styles.chipsRow}>
              {COUNTDOWN_DURATIONS.map((dur) => {
                const isSelected = settings.countdown_seconds === dur.value;
                return (
                  <TouchableOpacity
                    key={dur.value}
                    onPress={() => handleSelectCountdown(dur.value)}
                    style={[styles.durationChip, isSelected && styles.durationChipSelected]}
                    activeOpacity={0.8}
                    accessible={true}
                    accessibilityRole="button"
                    accessibilityLabel={`${dur.label} countdown duration`}
                    accessibilityState={{ selected: isSelected }}
                  >
                    <Text
                      style={[
                        styles.durationChipText,
                        isSelected && styles.durationChipTextSelected,
                      ]}
                    >
                      {dur.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={styles.divider} />

          {/* Vibration Toggle */}
          <View style={styles.switchRow}>
            <View style={styles.switchIconBox}>
              <Ionicons name="phone-portrait-outline" size={18} color={Colors.navy[500]} />
            </View>
            <View style={styles.switchTextCol}>
              <Text style={styles.switchTitle}>Haptic Vibration</Text>
              <Text style={styles.switchSub}>
                Vibrate device during countdown and alert activation
              </Text>
            </View>
            <Switch
              value={settings.vibrate_enabled}
              onValueChange={handleToggleVibration}
              trackColor={{ false: Colors.navy[700], true: Colors.emergency.primary }}
              thumbColor={Colors.white}
              accessible={true}
              accessibilityLabel="Haptic Vibration Switch"
            />
          </View>

          <View style={styles.divider} />

          {/* Alarm Sound Toggle */}
          <View style={styles.switchRow}>
            <View style={styles.switchIconBox}>
              <Ionicons name="volume-high-outline" size={18} color={Colors.navy[500]} />
            </View>
            <View style={styles.switchTextCol}>
              <Text style={styles.switchTitle}>Audible Alarm Siren</Text>
              <Text style={styles.switchSub}>
                Sound audible alarm siren during countdown
              </Text>
            </View>
            <Switch
              value={settings.sound_alarm_enabled}
              onValueChange={handleToggleAlarm}
              trackColor={{ false: Colors.navy[700], true: Colors.emergency.primary }}
              thumbColor={Colors.white}
              accessible={true}
              accessibilityLabel="Audible Alarm Siren Switch"
            />
          </View>
        </Card>

        {/* ================================================================== */}
        {/* 3. Emergency Broadcast Message Template                            */}
        {/* ================================================================== */}
        <View
          style={styles.sectionHeader}
          onLayout={(e) => {
            messageCardYRef.current = e.nativeEvent.layout.y;
          }}
        >
          <Ionicons name="chatbubble-ellipses-outline" size={18} color={Colors.slate400} />
          <Text style={styles.sectionHeaderText}>EMERGENCY BROADCAST MESSAGE</Text>
        </View>

        <Card variant="navy" style={styles.preferencesCard}>
          <View style={styles.prefBlock}>
            <View style={styles.templateHeaderRow}>
              <View style={{ flex: 1, minWidth: 0, marginRight: 8 }}>
                <Text style={styles.prefTitle}>Alert Message Template</Text>
                <Text style={styles.prefSub}>
                  Custom message payload sent in emergency broadcasts
                </Text>
              </View>
              <Text style={styles.charCountText}>
                {customMessage.length}/160
              </Text>
            </View>

            <TextInput
              style={styles.messageTextInput}
              value={customMessage}
              onChangeText={(text) => {
                if (text.length <= 160) {
                  setCustomMessage(text);
                }
              }}
              onFocus={() => {
                setTimeout(() => {
                  mainScrollRef.current?.scrollTo({
                    y: Math.max(0, messageCardYRef.current - 12),
                    animated: true,
                  });
                }, 120);
              }}
              multiline
              maxLength={160}
              placeholder="Enter custom emergency message..."
              placeholderTextColor={Colors.slate400}
              accessible={true}
              accessibilityLabel="Emergency broadcast message template input"
            />

            <View style={styles.messageActionsRow}>
              <TouchableOpacity
                onPress={handleResetDefaultMessage}
                style={styles.resetMsgBtn}
                activeOpacity={0.8}
                accessible={true}
                accessibilityRole="button"
                accessibilityLabel="Reset to standard emergency message template"
              >
                <Ionicons name="reload-outline" size={14} color={Colors.slate400} />
                <Text style={styles.resetMsgBtnText}>Reset to Default</Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handleSaveMessage}
                style={styles.saveMsgBtn}
                activeOpacity={0.8}
                accessible={true}
                accessibilityRole="button"
                accessibilityLabel="Save emergency message template"
              >
                <Ionicons name="checkmark-circle-outline" size={15} color={Colors.white} />
                <Text style={styles.saveMsgBtnText}>
                  {messageSavedFeedback ? 'Saved!' : 'Save Template'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.divider} />

          {/* Live Broadcast Preview Card */}
          <View style={styles.previewContainer}>
            <View style={styles.previewHeaderRow}>
              <View style={styles.previewTagGroup}>
                <Ionicons name="radio" size={14} color={Colors.emergency.light} />
                <Text style={styles.previewTagText} numberOfLines={1}>
                  LIVE BROADCAST PREVIEW
                </Text>
              </View>
              <Badge label="LIVE PAYLOAD" variant="danger" />
            </View>

            <View style={styles.previewBubble}>
              <Text style={styles.previewMessageText}>
                {customMessage || DEFAULT_MESSAGE}
              </Text>
              <View style={styles.previewGpsAttachment}>
                <Ionicons name="location" size={14} color={Colors.success} />
                <Text style={styles.previewGpsText} numberOfLines={1}>
                  {currentLocation && (currentLocation.latitude !== 0 || currentLocation.longitude !== 0)
                    ? `${currentLocation.latitude.toFixed(5)}°, ${currentLocation.longitude.toFixed(5)}°${currentLocation.address ? ` • ${currentLocation.address}` : ''}`
                    : 'Acquiring live GPS fix...'}
                </Text>
              </View>
            </View>

            <View style={styles.previewFooterRow}>
              <Ionicons name="people-outline" size={13} color={Colors.slate400} />
              <Text style={styles.previewFooterText}>
                {contacts.length === 0
                  ? 'No contacts added • Add an emergency contact in Contacts'
                  : `Ready to dispatch SMS & live GPS to ${contacts.length} emergency contact${contacts.length === 1 ? '' : 's'}`}
              </Text>
            </View>
          </View>
        </Card>

        {/* ================================================================== */}
        {/* 4. Appearance & Theme Selection                                    */}
        {/* ================================================================== */}
        <View style={styles.sectionHeader}>
          <Ionicons name="color-palette-outline" size={18} color={Colors.slate400} />
          <Text style={styles.sectionHeaderText}>APP THEME & CONTRAST</Text>
        </View>

        <Card variant="navy" style={styles.preferencesCard}>
          <View style={styles.themeOptionsRow}>
            {THEME_OPTIONS.map((themeOpt) => {
              const currentTheme = settings.theme || 'midnight_navy';
              const isSelected =
                (themeOpt.id === 'light_white' && currentTheme === 'light_white') ||
                (themeOpt.id === 'midnight_navy' && currentTheme !== 'light_white');

              return (
                <TouchableOpacity
                  key={themeOpt.id}
                  style={[
                    styles.themeToggleBtn,
                    {
                      backgroundColor: themeColors.cardNavyBackground,
                      borderColor: isSelected ? themeColors.emergencyPrimary : themeColors.cardBorder,
                      borderWidth: isSelected ? 2 : 1,
                    },
                    isSelected && styles.themeOptionCardSelected,
                  ]}
                  onPress={() => handleSelectTheme(themeOpt.id)}
                  activeOpacity={0.8}
                  accessible={true}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${themeOpt.label} theme`}
                  accessibilityState={{ selected: isSelected }}
                >
                  <View style={styles.themeToggleSwatch}>
                    <View
                      style={[
                        styles.themeSwatchPrimary,
                        { backgroundColor: themeOpt.previewColors[0] },
                      ]}
                    />
                    <View
                      style={[
                        styles.themeSwatchAccent,
                        { backgroundColor: themeOpt.previewColors[1] },
                      ]}
                    />
                  </View>
                  <Ionicons
                    name={themeOpt.icon}
                    size={16}
                    color={isSelected ? themeColors.emergencyPrimary : themeColors.textSecondary}
                  />
                  <Text
                    style={[styles.themeLabel, { color: themeColors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {themeOpt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </Card>

        {/* ================================================================== */}
        {/* 5. Data & Storage Management                                       */}
        {/* ================================================================== */}
        <View style={styles.sectionHeader}>
          <Ionicons name="shield-checkmark-outline" size={18} color={Colors.slate400} />
          <Text style={styles.sectionHeaderText}>DATA & STORAGE</Text>
        </View>

        <Card variant="navy" style={styles.dataCard}>
          <View style={styles.diagRow}>
            <Text style={styles.diagLabel}>Stored Emergency Contacts</Text>
            <Badge label={`${contacts.length} Saved`} variant={contacts.length > 0 ? 'info' : 'navy'} />
          </View>
          <View style={styles.diagRow}>
            <Text style={styles.diagLabel}>Alert History Records</Text>
            <Badge label={`${history.length} Logged`} variant={history.length > 0 ? 'danger' : 'navy'} />
          </View>
          <View style={styles.diagRow}>
            <Text style={styles.diagLabel}>Storage Location</Text>
            <Text style={styles.diagValue}>Device AsyncStorage + Sync</Text>
          </View>
          <View style={styles.diagRow}>
            <Text style={styles.diagLabel}>Emergency Dispatch</Text>
            <Text style={[styles.diagValue, { color: Colors.success }]}>Active (SMS + GPS + 112/100)</Text>
          </View>

          {/* Edit Onboarding Setup Button */}
          <Button
            title="Open Personal Setup Wizard"
            variant="outline"
            size="md"
            onPress={() => router.push('/onboarding' as any)}
            icon={<Ionicons name="person-circle-outline" size={18} color={Colors.white} />}
            textStyle={{ color: Colors.white }}
            style={styles.fullWidthCenteredBtn}
            accessibilityLabel="Open Personal Setup Wizard"
          />

          {/* Reset Local Data Button */}
          <Button
            title="Reset Local App Data"
            variant="outline"
            size="md"
            onPress={confirmResetAppData}
            icon={<Ionicons name="refresh-circle-outline" size={18} color={Colors.emergency.light} />}
            textStyle={{ color: Colors.emergency.light }}
            style={styles.resetBtn}
            accessibilityLabel="Reset Local App Data"
          />
        </Card>

        {/* ================================================================== */}
        {/* 6. App Updates Card                                                */}
        {/* ================================================================== */}
        <View style={styles.sectionHeader}>
          <Ionicons name="cloud-download-outline" size={18} color={themeColors.textSecondary} />
          <Text style={[styles.sectionHeaderText, { color: themeColors.textSecondary }]}>
            APP UPDATES
          </Text>
        </View>

        <Card variant="navy" style={styles.updatesCard}>
          <View style={styles.updatesHeaderRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.updatesTitle, { color: themeColors.textPrimary }]}>
                App Version &amp; Updates
              </Text>
              <Text style={[styles.updatesVersionLabel, { color: themeColors.textSecondary }]}>
                Installed Version: v{updateInfo?.currentVersion || installedVersion}
              </Text>
            </View>
            <View style={[styles.updatesIconBox, { backgroundColor: 'rgba(220, 38, 38, 0.14)' }]}>
              <Ionicons name="sparkles-outline" size={18} color={themeColors.emergencyPrimary} />
            </View>
          </View>

          {/* Inline Check Status */}
          {updateStatus === 'checking' && (
            <View
              style={[
                styles.updatesStatusRow,
                {
                  backgroundColor: themeColors.cardBackground,
                  borderColor: themeColors.cardBorderSubtle,
                },
              ]}
            >
              <ActivityIndicator size="small" color={themeColors.emergencyPrimary} />
              <Text style={[styles.updatesStatusText, { color: themeColors.textSecondary }]}>
                Checking GitHub Releases...
              </Text>
            </View>
          )}

          {updateStatus === 'up_to_date' && (
            <View
              style={[
                styles.updatesStatusRow,
                {
                  backgroundColor: themeColors.cardBackground,
                  borderColor: themeColors.cardBorderSubtle,
                },
              ]}
            >
              <Badge
                label={`Up to date (v${updateInfo?.currentVersion || installedVersion})`}
                variant="success"
              />
            </View>
          )}

          {updateStatus === 'update_available' && updateInfo && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setIsUpdateModalOpen(true)}
              style={[
                styles.updatesStatusRow,
                {
                  backgroundColor: themeColors.cardBackground,
                  borderColor: themeColors.cardBorderSubtle,
                },
              ]}
            >
              <Badge
                label={`Update available: v${updateInfo.latestVersion}`}
                variant="danger"
              />
            </TouchableOpacity>
          )}

          {updateStatus === 'error' && (
            <View
              style={[
                styles.updatesStatusRow,
                {
                  backgroundColor: themeColors.cardBackground,
                  borderColor: 'rgba(245, 158, 11, 0.35)',
                },
              ]}
            >
              <Ionicons name="warning-outline" size={16} color={Colors.warning} />
              <Text style={[styles.updatesWarningText, { color: Colors.warning }]}>
                Could not reach GitHub — check your internet connection
              </Text>
            </View>
          )}

          <Button
            title="Check for Updates"
            variant="danger"
            size="md"
            loading={updateStatus === 'checking'}
            disabled={updateStatus === 'checking'}
            onPress={handleCheckForUpdates}
            icon={<Ionicons name="refresh-outline" size={18} color={Colors.white} />}
            style={styles.fullWidthCenteredBtn}
            accessibilityLabel="Check for Updates"
          />
        </Card>

        <Text style={styles.footerNote}>
          EmergencySOS Mobile App v{installedVersion} • Active Personal Safety App
        </Text>
      </ScrollView>
      </KeyboardAvoidingView>

      {/* ================================================================== */}
      {/* Edit Profile Modal                                                 */}
      {/* ================================================================== */}
      <Modal visible={isEditProfileModalOpen} transparent animationType="slide" statusBarTranslucent>
        <View style={styles.modalOverlay}>
          <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={styles.modalSafeContainer}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
              <ScrollView
                ref={modalScrollRef}
                contentContainerStyle={[styles.modalScrollContent, { paddingBottom: 220 }]}
                bounces={false}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                <View style={styles.modalCard}>
                  <View style={styles.modalHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modalTitle}>Edit Local Profile</Text>
                      <Text style={styles.modalSubtitle}>Stored strictly on this device</Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => setIsEditProfileModalOpen(false)}
                      style={styles.modalCloseBtn}
                    >
                      <Ionicons name="close" size={24} color={Colors.white} />
                    </TouchableOpacity>
                  </View>

                  {formError && (
                    <View style={styles.modalError}>
                      <Ionicons name="alert-circle" size={18} color={Colors.emergency.light} />
                      <Text style={styles.modalErrorText}>{formError}</Text>
                    </View>
                  )}

                  <Input
                    label="Full Name *"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. Enter your full name"
                    icon="person-outline"
                    value={profileName}
                    onChangeText={(val) => {
                      setProfileName(val);
                      if (formError) setFormError(null);
                    }}
                  />

                  <Input
                    label="Phone Number (Optional)"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. +91 98765 43210"
                    icon="call-outline"
                    keyboardType="phone-pad"
                    value={profilePhone}
                    onChangeText={setProfilePhone}
                  />

                  <Input
                    label="Blood Group (Optional)"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. O+, A+, B-"
                    icon="water-outline"
                    value={profileBloodGroup}
                    onChangeText={setProfileBloodGroup}
                    onFocus={() => {
                      setTimeout(() => {
                        modalScrollRef.current?.scrollToEnd({ animated: true });
                      }, 120);
                    }}
                  />

                  <Input
                    label="Medical Notes / Health Conditions (Optional)"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. Diabetic (Type 1), penicillin allergy, asthma"
                    icon="medical-outline"
                    multiline
                    numberOfLines={3}
                    value={medicalNotes}
                    onChangeText={setMedicalNotes}
                    onFocus={() => {
                      setTimeout(() => {
                        modalScrollRef.current?.scrollToEnd({ animated: true });
                      }, 120);
                    }}
                    style={styles.notesInput}
                  />

                  <View style={styles.modalActions}>
                    <Button
                      title="Save Profile"
                      variant="danger"
                      onPress={handleSaveProfile}
                      style={styles.modalActionBtn}
                    />
                    <Button
                      title="Cancel"
                      variant="outline"
                      onPress={() => setIsEditProfileModalOpen(false)}
                      style={styles.modalActionBtn}
                    />
                  </View>
                </View>
              </ScrollView>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </Modal>

      <UpdateModal
        visible={isUpdateModalOpen}
        releaseInfo={updateInfo}
        onClose={() => setIsUpdateModalOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.navy[900],
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 110,
  },

  // Section Headers
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    marginTop: 6,
    gap: 6,
  },
  sectionHeaderText: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.slate400,
    letterSpacing: 0.8,
  },

  // Profile Card
  profileCard: {
    backgroundColor: Colors.navy[800],
    borderWidth: 1,
    borderColor: Colors.navy[700],
    padding: 18,
    marginBottom: 16,
  },
  profileHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.emergency.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  avatarText: {
    fontSize: 18,
    fontWeight: '900',
    color: Colors.white,
  },
  profileInfoCol: {
    flex: 1,
  },
  profileName: {
    fontSize: 17,
    fontWeight: '900',
    color: Colors.white,
  },
  profileRole: {
    fontSize: 12,
    color: Colors.slate400,
    marginTop: 2,
  },
  editProfileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.navy[900],
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  editProfileBtnText: {
    color: Colors.white,
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 4,
  },
  medicalNotesBox: {
    backgroundColor: Colors.navy[900],
    padding: 12,
    borderRadius: 12,
    marginTop: 14,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  medicalNotesLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
    gap: 6,
  },
  medicalNotesLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: Colors.emergency.light,
    letterSpacing: 0.6,
  },
  medicalNotesText: {
    fontSize: 12,
    color: Colors.white,
    lineHeight: 17,
  },

  // Preferences Card
  preferencesCard: {
    backgroundColor: Colors.navy[800],
    borderWidth: 1,
    borderColor: Colors.navy[700],
    padding: 16,
    marginBottom: 16,
  },
  prefBlock: {
    marginBottom: 14,
  },
  prefTextCol: {
    marginBottom: 10,
  },
  prefTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.white,
  },
  prefSub: {
    fontSize: 12,
    color: Colors.slate400,
    marginTop: 2,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  durationChip: {
    flexGrow: 1,
    minWidth: '28%',
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: Colors.navy[900],
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  durationChipSelected: {
    backgroundColor: Colors.emergency.primary,
    borderColor: Colors.emergency.primary,
  },
  durationChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.slate400,
  },
  durationChipTextSelected: {
    color: Colors.white,
  },

  // Broadcast Message Template Styles
  templateHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  charCountText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.slate400,
    backgroundColor: Colors.navy[900],
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  messageTextInput: {
    backgroundColor: Colors.navy[900],
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.navy[700],
    padding: 12,
    color: Colors.white,
    fontSize: 13,
    lineHeight: 18,
    minHeight: 70,
    textAlignVertical: 'top',
  },
  messageActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    gap: 10,
  },
  resetMsgBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  resetMsgBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.slate400,
    marginLeft: 5,
  },
  saveMsgBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: Colors.emergency.primary,
  },
  saveMsgBtnText: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.white,
    marginLeft: 5,
    letterSpacing: 0.3,
  },

  // Live Broadcast Preview Card
  previewContainer: {
    backgroundColor: 'rgba(220, 38, 38, 0.08)',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(220, 38, 38, 0.25)',
    padding: 14,
    marginTop: 4,
  },
  previewHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  previewTagGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  previewTagText: {
    fontSize: 10,
    fontWeight: '800',
    color: Colors.emergency.light,
    letterSpacing: 0.6,
    flexShrink: 1,
  },
  previewBubble: {
    backgroundColor: Colors.navy[900],
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  previewMessageText: {
    fontSize: 13,
    color: Colors.white,
    lineHeight: 18,
    fontWeight: '600',
  },
  previewGpsAttachment: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.06)',
    gap: 5,
  },
  previewGpsText: {
    fontSize: 11,
    color: Colors.slate400,
    fontWeight: '500',
    flex: 1,
  },
  previewFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    gap: 6,
  },
  previewFooterText: {
    fontSize: 10,
    color: Colors.slate400,
    fontWeight: '600',
  },

  // Themes and Appearance
  themeOptionsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  themeToggleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  themeOptionCardSelected: {
    borderColor: Colors.emergency.primary,
  },
  themeToggleSwatch: {
    flexDirection: 'row',
    alignItems: 'center',
    width: 22,
    height: 22,
    borderRadius: 6,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
  },
  themeSwatchPrimary: {
    flex: 1,
    height: '100%',
  },
  themeSwatchAccent: {
    width: 8,
    height: '100%',
  },
  themeLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.white,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.navy[700],
    marginVertical: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  switchIconBox: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Colors.navy[900],
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  switchTextCol: {
    flex: 1,
    marginRight: 10,
  },
  switchTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.white,
  },
  switchSub: {
    fontSize: 11,
    color: Colors.slate400,
    marginTop: 1,
    lineHeight: 15,
  },

  // App Updates Card
  updatesCard: {
    padding: 16,
    marginBottom: 16,
  },
  updatesHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  updatesTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  updatesVersionLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  updatesIconBox: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updatesStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 12,
  },
  updatesStatusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  updatesWarningText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },

  // Data Management Card
  dataCard: {
    backgroundColor: Colors.navy[800],
    borderWidth: 1,
    borderColor: Colors.navy[700],
    padding: 16,
    marginBottom: 16,
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: Colors.navy[700],
  },
  diagLabel: {
    fontSize: 12,
    color: Colors.white,
    fontWeight: '600',
  },
  diagValue: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: Colors.slate400,
  },
  fullWidthCenteredBtn: {
    marginTop: 14,
    width: '100%',
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
  },
  resetBtn: {
    marginTop: 16,
    width: '100%',
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
    borderColor: 'rgba(220, 38, 38, 0.4)',
    backgroundColor: 'rgba(220, 38, 38, 0.08)',
  },

  footerNote: {
    textAlign: 'center',
    fontSize: 11,
    color: Colors.slate400,
    marginTop: 10,
    marginBottom: 20,
  },

  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(10, 17, 40, 0.94)',
  },
  modalSafeContainer: {
    flex: 1,
  },
  modalScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: Colors.navy[900],
    borderRadius: 24,
    padding: 22,
    borderWidth: 1.5,
    borderColor: Colors.navy[700],
    shadowColor: Colors.navy.darkest,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: Colors.white,
  },
  modalSubtitle: {
    fontSize: 12,
    color: Colors.slate400,
    marginTop: 2,
  },
  modalCloseBtn: {
    padding: 4,
    marginLeft: 8,
  },
  modalError: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(220, 38, 38, 0.15)',
    padding: 10,
    borderRadius: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: Colors.emergency.primary,
  },
  modalErrorText: {
    color: Colors.emergency.light,
    fontSize: 12,
    marginLeft: 8,
    fontWeight: '700',
    flex: 1,
  },
  notesInput: {
    minHeight: 70,
    textAlignVertical: 'top',
  },
  modalActions: {
    width: '100%',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  modalActionBtn: {
    width: '100%',
    flexDirection: 'row',
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
});
