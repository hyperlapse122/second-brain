# Mobile app

`apps/mobile` is an Expo app for iOS and Android: read the notes, search them, tidy the Inbox, and save what other
apps share. It reads and writes through `/api/v1` and signs in with OAuth. It uses no Expo cloud service; every
build is made on your own machine.

## Build

You need Xcode with CocoaPods for iOS, and JDK 21 with the Android SDK for Android. Run `pnpm install` once.

| Command | What it does |
| --- | --- |
| `mise run mobile:ios` | build and run a development build on a simulator |
| `mise run mobile:android` | build and run a development build on an emulator |
| `mise run mobile:apk` | build a release APK with Gradle, at `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` |

`apps/mobile/ios` and `apps/mobile/android` are generated from `app.config.ts`, `plugins`, `native`, and `modules`,
and are not committed. After changing any of those, run `pnpm exec expo prebuild --clean` in `apps/mobile`.

Two values come from the environment and are never committed:

| Variable | Use |
| --- | --- |
| `APPLE_TEAM_ID` | the team that signs the iOS app and its share extension |
| `EXPO_PUBLIC_BRAIN_ORIGIN` | the server address the sign-in screen starts with; it can be edited there |

`swift scripts/make-icons.swift`, run in `apps/mobile`, draws the icons again from the web app's mark.

## Install on a device

iPhone: turn on Developer Mode, connect the phone, then run

```sh
APPLE_TEAM_ID=ABCDE12345 mise run mobile:ios -- --device --configuration Release
```

Automatic signing registers two app ids, `dev.h82.secondbrain` and `dev.h82.secondbrain.share`, and the App Group
`group.dev.h82.secondbrain`.

Android: `adb install -r app-release.apk`. The release APK is signed with the debug key of the Expo template, which
is enough for your own phone and not for a store. An APK signed with another key does not install over it.

## Sign in

Type the server address and press 로그인. The system browser opens your server; sign in there and allow the
connection. The app registers itself as an OAuth client named after the platform, and you can revoke it in the
dashboard like any other connection. Only `https` addresses work, except `localhost` and `10.0.2.2` in a
development build.

Tokens are kept in the Keychain or the Android Keystore of this device only: a new phone signs in again. Notes read
once stay on the device for 7 days, so they open offline; signing out, or into another server, deletes them. Android
backups and device transfer are turned off.

If the app is suspended before the answer to a token refresh arrives and runs again more than five minutes later, the
server takes its next refresh for a stolen token and you have to sign in again.

## Sharing into the app

Choose Second Brain in another app's share sheet. The item goes to the Inbox of the workspace chosen in the app's
settings, without a form to fill in, and you stay in the app you were in. Tidy it up later in the Inbox.

- Text, a link, images, and files the server can read (PDF, Office and OpenDocument, CSV, HTML, XML, plain text).
  No video or audio.
- A file may be 10 MB at most, and one share 10 files or images.
- Photos are sent as JPEG, at most 2048 pixels on the long side.
- The server keeps the text it reads out of a file, not the file.
- Signed out, the item is kept on the device and sent to the server you sign in to next.
- When the chosen workspace is archived or deleted, settings show it as 사용할 수 없음 and shares go to the default
  workspace.

An item is written to the device before anything is sent, and sending it twice makes one note. It is sent only to the
server you were signed in to when you shared it.

On iOS the share extension sends with the app's current access token and never renews it. When the token has
expired, or there is no network, the item waits until the app runs again: when you open it, or when iOS runs its
background task. iOS decides when that is, so a share can wait until you next open the app.

The extension hands the system at most 10 MB of files from one share, because the server cannot take several large
files at once. The app sends the rest, one at a time, the next time it runs.

On Android the app sends in the background right after saving. Without a network the item waits for the next time
the app or its background task runs. You can leave the share screen while a slow file is still being copied. Android
stops a copy that takes more than about three minutes, and 보내기 대기 then says so.

## What waits on the device

보내기 대기, on the 오늘 tab and in settings, lists everything recorded on this device that the server does not have
yet. Open an item to read it, copy its text, send it now, or delete it. The sign-in screen lists the same items.

- An item for another server names that server and waits until you sign in there.
- Without a network the app tries again within minutes, and whenever you open it.
- When the server answers that it cannot take an item now, the app waits longer each time, from a minute to eight
  hours. After ten such answers, more than a day later, the item stops and waits for 다시 시도.
- A permanent failure, such as a file the server cannot read, stops at once. When the server refuses the item's
  workspace, you can send it to the default workspace instead.
- A share that could not be saved whole or taken into the app is listed too. The app tries again each time it opens.

## Workarounds to remove

`apps/mobile/modules/ios-workarounds` fixes two bugs seen on iPhone Duo. Delete each file, and then the module, once
the library version in use no longer has its bug.

| File | Bug | Upstream |
| --- | --- | --- |
| `SBTextObserverGuard.m` | React Native: the app freezes while unfolding, because a search field leaves an observer behind that makes text measurement wait for the main thread | [react-native#60891](https://github.com/react/react-native/pull/60891) |
| `SBHeaderItemsGuard.m` | react-native-screens 4.31: the search tab's header buttons appear twice | none filed |

`apps/mobile/plugins/with-android-release.js` adds one R8 keep rule: without it an Android release build dies at
launch. Delete it once `expo-background-task` ships the rule ([expo#52414](https://github.com/expo/expo/pull/52414)).

## Checks

`pnpm --filter @h82/brain-mobile typecheck` and `pnpm --filter @h82/brain-mobile test`. CI runs both in the
`mobile` job, which does not hold up a deploy.
