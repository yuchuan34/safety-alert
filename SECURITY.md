# Security

## Reporting a vulnerability

Please do not post a real pairing token, phone number, personal log, keystore, or
unredacted screenshot in a public issue. Use GitHub's private vulnerability
reporting for this repository, or open a minimal issue that says what class of
problem you found and asks for a private channel.

## Threat model (short)

- The companion app binds only `127.0.0.1:17890`. Requests must include an
  `X-Token` generated on the device (16 random bytes, hex). The token is stored
  in the app's private SharedPreferences and in the DSH plugin's local storage.
- There is no TLS and no cloud service. The token is a local anti-misfire
  measure, not a strong remote authentication system. Anyone who can read the
  token or control the device's local loopback is effectively authorized.
- Use "reset token" in the app if a token may have leaked, then re-pair the
  plugin.
- The signing keystore is not part of this repository. Never commit a keystore,
  a signed APK, a pairing token, a personal phone number, or a raw device log.

## Permissions

- `CALL_PHONE` places ordinary outbound calls.
- `READ_PHONE_STATE` lists call-capable SIM accounts so dual-SIM devices can
  pass the chosen `PhoneAccountHandle` to `TelecomManager.placeCall`.
- `INTERNET` is required even for a localhost `ServerSocket`; without it the
  HTTP server cannot start.
- `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS`,
  `SCHEDULE_EXACT_ALARM`, request-ignore-battery-optimizations, boot-completed
  and wake/overlay permissions are used for keeping the timetable alive or were
  left over from earlier iterations. Audit them before removing or relying on
  them.

## Emergency numbers

Third-party apps do not get the system-dialer privilege needed to call 110/120
automatically. The code forces emergency numbers to `ACTION_DIAL` (a dialer
screen that needs a human tap). Do not present this project as an emergency
calling system.
