import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  StatusBar,
  FlatList,
  TouchableOpacity,
  Modal,
  Alert,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { Colors, ThemeColors } from '../../src/constants/Colors';
import { Header } from '../../src/components/common/Header';
import { Card } from '../../src/components/common/Card';
import { Badge } from '../../src/components/common/Badge';
import { Input } from '../../src/components/common/Input';
import { Button } from '../../src/components/common/Button';
import { useSOS, STORAGE_DELETED_CONTACTS } from '../../src/context/SOSContext';
import { useAuth } from '../../src/context/AuthContext';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EmergencyContact, ContactPriority } from '../../src/types';
import { apiService, isLocalContactId } from '../../src/services/api';
import { getResolvedUserName, getSafeAvatarInitials } from '../../src/utils/userDisplay';
import { Ionicons } from '@expo/vector-icons';

const RELATIONSHIP_OPTIONS = [
  'Family',
  'Spouse',
  'Parent',
  'Child',
  'Doctor',
  'Sibling',
  'Friend',
  'Work',
  'Other',
];

const PRIORITY_OPTIONS: { label: string; value: ContactPriority; desc: string }[] = [
  { label: 'Primary', value: 'PRIMARY', desc: 'First responder' },
  { label: 'High', value: 'HIGH', desc: 'Secondary responder' },
  { label: 'Standard', value: 'STANDARD', desc: 'General contact' },
];

const getPriorityBadgeVariant = (level?: ContactPriority, isPrimary?: boolean) => {
  if (level === 'PRIMARY' || isPrimary) return 'danger';
  if (level === 'HIGH') return 'warning';
  return 'info';
};

interface ContactCardProps {
  item: EmergencyContact;
  themeColors: ThemeColors;
  onSetPrimary: (item: EmergencyContact) => void;
  onEdit: (item: EmergencyContact) => void;
  onDelete: (item: EmergencyContact) => void;
}

const ContactCard = React.memo(
  ({ item, themeColors, onSetPrimary, onEdit, onDelete }: ContactCardProps) => {
    const isPrimary = item.priority_level === 'PRIMARY' || item.is_primary;
    const initials = getSafeAvatarInitials(item.name, 'C');

    return (
      <Card
        variant="navy"
        style={styles.contactCard}
        accessible={true}
        accessibilityLabel={`Emergency contact: ${item.name}, relationship: ${item.relationship_label}, phone: ${item.phone_number}`}
      >
        <View style={styles.cardHeaderRow}>
          {/* Unicode-safe Initials Avatar */}
          <View
            style={[
              styles.avatar,
              { backgroundColor: item.avatar_color || Colors.navy[700] },
            ]}
            accessible={true}
            accessibilityLabel={`Avatar for ${item.name}`}
          >
            <Text style={styles.avatarText}>{initials}</Text>
          </View>

          {/* Details */}
          <View style={styles.detailsCol}>
            <View style={styles.nameRow}>
              <Text style={[styles.contactName, { color: themeColors.textPrimary }]}>
                {item.name}
              </Text>
            </View>
            <Text style={[styles.contactRelation, { color: themeColors.textSecondary }]}>
              {item.relationship_label}
            </Text>
          </View>

          {/* Priority Badge */}
          <Badge
            label={
              isPrimary
                ? 'PRIMARY'
                : item.priority_level === 'HIGH'
                ? 'HIGH'
                : 'STANDARD'
            }
            variant={getPriorityBadgeVariant(item.priority_level, item.is_primary)}
          />
        </View>

        {/* Phone number row */}
        <View
          style={[
            styles.phoneBox,
            {
              backgroundColor: themeColors.isDark ? Colors.navy[900] : '#E2E8F0',
              borderColor: themeColors.cardBorderSubtle,
            },
          ]}
        >
          <Ionicons name="call" size={15} color={themeColors.emergencyPrimary} />
          <Text style={[styles.phoneText, { color: themeColors.textPrimary }]}>
            {item.phone_number}
          </Text>
        </View>

        {/* Centered Card Footer Actions */}
        <View style={styles.cardFooter}>
          {!isPrimary && (
            <TouchableOpacity
              onPress={() => onSetPrimary(item)}
              style={styles.setPrimaryBtn}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel={`Set ${item.name} as primary contact`}
            >
              <Ionicons name="star-outline" size={14} color={Colors.slate400} />
              <Text style={styles.setPrimaryText}>Primary</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            onPress={() => onEdit(item)}
            style={styles.editBtn}
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel={`Edit contact ${item.name}`}
          >
            <Ionicons name="create-outline" size={15} color={Colors.white} />
            <Text style={styles.editBtnText}>Edit</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => onDelete(item)}
            style={styles.deleteBtn}
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel={`Remove contact ${item.name}`}
          >
            <Ionicons name="trash-outline" size={15} color={Colors.emergency.light} />
            <Text style={styles.deleteBtnText}>Remove</Text>
          </TouchableOpacity>
        </View>
      </Card>
    );
  }
);

export default function ContactsScreen() {
  const { contacts, profile, addContact, updateContact, deleteContact, themeColors } = useSOS();
  const { user, isAuthenticated } = useAuth();
  const resolvedDisplayName = useMemo(() => {
    const resolved = getResolvedUserName(profile, user);
    return resolved && resolved !== 'User' ? resolved : 'My Device';
  }, [profile, user]);

  const [modalVisible, setModalVisible] = useState(false);
  const [editingContact, setEditingContact] = useState<EmergencyContact | null>(null);

  // Backend Sync & Session State
  const [backendContacts, setBackendContacts] = useState<EmergencyContact[] | null>(null);
  const [backendStatus, setBackendStatus] = useState<'connected' | 'offline' | 'checking'>('checking');
  const [lastHttpError, setLastHttpError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Derived connection state
  const isBackendConnected = backendStatus === 'connected';

  // Form State
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [relationship, setRelationship] = useState('Family');
  const [priority, setPriority] = useState<ContactPriority>('STANDARD');
  const [formError, setFormError] = useState<string | null>(null);

  /**
   * Format API / HTTP errors cleanly without hiding the status code
   */
  const formatHttpError = (err: any): string => {
    if (err?.response) {
      const status = err.response.status;
      const detail = err.response.data?.detail;
      let message = '';
      if (typeof detail === 'string') {
        message = detail;
      } else if (Array.isArray(detail)) {
        message = detail.map((d: any) => d.msg || JSON.stringify(d)).join(', ');
      } else if (detail) {
        message = JSON.stringify(detail);
      } else {
        message = err.response.statusText || 'Request failed';
      }
      return `HTTP ${status}: ${message}`;
    }
    if (err?.code === 'ECONNABORTED' || err?.message?.includes('Network Error')) {
      return 'Network Error: Backend unreachable';
    }
    return err?.message || 'Connection error';
  };

  /**
   * Load contacts strictly scoped by device_id, flush any pending offline deletions,
   * and sync unsynced local contacts to the backend.
   */
  const syncLocalContactsToBackend = async (showLoading = false) => {
    if (showLoading) setIsLoading(true);
    try {
      const targetUserId = user?.id && user.id > 0 ? user.id : undefined;

      // 1. Load & flush pending offline deletions (@emergencysos_deleted_contact_ids)
      const pendingDeleteIds = new Set<number>();
      try {
        const rawDeleted = await AsyncStorage.getItem(STORAGE_DELETED_CONTACTS);
        if (rawDeleted) {
          const parsed: number[] = JSON.parse(rawDeleted);
          if (Array.isArray(parsed)) {
            for (const id of parsed) {
              if (typeof id === 'number') pendingDeleteIds.add(id);
            }
          }
        }
      } catch {}

      if (pendingDeleteIds.size > 0) {
        const remainingPending = new Set<number>(pendingDeleteIds);
        for (const deletedId of Array.from(pendingDeleteIds)) {
          if (isLocalContactId(deletedId)) {
            remainingPending.delete(deletedId);
            continue;
          }
          try {
            await apiService.deleteContact(deletedId);
            remainingPending.delete(deletedId);
          } catch (delErr: any) {
            if (delErr?.response?.status === 404) {
              remainingPending.delete(deletedId);
            }
          }
        }
        try {
          await AsyncStorage.setItem(
            STORAGE_DELETED_CONTACTS,
            JSON.stringify(Array.from(remainingPending))
          );
        } catch {}
        pendingDeleteIds.clear();
        for (const id of remainingPending) pendingDeleteIds.add(id);
      }

      // 2. Fetch ONLY GET /contacts?device_id=<deviceId>
      const data = await apiService.getContacts(targetUserId);

      if (Array.isArray(data)) {
        const activeBackendContacts = data.filter((c) => !pendingDeleteIds.has(c.id));
        setBackendContacts(activeBackendContacts);
        setBackendStatus('connected');
        setLastHttpError(null);

        // 3. Push any local un-synced contacts to backend with device_id
        const existingPhones = new Set(
          activeBackendContacts.map((c) => c.phone_number.replace(/\D/g, ''))
        );
        const existingNames = new Set(
          activeBackendContacts.map((c) => c.name.toLowerCase().trim())
        );

        const unsynced = contacts.filter((local) => {
          if (pendingDeleteIds.has(local.id)) return false;
          const cleanPhone = local.phone_number.replace(/\D/g, '');
          const cleanName = local.name.toLowerCase().trim();
          return !existingPhones.has(cleanPhone) && !existingNames.has(cleanName);
        });

        if (unsynced.length > 0) {
          for (const localContact of unsynced) {
            try {
              await apiService.createContact({
                name: localContact.name,
                phone_number: localContact.phone_number,
                relationship_label: localContact.relationship_label,
                is_primary: localContact.is_primary,
                ...(targetUserId ? { user_id: targetUserId } : {}),
              });
            } catch (postErr) {
              const errStr = formatHttpError(postErr);
              console.warn(`[Contacts] Local contact sync error for ${localContact.name}:`, errStr);
              setLastHttpError(errStr);
            }
          }
          const refreshed = await apiService.getContacts(targetUserId);
          if (Array.isArray(refreshed)) {
            setBackendContacts(refreshed.filter((c) => !pendingDeleteIds.has(c.id)));
          }
        }
      }
    } catch (err: any) {
      const errStr = formatHttpError(err);
      console.warn('Backend contacts endpoint unreachable or returned error:', errStr);
      setBackendStatus('offline');
      setLastHttpError(errStr);
    } finally {
      setIsLoading(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      syncLocalContactsToBackend(false);
    }, [isAuthenticated, user?.id])
  );

  // Sync upon login or user change
  useEffect(() => {
    syncLocalContactsToBackend(true);
  }, [isAuthenticated, user?.id]);

  // Display priority: backend contacts if loaded, otherwise local contacts
  const displayContacts =
    backendStatus === 'connected' && backendContacts !== null
      ? backendContacts
      : contacts;

  const openAddModal = useCallback(() => {
    setEditingContact(null);
    setName('');
    setPhone('');
    setRelationship('Family');
    // Default to PRIMARY if first contact, else STANDARD
    setPriority(displayContacts.length === 0 ? 'PRIMARY' : 'STANDARD');
    setFormError(null);
    setModalVisible(true);
  }, [displayContacts.length]);

  const openEditModal = useCallback((contact: EmergencyContact) => {
    setEditingContact(contact);
    setName(contact.name);
    setPhone(contact.phone_number);
    setRelationship(contact.relationship_label);
    setPriority(contact.priority_level || (contact.is_primary ? 'PRIMARY' : 'STANDARD'));
    setFormError(null);
    setModalVisible(true);
  }, []);

  const validateForm = (): boolean => {
    const cleanName = name.trim();
    if (!cleanName) {
      setFormError('Contact name cannot be empty. Please enter a full name.');
      return false;
    }

    if (cleanName.length < 2) {
      setFormError('Contact name is too short (minimum 2 characters).');
      return false;
    }

    if (cleanName.length > 50) {
      setFormError('Contact name must be 50 characters or fewer.');
      return false;
    }

    const cleanPhone = phone.trim();
    if (!cleanPhone) {
      setFormError('Phone number cannot be empty. Please enter an emergency contact phone number.');
      return false;
    }

    // Phone format validation: allows optional +, digits, spaces, hyphens, parentheses, dots
    const phonePattern = /^(\+)?[\d\s\-().]{3,25}$/;
    const digits = cleanPhone.replace(/\D/g, '');
    if (!phonePattern.test(cleanPhone) || digits.length < 3 || digits.length > 15) {
      setFormError(
        'Please enter a valid emergency phone number (3 to 15 digits, e.g. +91 98765-43210, 112, or 100).'
      );
      return false;
    }

    if (!relationship.trim()) {
      setFormError('Please select a relationship category.');
      return false;
    }

    return true;
  };

  const handleSaveContact = async () => {
    if (!validateForm()) return;

    const isPrimary = priority === 'PRIMARY';
    const contactName = name.trim();
    const targetUserId = user?.id;
    setIsSubmitting(true);
    setFormError(null);

    try {
      if (editingContact) {
        const isLocalOnly = isLocalContactId(editingContact.id) || editingContact.synced === false;
        let updatedOnBackend = false;

        // Only call backend API if contact exists on backend (not a local timestamp)
        if (!isLocalOnly && isBackendConnected) {
          try {
            await apiService.updateContact(editingContact.id, {
              name: contactName,
              phone_number: phone.trim(),
              relationship_label: relationship,
              is_primary: isPrimary,
            });
            updatedOnBackend = true;
            setLastHttpError(null);
          } catch (apiErr: any) {
            const errStr = formatHttpError(apiErr);
            console.warn('Backend updateContact error:', errStr);
            setLastHttpError(errStr);
          }
        }

        // Always update local persistent storage
        await updateContact(editingContact.id, {
          name: contactName,
          phone_number: phone.trim(),
          relationship_label: relationship,
          priority_level: priority,
          is_primary: isPrimary,
        });

        Alert.alert(
          'Contact Updated',
          updatedOnBackend
            ? `${contactName} has been updated on the backend server.`
            : `${contactName} has been updated on this device.`
        );
      } else {
        // Create new contact scoped to device_id via POST /api/v1/contacts/
        let createdBackendContact: EmergencyContact | null = null;
        try {
          createdBackendContact = await apiService.createContact({
            ...(targetUserId && targetUserId > 0 ? { user_id: targetUserId } : {}),
            name: contactName,
            phone_number: phone.trim(),
            relationship_label: relationship,
            is_primary: isPrimary,
          });
          setLastHttpError(null);
        } catch (apiErr: any) {
          const errStr = formatHttpError(apiErr);
          console.warn('Backend createContact failed, saving locally:', errStr);
          setLastHttpError(errStr);
        }

        // Always persist locally in device storage via SOSContext
        await addContact({
          ...(createdBackendContact?.id ? { id: createdBackendContact.id } : {}),
          name: contactName,
          phone_number: phone.trim(),
          relationship_label: relationship,
          priority_level: priority,
          is_primary: isPrimary,
          synced: !!createdBackendContact,
        });

        Alert.alert(
          'Contact Added',
          createdBackendContact
            ? `${contactName} has been saved to your device & backend.`
            : `${contactName} has been saved locally on this device (offline mode).`
        );
      }

      setModalVisible(false);
      syncLocalContactsToBackend(false);
    } catch (e: any) {
      const errStr = formatHttpError(e);
      setFormError(errStr);
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmRemoveContact = useCallback((contact: EmergencyContact) => {
    Alert.alert(
      'Remove Emergency Contact?',
      `Are you sure you want to remove ${contact.name} (${contact.relationship_label}) from your emergency contacts list?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            const isLocalOnly = isLocalContactId(contact.id) || contact.synced === false;
            let deletedOnBackend = false;

            // 1. Immediately remove from React state + AsyncStorage & record tombstone
            setBackendContacts((prev) => (prev ? prev.filter((c) => c.id !== contact.id) : []));
            await deleteContact(contact.id);

            // 2. Delete permanently from FastAPI backend scoped by device_id
            if (!isLocalOnly) {
              try {
                await apiService.deleteContact(contact.id);
                deletedOnBackend = true;
                setLastHttpError(null);
                // Clear tombstone once backend confirms deletion
                try {
                  const rawDeleted = await AsyncStorage.getItem(STORAGE_DELETED_CONTACTS);
                  if (rawDeleted) {
                    const parsed: number[] = JSON.parse(rawDeleted);
                    if (Array.isArray(parsed)) {
                      await AsyncStorage.setItem(
                        STORAGE_DELETED_CONTACTS,
                        JSON.stringify(parsed.filter((id) => id !== contact.id))
                      );
                    }
                  }
                } catch {}
              } catch (err: any) {
                if (err?.response?.status === 404) {
                  deletedOnBackend = true;
                } else {
                  const errStr = formatHttpError(err);
                  console.warn('Backend delete offline or error (tombstone retained):', errStr);
                  setLastHttpError(errStr);
                }
              }
            }

            Alert.alert(
              'Contact Removed',
              deletedOnBackend
                ? `${contact.name} was permanently removed.`
                : `${contact.name} was removed from this device.`
            );
          },
        },
      ]
    );
  }, [deleteContact, isBackendConnected]);

  const handleSetPrimary = useCallback(async (item: EmergencyContact) => {
    const isLocalOnly = isLocalContactId(item.id) || item.synced === false;
    if (!isLocalOnly && isBackendConnected) {
      try {
        await apiService.updateContact(item.id, { is_primary: true });
        setLastHttpError(null);
      } catch (err: any) {
        const errStr = formatHttpError(err);
        console.warn('Backend update primary error:', errStr);
        setLastHttpError(errStr);
      }
    }
    await updateContact(item.id, { priority_level: 'PRIMARY', is_primary: true });
    if (isBackendConnected && !isLocalOnly) {
      syncLocalContactsToBackend(false);
    }
  }, [isBackendConnected, updateContact]);

  const renderContactItem = useCallback(
    ({ item }: { item: EmergencyContact }) => (
      <ContactCard
        item={item}
        themeColors={themeColors}
        onSetPrimary={handleSetPrimary}
        onEdit={openEditModal}
        onDelete={confirmRemoveContact}
      />
    ),
    [themeColors, handleSetPrimary, openEditModal, confirmRemoveContact]
  );

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: themeColors.background }]}>
      <StatusBar barStyle={themeColors.statusBarStyle} />

      <Header
        title="Emergency Contacts"
        subtitle={
          displayContacts.length === 0
            ? 'No Contacts Stored'
            : `${displayContacts.length} Contact${displayContacts.length === 1 ? '' : 's'} ${
                isBackendConnected ? 'Synced with Backend' : 'Saved on Device'
              }`
        }
        variant="navy"
        showBack={true}
        onBack={() => router.push('/(tabs)/home')}
      />

      <View style={styles.content}>
        {/* Backend Synchronization & Offline Status Bar */}
        <View style={[styles.syncStatusBar, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}>
          <View style={styles.syncStatusLeft}>
            <View
              style={[
                styles.syncStatusDot,
                isBackendConnected
                  ? styles.syncDotConnected
                  : backendStatus === 'checking'
                  ? styles.syncDotChecking
                  : styles.syncDotOffline,
              ]}
            />
            <Text style={[styles.syncStatusText, { color: themeColors.textPrimary }]} numberOfLines={1}>
              {isBackendConnected
                ? `FastAPI Backend Synced • ${resolvedDisplayName}`
                : backendStatus === 'checking'
                ? 'Connecting to Backend...'
                : lastHttpError
                ? `Offline: ${lastHttpError}`
                : 'Offline Mode • Device Storage Active'}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => syncLocalContactsToBackend(true)}
            style={[styles.syncRefreshBtn, { backgroundColor: themeColors.isDark ? Colors.navy[700] : '#E2E8F0' }]}
            disabled={isLoading}
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel="Refresh contacts from backend"
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={themeColors.textPrimary} />
            ) : (
              <View style={styles.syncRefreshRow}>
                <Ionicons
                  name={isBackendConnected ? 'refresh-outline' : 'cloud-offline-outline'}
                  size={14}
                  color={isBackendConnected ? themeColors.emergencyPrimary : Colors.warning}
                />
                <Text
                  style={[
                    styles.syncRefreshText,
                    { color: isBackendConnected ? themeColors.emergencyPrimary : Colors.warning },
                  ]}
                >
                  {isBackendConnected ? 'Refresh' : 'Retry'}
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </View>

        {/* Detailed HTTP Error Banner if error occurred */}
        {lastHttpError && !isBackendConnected && (
          <View style={styles.httpErrorBar}>
            <Ionicons name="alert-circle" size={14} color={Colors.warning} />
            <Text style={styles.httpErrorText} numberOfLines={2}>
              {lastHttpError}
            </Text>
          </View>
        )}

        {/* Device-Only Privacy Notice */}
        <View style={styles.privacyBanner}>
          <Ionicons name="shield-checkmark" size={18} color={Colors.success} />
          <View style={styles.privacyTextCol}>
            <Text style={styles.privacyBannerTitle}>PRIVACY-FIRST EMERGENCY CONTACTS</Text>
            <Text style={styles.privacyBannerSub}>
              Contacts are saved locally and synchronized with your personal EmergencySOS backend when connected. No address book scraping and no live emergency calls/SMS are dispatched.
            </Text>
          </View>
        </View>

        <FlatList
          data={displayContacts}
          keyExtractor={(item) => item.id.toString()}
          contentContainerStyle={[
            styles.listContent,
            displayContacts.length === 0 && styles.listContentEmpty,
          ]}
          showsVerticalScrollIndicator={false}
          renderItem={renderContactItem}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <View style={styles.emptyIconCircle}>
                <Ionicons name="people-outline" size={54} color={Colors.slate400} />
              </View>
              <Text style={styles.emptyTitle}>No Emergency Contacts Added</Text>
              <Text style={styles.emptySubtitle}>
                Add trusted family members, physicians, or friends manually to your emergency list. Your contacts are saved privately on this device and synced when connected.
              </Text>
              <Button
                title="Add Emergency Contact"
                variant="danger"
                size="lg"
                onPress={openAddModal}
                icon={<Ionicons name="person-add" size={18} color={Colors.white} />}
                style={styles.emptyAddBtn}
              />
              <Button
                title="Back to Home Dashboard"
                variant="outline"
                size="md"
                onPress={() => router.push('/(tabs)/home')}
                icon={<Ionicons name="arrow-back" size={16} color={Colors.white} />}
                textStyle={{ color: Colors.white }}
                accessibilityLabel="Back to Home Dashboard"
                style={{ marginTop: 12, width: '100%', maxWidth: 280 }}
              />
            </View>
          }
        />

        {/* Floating Add Contact Button when contacts exist */}
        {displayContacts.length > 0 && (
          <Button
            title="+ Add Emergency Contact"
            variant="danger"
            size="lg"
            onPress={openAddModal}
            icon={<Ionicons name="person-add" size={18} color={Colors.white} />}
            accessibilityLabel="Add New Emergency Contact"
            style={styles.floatingAddBtn}
          />
        )}
      </View>

      {/* ================================================================== */}
      {/* Add / Edit Contact Modal                                           */}
      {/* ================================================================== */}
      <Modal visible={modalVisible} transparent animationType="slide" statusBarTranslucent>
        <View style={styles.modalOverlay}>
          <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={styles.modalSafeContainer}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
              <ScrollView
                contentContainerStyle={[styles.modalScrollContent, { paddingBottom: 160 }]}
                bounces={false}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                <View style={styles.modalCard}>
                  {/* Modal Header */}
                  <View style={styles.modalHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modalTitle}>
                        {editingContact ? 'Edit Emergency Contact' : 'New Emergency Contact'}
                      </Text>
                      <Text style={styles.modalSubtitle}>
                        Manual entry • Stored locally on this phone
                      </Text>
                    </View>
                    <TouchableOpacity onPress={() => setModalVisible(false)} style={styles.closeBtn}>
                      <Ionicons name="close" size={24} color={Colors.white} />
                    </TouchableOpacity>
                  </View>

                  {/* Validation Error Banner */}
                  {formError && (
                    <View style={styles.modalError}>
                      <Ionicons name="alert-circle" size={18} color={Colors.emergency.light} />
                      <Text style={styles.modalErrorText}>{formError}</Text>
                    </View>
                  )}

                  {/* 1. Name */}
                  <Input
                    label="Contact Full Name *"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. Sarah Morgan"
                    icon="person-outline"
                    value={name}
                    onChangeText={(val) => {
                      setName(val);
                      if (formError) setFormError(null);
                    }}
                  />

                  {/* 2. Phone */}
                  <Input
                    label="Emergency Phone Number *"
                    labelStyle={{ color: '#FFFFFF', fontWeight: '600' }}
                    placeholder="e.g. +91 98765-43210, 112, or 100"
                    icon="call-outline"
                    keyboardType="phone-pad"
                    value={phone}
                    onChangeText={(val) => {
                      setPhone(val);
                      if (formError) setFormError(null);
                    }}
                  />

                {/* 3. Relationship Chips */}
                <Text style={styles.fieldSectionLabel}>RELATIONSHIP *</Text>
                <View style={styles.chipsRow}>
                  {RELATIONSHIP_OPTIONS.map((rel) => {
                    const isSelected = relationship === rel;
                    return (
                      <TouchableOpacity
                        key={rel}
                        onPress={() => {
                          setRelationship(rel);
                          if (formError) setFormError(null);
                        }}
                        style={[styles.chip, isSelected && styles.chipSelected]}
                      >
                        <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>
                          {rel}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* 4. Priority Level (Optional) */}
                <Text style={styles.fieldSectionLabel}>PRIORITY LEVEL (OPTIONAL)</Text>
                <View style={styles.priorityCardsCol}>
                  {PRIORITY_OPTIONS.map((opt) => {
                    const isSelected = priority === opt.value;
                    return (
                      <TouchableOpacity
                        key={opt.value}
                        onPress={() => setPriority(opt.value)}
                        activeOpacity={0.8}
                        style={[
                          styles.priorityCard,
                          isSelected && styles.priorityCardSelected,
                        ]}
                      >
                        <Ionicons
                          name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                          size={18}
                          color={isSelected ? Colors.emergency.primary : Colors.slate400}
                        />
                        <View style={styles.priorityTextCol}>
                          <Text
                            style={[
                              styles.priorityLabel,
                              isSelected && styles.priorityLabelSelected,
                            ]}
                          >
                            {opt.label} Priority
                          </Text>
                          <Text style={styles.priorityDesc}>{opt.desc}</Text>
                        </View>
                        {opt.value === 'PRIMARY' && (
                          <Badge label="FIRST" variant="danger" />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Privacy Guarantee Note */}
                <View style={styles.modalPrivacyNote}>
                  <Ionicons name="lock-closed" size={14} color={Colors.navy[500]} />
                  <Text style={styles.modalPrivacyText}>
                    Saved locally and synced to your EmergencySOS backend. No external calls or SMS are made.
                  </Text>
                </View>

                {/* Actions */}
                <View style={styles.modalActions}>
                  <Button
                    title={
                      isSubmitting
                        ? 'Saving...'
                        : editingContact
                        ? 'Save Changes'
                        : 'Add Contact'
                    }
                    variant="danger"
                    onPress={handleSaveContact}
                    disabled={isSubmitting}
                    icon={
                      isSubmitting ? (
                        <ActivityIndicator size="small" color={Colors.white} />
                      ) : undefined
                    }
                    style={styles.modalActionBtn}
                  />
                  <Button
                    title="Cancel"
                    variant="outline"
                    onPress={() => setModalVisible(false)}
                    disabled={isSubmitting}
                    style={styles.modalActionBtn}
                  />
                  </View>
                </View>
              </ScrollView>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.navy[900],
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },

  // Privacy Banner
  privacyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.25)',
  },
  privacyTextCol: {
    flex: 1,
    marginLeft: 10,
  },
  privacyBannerTitle: {
    fontSize: 11,
    fontWeight: '900',
    color: Colors.success,
    letterSpacing: 0.8,
  },
  privacyBannerSub: {
    fontSize: 11,
    color: Colors.slate400,
    marginTop: 2,
    lineHeight: 15,
  },

  listContent: {
    paddingBottom: 110,
  },
  listContentEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
  },

  // Contact Cards
  contactCard: {
    padding: 16,
    marginBottom: 12,
    backgroundColor: Colors.navy[800],
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  avatarText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: '900',
  },
  detailsCol: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  contactName: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.white,
  },
  contactRelation: {
    fontSize: 12,
    color: Colors.slate400,
    marginTop: 2,
  },

  phoneBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.navy[900],
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 12,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  phoneText: {
    fontSize: 13,
    color: Colors.white,
    marginLeft: 8,
    fontFamily: 'monospace',
    fontWeight: '700',
  },

  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: Colors.navy[700],
  },
  setPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 8,
    backgroundColor: Colors.navy[900],
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  setPrimaryText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.slate400,
    marginLeft: 4,
  },
  editBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 10,
    backgroundColor: Colors.navy[900],
    borderRadius: 8,
  },
  editBtnText: {
    fontSize: 12,
    color: Colors.white,
    marginLeft: 4,
    fontWeight: '700',
  },
  deleteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 10,
    backgroundColor: 'rgba(220, 38, 38, 0.15)',
    borderRadius: 8,
  },
  deleteBtnText: {
    fontSize: 12,
    color: Colors.emergency.light,
    marginLeft: 4,
    fontWeight: '700',
  },

  // Empty State
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: Colors.navy[800],
    borderRadius: 24,
    borderWidth: 1,
    borderColor: Colors.navy[700],
    marginVertical: 20,
  },
  emptyIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: Colors.white,
  },
  emptySubtitle: {
    fontSize: 13,
    color: Colors.slate400,
    textAlign: 'center',
    marginTop: 8,
    lineHeight: 19,
    paddingHorizontal: 16,
  },
  emptyAddBtn: {
    marginTop: 20,
    width: '100%',
    maxWidth: 280,
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
  },

  floatingAddBtn: {
    position: 'absolute',
    bottom: 16,
    left: 16,
    right: 16,
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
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
    marginTop: 3,
  },
  closeBtn: {
    padding: 4,
    marginLeft: 10,
  },
  modalError: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(220, 38, 38, 0.15)',
    padding: 10,
    borderRadius: 10,
    marginBottom: 14,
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

  fieldSectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.slate400,
    letterSpacing: 0.8,
    marginTop: 10,
    marginBottom: 8,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  chip: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: Colors.navy[800],
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  chipSelected: {
    backgroundColor: Colors.emergency.primary,
    borderColor: Colors.emergency.primary,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.slate400,
  },
  chipTextSelected: {
    color: Colors.white,
  },

  priorityCardsCol: {
    gap: 8,
    marginBottom: 16,
  },
  priorityCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.navy[800],
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.navy[700],
  },
  priorityCardSelected: {
    borderColor: Colors.emergency.primary,
    backgroundColor: 'rgba(220, 38, 38, 0.08)',
  },
  priorityTextCol: {
    flex: 1,
    marginLeft: 10,
  },
  priorityLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.white,
  },
  priorityLabelSelected: {
    color: Colors.emergency.light,
  },
  priorityDesc: {
    fontSize: 11,
    color: Colors.slate400,
    marginTop: 1,
  },

  modalPrivacyNote: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.navy[800],
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginBottom: 16,
  },
  modalPrivacyText: {
    fontSize: 11,
    color: Colors.slate400,
    marginLeft: 6,
    flex: 1,
    lineHeight: 15,
  },

  // Backend Synchronization Status Bar
  syncStatusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.navy[800],
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.navy[700],
    marginBottom: 10,
  },
  syncStatusLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 8,
  },
  syncStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 8,
  },
  syncDotConnected: {
    backgroundColor: Colors.success,
  },
  syncDotChecking: {
    backgroundColor: Colors.info,
  },
  syncDotOffline: {
    backgroundColor: Colors.warning,
  },
  syncStatusText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.white,
    flex: 1,
  },
  syncRefreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: Colors.navy[700],
  },
  syncRefreshRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  syncRefreshText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.emergency.light,
  },
  httpErrorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.3)',
    gap: 8,
  },
  httpErrorText: {
    fontSize: 11,
    color: Colors.warning,
    flex: 1,
    fontWeight: '700',
    lineHeight: 15,
  },

  modalActions: {
    width: '100%',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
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
