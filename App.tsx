import { useEffect } from 'react';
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
  useEffect(() => {
    registerForegroundService();
  }, []);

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
        </Tab.Navigator>
        <StatusBar style="light" />
      </NavigationContainer>
    </GestureHandlerRootView>
  );
}
