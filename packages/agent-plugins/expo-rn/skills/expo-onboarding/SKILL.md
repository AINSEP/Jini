---
name: expo-onboarding
description: Guide a beginner through Expo account setup and a first preview with the Expo client on an iPhone or Android device.
---

# First preview with Expo

- **Expo** is the React Native framework and local development tooling. The Expo CLI serves your project from your computer.
- **the Expo preview client** is a free phone app that opens a development preview for projects compatible with its bundled native modules.
- **Expo Application Services (EAS)** provides hosted builds, submissions, and updates. A first preview with the Expo client needs no EAS build or paid plan.

## Physical iPhone

1. Ask whether the person already has an Expo account. If they need one, open [Expo sign-up](https://expo.dev/signup) in a browser and hand over control. Let the person enter their own email and password, finish any verification, and tell you when the account is ready. If they already have an account, open [Expo login](https://expo.dev/login) only if they need to check which account they are using.
2. Have the person install or open the [official preview client](https://expo.dev/go) and sign in with that Expo account on the phone.
3. From the project directory, guide the person to run `npx expo login` in their own terminal and sign in to the same account. Use `npx expo whoami` to check the CLI account after sign-in. The person handles every credential prompt. Keep passwords, verification codes, and tokens out of chat, screenshots, logs, and command arguments.
4. Start the local preview with `npx expo start --go`. With the phone and computer on the same network, scan the QR code and open the project in the Expo preview client. If the phone cannot reach the computer over the local network, explain tunnel mode and use `npx expo start --go --tunnel` if the person wants to try it.

## Android

For a local preview in the Expo preview client on Android, skip Expo account creation and sign-in. Start with `npx expo start --go` and scan the QR code from the Expo preview client.

Ask the person to confirm that the project opens on the handset. If their SDK or native dependencies require a different client, use the `expo-dev-client` skill to explain the development build path.
