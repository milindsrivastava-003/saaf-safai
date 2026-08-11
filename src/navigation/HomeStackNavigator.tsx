import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { HomeStackParamList } from './types';
import { HomeScreen } from '../screens/HomeScreen';
import { ReviewScreen } from '../screens/ReviewScreen';
import { SummaryScreen } from '../screens/SummaryScreen';
import { MetricsScreen } from '../screens/MetricsScreen';
import { JunkScreen } from '../screens/JunkScreen';
import { BlurryScreen } from '../screens/BlurryScreen';
import { theme } from '../theme';

const Stack = createNativeStackNavigator<HomeStackParamList>();

export function HomeStackNavigator() {
  return (
    <Stack.Navigator
      initialRouteName="Home"
      screenOptions={{
        headerStyle: { backgroundColor: theme.color.void },
        headerTintColor: theme.color.text,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: theme.color.void },
      }}
    >
      <Stack.Screen name="Home" component={HomeScreen} options={{ title: 'Saaf Safai' }} />
      <Stack.Screen name="Review" component={ReviewScreen} options={{ title: 'Review' }} />
      <Stack.Screen name="Summary" component={SummaryScreen} options={{ title: 'Cleanup complete' }} />
      <Stack.Screen name="Metrics" component={MetricsScreen} options={{ title: 'Performance' }} />
      <Stack.Screen name="Junk" component={JunkScreen} options={{ title: 'Junk files' }} />
      <Stack.Screen name="Blurry" component={BlurryScreen} options={{ title: 'Blurry photos' }} />
    </Stack.Navigator>
  );
}
