import React, { useEffect } from 'react';
import {
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AuthProvider } from '../src/context/AuthContext';
import { SOSProvider } from '../src/context/SOSContext';
import { registerBackgroundLocationTask } from '../src/tasks/backgroundLocationTask';
import { UpdateModal } from '../components/UpdateModal';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary] Caught startup/render error:', error, info?.componentStack);
    this.setState({
      componentStack: info?.componentStack || null,
    });
  }

  private handleRetry = () => {
    this.setState({
      hasError: false,
      error: null,
      componentStack: null,
    });
  };

  private handleCall112 = () => {
    try {
      Linking.openURL('tel:112').catch((err) => {
        console.warn('[AppErrorBoundary] Failed to dial 112:', err);
      });
    } catch (err) {
      console.warn('[AppErrorBoundary] Linking error:', err);
    }
  };

  render() {
    if (this.state.hasError) {
      const errorName = this.state.error?.name || 'Application Error';
      const errorMessage =
        this.state.error?.message || 'An unexpected startup error occurred.';

      return (
        <SafeAreaView style={styles.errorContainer}>
          <StatusBar style="light" />
          <ScrollView
            contentContainerStyle={styles.errorScroll}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.errorCard}>
              <Text style={styles.errorBadge}>STARTUP RECOVERY MODE</Text>
              <Text style={styles.errorTitle}>Something went wrong</Text>
              <Text style={styles.errorSubtitle}>
                EmergencySOS caught a runtime error so the app would not close unexpectedly.
              </Text>

              <View style={styles.errorBox}>
                <Text style={styles.errorName}>{errorName}</Text>
                <Text style={styles.errorMessage}>{errorMessage}</Text>
                {this.state.componentStack ? (
                  <Text style={styles.errorStack} numberOfLines={8}>
                    {this.state.componentStack.trim()}
                  </Text>
                ) : null}
              </View>

              <TouchableOpacity
                style={styles.retryButton}
                onPress={this.handleRetry}
                activeOpacity={0.85}
              >
                <Text style={styles.retryButtonText}>Retry App Launch</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.emergencyCallButton}
                onPress={this.handleCall112}
                activeOpacity={0.85}
              >
                <Text style={styles.emergencyCallButtonText}>Call 112 (Emergency Helpline)</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SafeAreaView>
      );
    }

    return this.props.children;
  }
}

export default function RootLayout() {
  useEffect(() => {
    try {
      registerBackgroundLocationTask();
    } catch (err) {
      console.warn('[RootLayout] Background location task registration failed gracefully:', err);
    }
  }, []);

  return (
    <SafeAreaProvider>
      <AppErrorBoundary>
        <AuthProvider>
          <SOSProvider>
            <StatusBar style="light" />
            <Stack
              screenOptions={{
                headerShown: false,
                animation: 'slide_from_right',
              }}
            >
              <Stack.Screen name="onboarding" options={{ headerShown: false }} />
              <Stack.Screen name="welcome" options={{ headerShown: false }} />
              <Stack.Screen name="login" options={{ headerShown: false }} />
              <Stack.Screen name="register" options={{ headerShown: false }} />
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="+not-found" options={{ title: 'Page Not Found' }} />
            </Stack>
            <UpdateModal />
          </SOSProvider>
        </AuthProvider>
      </AppErrorBoundary>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  errorContainer: {
    flex: 1,
    backgroundColor: '#071732',
  },
  errorScroll: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  errorCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#0F172A',
    borderRadius: 20,
    padding: 22,
    borderWidth: 1.5,
    borderColor: '#DC2626',
  },
  errorBadge: {
    alignSelf: 'center',
    backgroundColor: 'rgba(220, 38, 38, 0.2)',
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 12,
  },
  errorTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 6,
  },
  errorSubtitle: {
    color: '#94A3B8',
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginBottom: 16,
  },
  errorBox: {
    backgroundColor: '#020617',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    marginBottom: 16,
  },
  errorName: {
    color: '#F87171',
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 4,
  },
  errorMessage: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  errorStack: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 8,
    lineHeight: 15,
  },
  retryButton: {
    width: '100%',
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  emergencyCallButton: {
    width: '100%',
    backgroundColor: '#DC2626',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emergencyCallButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
