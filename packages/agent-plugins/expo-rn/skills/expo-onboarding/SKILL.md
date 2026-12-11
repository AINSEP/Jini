---
name: expo-onboarding
description: Guide beginners through creating an Expo account, signing in to Expo CLI and Expo Go, and opening a project on a phone or simulator. Use for first-time Expo setup, questions about Expo Go and EAS, or problems with QR codes, account matching, or SDK compatibility. For custom development builds, use the expo-dev-client skill.
license: Apache-2.0
---

# Expo Onboarding

## Explain the tools

- **Expo** is an open-source framework and set of tools for building React Native apps for iOS, Android, and the web.
- **Expo Go** is a free sandbox app for learning and trying out a project. Scan the QR code from your computer's development server to run the project's JavaScript inside Expo Go on your phone. Expo Go comes with a fixed set of native libraries. [Expo Go and development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- **Expo Services**, formerly **EAS** (Expo Application Services), are cloud services. **Expo Build** (EAS Build) compiles installable iOS and Android apps. **Expo Submit** (EAS Submit) uploads app builds to the stores. **Expo Update** (EAS Update) delivers JavaScript and asset changes to compatible installed builds over the air. The command-line tool is still called EAS CLI. [Expo service names](https://docs.expo.dev/eas-to-expo/)

Use a **development build** when the project needs a native library that Expo Go does not include, custom native configuration, or app-specific behavior such as remote push notifications. A development build is an installable debug version of your own app with Expo's developer tools. Load the `expo-dev-client` skill to help set one up.

## Guide account creation

1. If the user needs an account, offer to open [expo.dev/signup](https://expo.dev/signup) in their browser and explain the steps. If browser access is unavailable, give them the link.
2. Hand control to the user before they enter any details. They type their own email, choose and enter their username and password when prompted, submit the form, and complete any email or other verification themselves.
3. Let the user confirm when they are ready to continue. Never type, read, store, or ask for credentials or verification codes. Keep screenshots, browser inspection, and terminal capture away from sign-up and sign-in prompts.

## Sign in on the computer and phone

1. Have the user run `npx expo login` in their own terminal from the project directory. If they already have EAS CLI installed, they can run `eas login` instead. The two CLIs share sign-in state. The user completes any browser or terminal prompts privately. [Expo CLI authentication](https://docs.expo.dev/more/expo-cli/#authentication)
2. Have the user run `npx expo whoami` to check which account the CLI is using. They can compare the result themselves.
3. On the phone, install Expo Go from the [App Store](https://apps.apple.com/us/app/expo-go/id982107779) or [Google Play](https://play.google.com/store/apps/details?id=host.exp.exponent). Have the user open Expo Go, tap the account icon, and sign in with the same Expo account.

## Open the project

From the project directory, run `npx expo start` and keep the development server running. If the terminal says it is targeting a development build and the project works in Expo Go, stop the server and restart with `npx expo start --go`.

- **Physical iPhone** — Expo Go and Expo CLI must be signed in to the same Expo account to open the project. Connect the iPhone and computer to the same Wi-Fi network or use a tunnel. Scan the terminal QR code with the iPhone Camera app and tap the link. [Expo Go sign-in requirements](https://docs.expo.dev/troubleshooting/expo-go-sign-in-required/)
- **Physical Android phone** — Open Expo Go and use its QR scanner. Android can open the project without signing in to Expo Go. Use the same Wi-Fi network or a tunnel.
- **iOS Simulator or Android Emulator** — No phone sign-in is required. With the simulator or emulator set up, press `i` for iOS or `a` for Android in the development server terminal. [Expo CLI shortcuts](https://docs.expo.dev/more/expo-cli/)

## Troubleshoot a project that won't open

- **Different accounts** — Have the user compare `npx expo whoami` with the account shown in Expo Go. Have them correct the sign-in, restart the server if they switched accounts, and scan again.
- **Network or tunnel** — Confirm the phone and computer are on the same Wi-Fi and the server is still running. If the phone cannot reach the computer, stop the server, run `npx expo start --tunnel`, and scan the new QR code. Keep the `--go` flag if you needed it to target Expo Go. Expo's tunnel in SDK 58 and later requires CLI sign-in. [Development server connection](https://docs.expo.dev/troubleshooting/development-server-connection/)
- **SDK version mismatch** — Check the project's `expo` version in `package.json`. The installed Expo Go app must support the same Expo SDK. Use a compatible Expo Go version where available, upgrade the project, or use a development build. [Expo Go version mismatch](https://docs.expo.dev/troubleshooting/expo-go-version-mismatch/)
- **Firewall** — Check whether a computer firewall or restricted Wi-Fi is blocking access to the development server. On iPhone, also check the Local Network permission for Expo Go. Try a trusted network or an allowed tunnel.
