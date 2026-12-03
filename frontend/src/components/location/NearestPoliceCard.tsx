import React, { useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ThemeColors } from '../../constants/Colors';
import { NearbyEmergencyService } from '../../services/api';
import { formatDistanceAway, locationService } from '../../services/location';

interface NearestPoliceCardProps {
  station: NearbyEmergencyService | null;
  isLoading?: boolean;
  themeColors: ThemeColors;
  onRetry?: () => void;
}

export const NearestPoliceCard: React.FC<NearestPoliceCardProps> = React.memo(
  ({ station, isLoading = false, themeColors, onRetry }) => {
    const handleOpenDirections = useCallback(() => {
      if (!station) return;
      locationService.openGoogleMapsDirections(station.latitude, station.longitude);
    }, [station]);

    if (isLoading && !station) {
      return (
        <View
          style={[
            styles.card,
            {
              backgroundColor: themeColors.cardNavyBackground,
              borderColor: themeColors.cardBorder,
            },
          ]}
        >
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color="#3B82F6" />
            <Text style={[styles.loadingText, { color: themeColors.textSecondary }]}>
              Finding nearest police station...
            </Text>
          </View>
        </View>
      );
    }

    if (!station) {
      if (!onRetry) return null;
      return (
        <View
          style={[
            styles.card,
            {
              backgroundColor: themeColors.cardNavyBackground,
              borderColor: themeColors.cardBorder,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <View style={styles.iconBadge}>
              <Ionicons name="shield" size={20} color={Colors.white} />
            </View>
            <View style={styles.infoCol}>
              <Text style={[styles.labelText, { color: themeColors.textSecondary }]}>
                NEAREST POLICE STATION
              </Text>
              <Text style={[styles.titleText, { color: themeColors.textPrimary }]}>
                No station found within 5 km
              </Text>
            </View>
          </View>
          <TouchableOpacity
            onPress={onRetry}
            activeOpacity={0.8}
            style={styles.directionsButton}
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel="Retry finding nearest police station"
          >
            <Ionicons name="refresh" size={16} color={Colors.white} />
            <Text style={styles.directionsButtonText}>Retry Police Lookup</Text>
          </TouchableOpacity>
        </View>
      );
    }

    const distanceLabel = formatDistanceAway(station.distance_km);

    return (
      <View
        style={[
          styles.card,
          {
            backgroundColor: themeColors.cardNavyBackground,
            borderColor: themeColors.cardBorder,
          },
        ]}
        accessible={true}
        accessibilityLabel={`Nearest Police Station: ${station.name}, ${distanceLabel}`}
      >
        <View style={styles.headerRow}>
          <View style={styles.iconBadge}>
            <Ionicons name="shield-checkmark" size={20} color={Colors.white} />
          </View>
          <View style={styles.infoCol}>
            <Text style={[styles.labelText, { color: '#60A5FA' }]}>NEAREST POLICE STATION</Text>
            <Text style={[styles.titleText, { color: themeColors.textPrimary }]} numberOfLines={2}>
              Nearest Police Station: {station.name} • {distanceLabel}
            </Text>
            {station.address ? (
              <Text style={[styles.addressText, { color: themeColors.textSecondary }]} numberOfLines={1}>
                {station.address}
              </Text>
            ) : null}
          </View>
        </View>

        <TouchableOpacity
          onPress={handleOpenDirections}
          activeOpacity={0.82}
          style={styles.directionsButton}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel={`Open directions to ${station.name} in Google Maps`}
        >
          <Ionicons name="navigate" size={16} color={Colors.white} />
          <Text style={styles.directionsButtonText}>Directions in Google Maps</Text>
        </TouchableOpacity>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 6,
    elevation: 2,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: '700',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  iconBadge: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#1D4ED8',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    flexShrink: 0,
  },
  infoCol: {
    flex: 1,
    minWidth: 0,
  },
  labelText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.7,
    marginBottom: 2,
  },
  titleText: {
    fontSize: 13,
    fontWeight: '800',
    lineHeight: 18,
  },
  addressText: {
    fontSize: 11,
    marginTop: 2,
  },
  directionsButton: {
    alignSelf: 'center',
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1D4ED8',
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 12,
    gap: 8,
  },
  directionsButtonText: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.white,
    letterSpacing: 0.3,
  },
});
