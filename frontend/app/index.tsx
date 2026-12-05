import React, { useEffect, useState } from 'react';
import { Redirect } from 'expo-router';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Colors } from '../src/constants/Colors';

export default function RootIndex() {
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [targetRoute, setTargetRoute] = useState<'/onboarding' | '/(tabs)/home'>('/onboarding');

  useEffect(() => {
    const checkProfileAndOnboarding = async () => {
      try {
        const [onboarded, rawProfile] = await Promise.all([
          AsyncStorage.getItem('@emergencysos_onboarded'),
          AsyncStorage.getItem('@emergencysos_profile'),
        ]);

        let hasPersonalDetails = false;
        if (rawProfile) {
          try {
            const parsed = JSON.parse(rawProfile);
            const hasName = typeof parsed?.full_name === 'string' && parsed.full_name.trim().length >= 2;
            const hasPhone =
              typeof parsed?.phone_number === 'string' &&
              parsed.phone_number.replace(/\D/g, '').length >= 6;
            hasPersonalDetails = hasName && hasPhone;
          } catch {
            hasPersonalDetails = false;
          }
        }

        if (onboarded === 'true' && hasPersonalDetails) {
          setTargetRoute('/(tabs)/home');
        } else {
          setTargetRoute('/onboarding');
        }
      } catch {
        setTargetRoute('/onboarding');
      } finally {
        setCheckingStatus(false);
      }
    };

    checkProfileAndOnboarding();
  }, []);

  if (checkingStatus) {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={Colors.emergency.primary} />
      </View>
    );
  }

  return <Redirect href={targetRoute as any} />;
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: Colors.navy[900],
    alignItems: 'center',
    justifyContent: 'center',
  },
});
