import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../src/constants/Colors';
import { Input } from '../src/components/common/Input';
import { Button } from '../src/components/common/Button';
import { useSOS } from '../src/context/SOSContext';
import { useAuth } from '../src/context/AuthContext';
import { apiService } from '../src/services/api';

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

export default function OnboardingScreen() {
  const { profile, contacts, themeColors, updateProfile, addContact, updateContact } = useSOS();
  const { user, updateProfile: updateAuthProfile } = useAuth();

  const existingPrimary = contacts.find((c) => c.is_primary) || contacts[0];

  const [fullName, setFullName] = useState(profile.full_name || '');
  const [phoneNumber, setPhoneNumber] = useState(profile.phone_number || '');
  const [bloodGroup, setBloodGroup] = useState(profile.blood_group || '');
  const [medicalNotes, setMedicalNotes] = useState(profile.medical_notes || profile.allergies || '');

  const [contactName, setContactName] = useState(existingPrimary?.name || '');
  const [contactPhone, setContactPhone] = useState(existingPrimary?.phone_number || '');
  const [contactRelationship, setContactRelationship] = useState(
    existingPrimary?.relationship_label || 'Primary Emergency Contact'
  );

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const scrollViewRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const card1YRef = useRef(0);
  const card2YRef = useRef(0);
  const notesYRef = useRef(0);
  const contactNameYRef = useRef(0);
  const contactPhoneYRef = useRef(0);

  const fieldLabelStyle = {
    color: themeColors.isDark ? '#FFFFFF' : '#0F172A',
    fontWeight: '600' as const,
  };

  const scrollToOffset = (y: number) => {
    setTimeout(() => {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, y - 24),
        animated: true,
      });
    }, 120);
  };

  const scrollToBottom = () => {
    setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 120);
  };

  // Hydrate if context finishes loading AsyncStorage slightly after mount
  useEffect(() => {
    if (!fullName && profile.full_name) setFullName(profile.full_name);
    if (!phoneNumber && profile.phone_number) setPhoneNumber(profile.phone_number);
    if (!bloodGroup && profile.blood_group) setBloodGroup(profile.blood_group);
    if (!medicalNotes && (profile.medical_notes || profile.allergies)) {
      setMedicalNotes(profile.medical_notes || profile.allergies || '');
    }
  }, [profile]);

  const handleCompleteSetup = async () => {
    const cleanName = fullName.trim();
    const cleanPhone = phoneNumber.trim();
    const cleanBlood = bloodGroup.trim();
    const cleanNotes = medicalNotes.trim();
    const cleanContactName = contactName.trim();
    const cleanContactPhone = contactPhone.trim();
    const cleanContactRel = contactRelationship.trim() || 'Primary Emergency Contact';

    if (cleanName.length < 2) {
      setErrorMessage('Please enter your full name (at least 2 characters) for SOS alerts.');
      return;
    }

    if (cleanPhone.replace(/\D/g, '').length < 6) {
      setErrorMessage('Please enter a valid personal phone number.');
      return;
    }

    if (cleanContactName.length < 2) {
      setErrorMessage('Please enter your primary emergency contact name.');
      return;
    }

    if (cleanContactPhone.replace(/\D/g, '').length < 3) {
      setErrorMessage('Please enter a valid phone number for your primary emergency contact.');
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const combinedNotes = cleanBlood
        ? [cleanNotes ? `${cleanNotes}` : '', `Blood Group: ${cleanBlood}`]
            .filter(Boolean)
            .join(' | ')
        : cleanNotes;

      // 1. Save personal profile locally (SOSContext + AuthContext)
      await updateProfile({
        full_name: cleanName,
        phone_number: cleanPhone,
        blood_group: cleanBlood || undefined,
        allergies: cleanNotes || undefined,
        medical_notes: combinedNotes,
        is_completed: true,
      });

      try {
        await updateAuthProfile({
          full_name: cleanName,
          phone_number: cleanPhone,
          blood_group: cleanBlood || undefined,
          allergies: cleanNotes || undefined,
          medical_notes: combinedNotes,
        });
      } catch (authSyncErr) {
        console.warn('[Onboarding] Local auth profile sync skipped:', authSyncErr);
      }

      // 2. Sync user profile to FastAPI backend (best-effort if offline)
      try {
        await apiService.updateUserProfile(
          {
            full_name: cleanName,
            phone_number: cleanPhone,
            blood_group: cleanBlood || undefined,
            allergies: cleanNotes || undefined,
            medical_notes: combinedNotes || undefined,
          },
          user?.id ?? 1
        );
      } catch (apiProfileErr) {
        console.warn('[Onboarding] Backend profile sync offline/skipped:', apiProfileErr);
      }

      // 3. Save Primary Emergency Contact locally and sync to backend
      const normalizedNewPhone = cleanContactPhone.replace(/\s+/g, '');
      const matchingExisting = contacts.find(
        (c) => c.phone_number.replace(/\s+/g, '') === normalizedNewPhone
      );

      if (matchingExisting) {
        await updateContact(matchingExisting.id, {
          name: cleanContactName,
          phone_number: cleanContactPhone,
          relationship_label: cleanContactRel,
          is_primary: true,
          priority_level: 'PRIMARY',
        });
      } else {
        let remoteContactId: number | undefined;
        let synced = false;
        try {
          const created = await apiService.createContact({
            name: cleanContactName,
            phone_number: cleanContactPhone,
            relationship_label: cleanContactRel,
            is_primary: true,
            user_id: user?.id ?? 1,
          });
          if (created?.id) {
            remoteContactId = created.id;
            synced = true;
          }
        } catch (apiContactErr) {
          console.warn('[Onboarding] Backend contact sync offline/skipped:', apiContactErr);
        }

        await addContact({
          id: remoteContactId,
          name: cleanContactName,
          phone_number: cleanContactPhone,
          relationship_label: cleanContactRel,
          is_primary: true,
          priority_level: 'PRIMARY',
          synced,
        });
      }

      // 4. Mark onboarding completed & navigate to SOS Home Dashboard
      await AsyncStorage.setItem('@emergencysos_onboarded', 'true');
      router.replace('/(tabs)/home');
    } catch (err) {
      console.warn('[Onboarding] Setup completion error:', err);
      setErrorMessage('Could not save your setup details. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SafeAreaView
      edges={['top', 'bottom', 'left', 'right']}
      style={[styles.container, { backgroundColor: themeColors.background }]}
    >
      <StatusBar barStyle={themeColors.statusBarStyle} />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          ref={scrollViewRef}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: 220 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header Branding */}
          <View style={styles.header}>
            <View style={styles.badgePill}>
              <Ionicons name="shield-checkmark" size={14} color={Colors.emergency.primary} />
              <Text style={styles.badgeText}>FIRST-LAUNCH SAFETY SETUP</Text>
            </View>
            <Text style={[styles.title, { color: themeColors.textPrimary }]}>
              Personal & Emergency Profile
            </Text>
            <Text style={[styles.subtitle, { color: themeColors.textSecondary }]}>
              Your name and medical details are automatically included in real SOS SMS alerts and shared with your primary contact.
            </Text>
          </View>

          {errorMessage && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={18} color={Colors.emergency.light} />
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          )}

          {/* Section 1: Personal Details */}
          <View
            onLayout={(e) => {
              card1YRef.current = e.nativeEvent.layout.y;
            }}
            style={[
              styles.card,
              {
                backgroundColor: themeColors.isDark ? '#0F2347' : themeColors.cardBackground,
                borderColor: themeColors.cardBorder,
              },
            ]}
          >
            <View style={styles.cardHeaderRow}>
              <View style={[styles.cardIconBox, { backgroundColor: 'rgba(220, 38, 38, 0.14)' }]}>
                <Ionicons name="person" size={18} color={Colors.emergency.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: themeColors.textPrimary }]}>
                  Your Personal Details
                </Text>
                <Text style={[styles.cardSub, { color: themeColors.textSecondary }]}>
                  Identifies you in dispatched SOS messages
                </Text>
              </View>
            </View>

            <Input
              label="Full Name *"
              labelStyle={fieldLabelStyle}
              placeholder="e.g. Baidik Sengupta"
              icon="person-outline"
              value={fullName}
              onChangeText={(val) => {
                setFullName(val);
                if (errorMessage) setErrorMessage(null);
              }}
            />

            <Input
              label="Your Phone Number *"
              labelStyle={fieldLabelStyle}
              placeholder="e.g. +91 98765 43210"
              icon="call-outline"
              keyboardType="phone-pad"
              value={phoneNumber}
              onChangeText={(val) => {
                setPhoneNumber(val);
                if (errorMessage) setErrorMessage(null);
              }}
            />

            <Text style={[styles.fieldLabel, fieldLabelStyle]}>
              Blood Group (Optional)
            </Text>
            <View style={styles.bloodGroupGrid}>
              {BLOOD_GROUPS.map((group) => {
                const selected = bloodGroup === group;
                return (
                  <TouchableOpacity
                    key={group}
                    activeOpacity={0.75}
                    onPress={() => setBloodGroup(selected ? '' : group)}
                    style={[
                      styles.bloodChip,
                      {
                        backgroundColor: selected
                          ? 'rgba(220, 38, 38, 0.18)'
                          : themeColors.cardNavyBackground,
                        borderColor: selected ? Colors.emergency.primary : themeColors.cardBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.bloodChipText,
                        { color: selected ? Colors.emergency.primary : themeColors.textPrimary },
                      ]}
                    >
                      {group}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View
              onLayout={(e) => {
                notesYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <Input
                label="Medical Notes / Allergies (Optional)"
                labelStyle={fieldLabelStyle}
                placeholder="e.g. Type 1 Diabetic, Penicillin allergy, Asthma"
                icon="medical-outline"
                multiline
                numberOfLines={3}
                value={medicalNotes}
                onChangeText={setMedicalNotes}
                onFocus={() => scrollToOffset(card1YRef.current + notesYRef.current)}
                style={styles.notesInput}
              />
            </View>
          </View>

          {/* Section 2: Primary Emergency Contact */}
          <View
            onLayout={(e) => {
              card2YRef.current = e.nativeEvent.layout.y;
            }}
            style={[
              styles.card,
              {
                backgroundColor: themeColors.isDark ? '#0F2347' : themeColors.cardBackground,
                borderColor: themeColors.cardBorder,
              },
            ]}
          >
            <View style={styles.cardHeaderRow}>
              <View style={[styles.cardIconBox, { backgroundColor: 'rgba(16, 185, 129, 0.14)' }]}>
                <Ionicons name="people" size={18} color={Colors.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: themeColors.textPrimary }]}>
                  Primary Emergency Contact
                </Text>
                <Text style={[styles.cardSub, { color: themeColors.textSecondary }]}>
                  Receives priority SMS and live GPS tracking links
                </Text>
              </View>
            </View>

            <View
              onLayout={(e) => {
                contactNameYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <Input
                label="Contact Full Name *"
                labelStyle={fieldLabelStyle}
                placeholder="e.g. Mom / Spouse / Guardian"
                icon="person-add-outline"
                value={contactName}
                onChangeText={(val) => {
                  setContactName(val);
                  if (errorMessage) setErrorMessage(null);
                }}
                onFocus={() => scrollToOffset(card2YRef.current + contactNameYRef.current)}
              />
            </View>

            <View
              onLayout={(e) => {
                contactPhoneYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <Input
                label="Contact Phone Number *"
                labelStyle={fieldLabelStyle}
                placeholder="e.g. +91 98765 00000"
                icon="call-outline"
                keyboardType="phone-pad"
                value={contactPhone}
                onChangeText={(val) => {
                  setContactPhone(val);
                  if (errorMessage) setErrorMessage(null);
                }}
                onFocus={() => scrollToOffset(card2YRef.current + contactPhoneYRef.current)}
              />
            </View>

            <Input
              label="Relationship (Optional)"
              labelStyle={fieldLabelStyle}
              placeholder="e.g. Mother, Spouse, Friend"
              icon="heart-outline"
              value={contactRelationship}
              onChangeText={setContactRelationship}
              onFocus={scrollToBottom}
            />
          </View>

          {/* Submit CTA */}
          <Button
            title="Complete Setup"
            variant="danger"
            size="lg"
            loading={isSubmitting}
            onPress={handleCompleteSetup}
            icon={<Ionicons name="checkmark-circle" size={20} color={Colors.white} />}
            accessibilityLabel="Complete Setup"
            style={styles.submitBtn}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.navy[900],
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 42,
  },
  header: {
    marginBottom: 18,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(220, 38, 38, 0.14)',
    borderColor: 'rgba(220, 38, 38, 0.35)',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    gap: 6,
    marginBottom: 10,
  },
  badgeText: {
    color: Colors.emergency.light,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  title: {
    fontSize: 25,
    fontWeight: '900',
    color: Colors.white,
    letterSpacing: -0.3,
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 13,
    color: Colors.slate400,
    lineHeight: 19,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(220, 38, 38, 0.14)',
    borderColor: 'rgba(220, 38, 38, 0.35)',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    marginBottom: 14,
  },
  errorText: {
    flex: 1,
    color: Colors.emergency.light,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    marginBottom: 16,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
    gap: 10,
  },
  cardIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  cardSub: {
    fontSize: 12,
    marginTop: 1,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 8,
    marginTop: 2,
    letterSpacing: 0.3,
  },
  bloodGroupGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  bloodChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1.5,
    minWidth: 48,
    alignItems: 'center',
  },
  bloodChipText: {
    fontSize: 13,
    fontWeight: '800',
  },
  notesInput: {
    minHeight: 74,
    textAlignVertical: 'top',
  },
  submitBtn: {
    width: '100%',
    marginTop: 4,
  },
});
