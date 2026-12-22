# Mobile app

`apps/mobile` is an Expo app for iOS and Android: read the notes, search them, tidy the Inbox, and save what other
apps share. It reads and writes through `/api/v1` and signs in with OAuth. It uses no Expo cloud service: you
build it on your own machine, and GitHub Actions builds the iOS app for [TestFlight](#testflight).

## Build

You need Xcode with CocoaPods for iOS, and JDK 21 with the Android SDK for Android. Run `pnpm install` once.

| Command | What it does |
| --- | --- |
| `mise run mobile:ios` | build and run a development build on a simulator |
| `mise run mobile:android` | build and run a development build on an emulator |
| `mise run mobile:apk` | build a release APK with Gradle, at `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` |

`apps/mobile/ios` and `apps/mobile/android` are generated from `app.config.ts`, `plugins`, `native`, and `modules`,
and are not committed. After changing any of those, run `pnpm exec expo prebuild --clean` in `apps/mobile`.

These values come from the environment and are never committed:

| Variable | Use |
| --- | --- |
| `APPLE_TEAM_ID` | the team that signs the iOS app and its share extension |
| `IOS_BUNDLE_ID` | the iOS bundle id, `dev.h82.secondbrain` when unset. The share extension adds `.share`, and the App Group is `group.` and this id. Android and the sign-in URL scheme stay `dev.h82.secondbrain` |
| `IOS_BUILD_NUMBER` | the iOS build number, `1` when unset |
| `EXPO_PUBLIC_BRAIN_ORIGIN` | the server address the sign-in screen starts with; it can be edited there |

Set `IOS_BUNDLE_ID` for `expo start` as well when you built with it: a development build reads its App Group from there.

`swift scripts/make-icons.swift`, run in `apps/mobile`, draws the icons again from the web app's mark.

## Install on a device

iPhone: turn on Developer Mode, connect the phone, then run

```sh
APPLE_TEAM_ID=ABCDE12345 mise run mobile:ios -- --device --configuration Release
```

Automatic signing registers two app ids, `dev.h82.secondbrain` and `dev.h82.secondbrain.share`, and the App Group
`group.dev.h82.secondbrain`, or the ids that come from `IOS_BUNDLE_ID`.

Android: `adb install -r app-release.apk`. The release APK is signed with the debug key of the Expo template, which
is enough for your own phone and not for a store. An APK signed with another key does not install over it.

## TestFlight

`.github/workflows/testflight.yml` builds the iOS app and uploads it for TestFlight's internal testers. It runs on
a push to `main` that changes `apps/mobile`, `packages/brain-api`, the pnpm lockfile or workspace file, or the
workflow itself, and by hand from the Actions tab. The build number is one more than that of the last upload.

The workflow runs the `beta` lane of `apps/mobile/fastlane/Fastfile`. It signs with the certificate and profiles
that [match](https://docs.fastlane.tools/actions/match/) keeps, encrypted, on the `main` branch of a private git
repository.

### Secrets

The repository and its logs are public, so every identifier is a secret of the GitHub environment `testflight`:

| Secret | Meaning |
| --- | --- |
| `APPLE_TEAM_ID` | the team that signs |
| `IOS_BUNDLE_ID` | the bundle id of the app on App Store Connect |
| `MATCH_GIT_URL` | the HTTPS address of the match repository |
| `MATCH_GIT_BASIC_AUTHORIZATION` | base64 of `user:token`, for a token that reads that repository |
| `MATCH_PASSWORD` | the passphrase that decrypts it |
| `ASC_KEY_ID` | the id of an App Store Connect team API key |
| `ASC_ISSUER_ID` | the issuer id of that key |
| `ASC_KEY_CONTENT` | the key's `.p8` file, in base64 |

The server address the app starts with comes from the `BRAIN_HOSTNAME` variable that the deploy uses.

### One-time set-up

1. In the Apple developer portal, register the app ids `<bundle id>` and `<bundle id>.share`, and give both the
   App Groups capability with the group `group.<bundle id>`.
2. In App Store Connect, create the app for `<bundle id>`.
3. Create the profiles with the `certificates` lane, below. CI only reads them.
4. On GitHub, create the environment `testflight`, let only `main` deploy to it, and add the secrets.
5. In the app's TestFlight tab, create an internal testing group with automatic distribution on, so that every
   build reaches its testers.

### Create or renew the profiles

The App Store profiles last a year at most. To create them, or replace expired ones, run this on your Mac with
fastlane installed and git access that can push to the match repository:

```sh
cd apps/mobile
export APPLE_TEAM_ID=… IOS_BUNDLE_ID=… MATCH_GIT_URL=… MATCH_PASSWORD=…
export ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_CONTENT="$(base64 -i AuthKey.p8)"
fastlane certificates
```

The lane uses a keychain of its own and deletes it, so your keychains are left alone.

The match repository is shared by other apps of the team, and so is the one Apple Distribution certificate in it.
The lane reuses that certificate and adds or replaces only this app's profiles. **Never run `fastlane match nuke`**:
it revokes the certificates the other apps sign with. When the certificate expires, the lane stops; agree with
whoever else uses the repository before you replace it.

## Sign in

Type the server address and press 로그인. The system browser opens your server; sign in there and allow the
connection. The app registers itself as an OAuth client named after the platform, and you can revoke it in the
dashboard like any other connection. Only `https` addresses work, except `localhost` and `10.0.2.2` in a
development build.

Tokens are kept in the Keychain or the Android Keystore of this device only: a new phone signs in again. Notes read
once stay on the device for 7 days, so they open offline; signing out, or into another server, deletes them. Android
backups and device transfer are turned off.

If a process stops after the server rotates a token and before the device saves the reply, a retry within five
minutes can recover the tokens. After that, the server requires you to sign in again. Items waiting to be sent stay
on the device.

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

On iOS, the app and share extension use one device-only Keychain session in their App Group. Open the app once
after upgrading to move an existing sign-in to the shared session. The extension first saves the item, then renews
the session if its access token has less than 30 seconds left. The app and extension use the same file lock and read
the Keychain again after taking it, so they cannot spend the same refresh token at the same time.

The extension allows up to five seconds for lock acquisition and refresh together, with up to three seconds for the
refresh request. If the network, Keychain, or lock is unavailable, the item waits for the app to open or for its
iOS background task to run. The extension gives uploads three seconds in total. It holds the session lock during each
request, so logout waits for the active request and prevents the next one. No upload is scheduled with iOS
after the sheet closes. The app retries unfinished transfers using the same note keys.

The extension tries up to 10 MB of files per share. The app sends the rest the next time it runs.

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
`mobile` job, which does not hold up a deploy. On a Mac, `sh apps/mobile/scripts/test-ios-session.sh` exercises
concurrent refresh from two processes, offline and refused refreshes, and a share overtaken by a new sign-in.
