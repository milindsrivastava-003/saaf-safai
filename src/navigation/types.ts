import type { NavigatorScreenParams } from '@react-navigation/native';

export type HomeStackParamList = {
  Home: undefined;
  Review: undefined;
  Summary: undefined;
  Metrics: undefined;
  Junk: undefined;
  Blurry: undefined;
};

export type RootTabParamList = {
  Clean: NavigatorScreenParams<HomeStackParamList>;
  Storage: undefined;
  Privacy: undefined;
};
