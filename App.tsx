import { useEffect, useRef } from 'react';
import { AppState, View, ActivityIndicator } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { MaterialIcons } from '@expo/vector-icons';
import * as Notifications from 'expo-notifications';
import * as MediaLibrary from 'expo-media-library/legacy';
import type { RootTabParamList } from './src/navigation/types';
import { useScanStore } from './src/state/scanStore';
import { HomeStackNavigator } from './src/navigation/HomeStackNavigator';
import { StorageScreen } from './src/screens/StorageScreen';
import { PermissionsScreen } from './src/screens/PermissionsScreen';
import { OnboardingScreen } from './src/screens/OnboardingScreen';
import { useOnboardingStore } from './src/state/onboardingStore';
import { registerForegroundService } from './src/services/backgroundScan';
import { theme } from './src/theme';

const Tab = createBottomTabNavigator<RootTabParamList>();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: theme.color.void,
    card: theme.color.void,
    text: theme.color.text,
    border: theme.color.hairline,
    primary: theme.color.signal,
  },
};

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export default function App() {
  const onboardingPhase = useOnboardingStore((s) => s.phase);
  const initOnboarding = useOnboardingStore((s) => s.init);
  const refreshPermissions = useOnboardingStore((s) => s.refreshPermissions);
  const appState = useRef(AppState.currentState);

  useEffect(() => {
    registerForegroundService();
  }, []);

  useEffect(() => {
    void initOnboarding();
  }, [initOnboarding]);

  // All Files Access is granted on a system settings screen, not via a
  // dialog, so there is no result to await — the only way to notice the
  // grant is to re-check when the user comes back to the app.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (appState.current.match(/inactive|background/) && next === 'active') {
        void refreshPermissions();
      }
      appState.current = next;
    });
    return () => sub.remove();
  }, [refreshPermissions]);

  useEffect(() => {
    const sub = MediaLibrary.addListener((event) => {
      if (!event.hasIncrementalChanges || !event.insertedAssets?.length) return;
      const { addNewAsset } = useScanStore.getState();
      for (const asset of event.insertedAssets) {
        void addNewAsset(asset);
      }
    });
    return () => sub.remove();
  }, []);

  // Gate the whole app until we know whether the explanation has been shown.
  // Rendering the tabs first would let a screen fire a permission request
  // before the user has read anything, which is the exact behaviour this
  // onboarding exists to prevent.
  if (onboardingPhase === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.void }}>
        <ActivityIndicator color={theme.color.signal} />
      </View>
    );
  }

  if (onboardingPhase === 'needed' || onboardingPhase === 'requesting') {
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <OnboardingScreen />
        <StatusBar style="light" />
      </GestureHandlerRootView>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <NavigationContainer theme={navTheme}>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: { backgroundColor: theme.color.ink, borderTopColor: theme.color.hairline },
            tabBarActiveTintColor: theme.color.signal,
            tabBarInactiveTintColor: theme.color.mist,
          }}
        >
          <Tab.Screen
            name="Clean"
            component={HomeStackNavigator}
            options={{
              title: 'Clean',
              tabBarIcon: ({ color, size }) => <MaterialIcons name="auto-fix-high" size={size} color={color} />,
            }}
          />
          <Tab.Screen
            name="Storage"
            component={StorageScreen}
            options={{
              title: 'Storage',
              headerShown: true,
              headerStyle: { backgroundColor: theme.color.void },
              headerTintColor: theme.color.text,
              headerShadowVisible: false,
              tabBarIcon: ({ color, size }) => <MaterialIcons name="sd-storage" size={size} color={color} />,
            }}
          />
          <Tab.Screen
            name="Privacy"
            component={PermissionsScreen}
            options={{
              title: 'Privacy',
              headerShown: true,
              headerStyle: { backgroundColor: theme.color.void },
              headerTintColor: theme.color.text,
              headerShadowVisible: false,
              tabBarIcon: ({ color, size }) => <MaterialIcons name="lock" size={size} color={color} />,
            }}
          />
        </Tab.Navigator>
        <StatusBar style="light" />
      </NavigationContainer>
    </GestureHandlerRootView>
  );
}
