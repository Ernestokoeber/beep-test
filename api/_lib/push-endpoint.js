// Only browser-vendor push services are destinations, never subscriber servers.
// https://web.dev/articles/push-notifications-server-codelab
// https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
export function validPushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname;
    const vendor = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(host) ||
      /^[a-z0-9-]+\.push\.apple\.com$/.test(host) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(host);
    return url.protocol === 'https:' && vendor && !url.username && !url.password && !url.port && !url.hash && url.pathname.length > 1;
  } catch { return false; }
}
