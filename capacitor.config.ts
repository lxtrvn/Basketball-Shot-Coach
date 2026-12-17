import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.hoopvision.tracker',
  appName: 'HoopVision CV',
  webDir: 'dist',
  backgroundColor: '#020617',
  android: {
    allowMixedContent: false,
    backgroundColor: '#020617',
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
