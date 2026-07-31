import 'react-native-gesture-handler';
import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';

import App from './src/App';
import {
  FAMILY_BACKUP_FOREGROUND_TASK_NAME,
  runFamilyBackupForegroundTask,
} from './src/services/backupForegroundTask';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
AppRegistry.registerHeadlessTask(
  FAMILY_BACKUP_FOREGROUND_TASK_NAME,
  () => runFamilyBackupForegroundTask
);
