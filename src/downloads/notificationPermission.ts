import { PermissionsAndroid, Platform } from 'react-native';

/**
 * Android 13+ shows the download progress notification only with POST_NOTIFICATIONS. Asked when
 * the user queues downloads; a refusal changes nothing else (downloads still run, and Android
 * stops showing the dialog after the second refusal).
 */
export async function requestNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || typeof Platform.Version !== 'number') return;
  if (Platform.Version < 33) return;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (await PermissionsAndroid.check(permission)) return;
  await PermissionsAndroid.request(permission);
}
