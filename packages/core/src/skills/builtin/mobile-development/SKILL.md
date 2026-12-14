---
name: mobile-development
description: Mobile app development with React Native, Expo, Flutter, or Capacitor, covering navigation, platform APIs, offline behavior, performance, and store-ready builds. Use for mobile screens, native-module integration, or app configuration changes.
applicability: [mobile, react-native, expo, flutter, capacitor]
---

# Mobile Development

## Scope

Confirm the stack from the profile/dependencies first: React Native (Bare or
Expo managed), Flutter, or Capacitor-wrapped web. Platform guidance below is
marked where it diverges; shared discipline first.

## Shared discipline

1. **Device-first verification.** Test on a real device or emulator/simulator
   at a small screen size + a large one, light and dark mode. Simulator-only
   confidence misses touch targets, safe areas, and keyboard behavior.
2. **Navigation owns state.** Screen params are serializable and minimal;
   deep-linkable routes for notifications/web fallbacks. Back behavior
   (Android hardware back, gestures) is part of the UX contract.
3. **Offline and flaky networks.** Every network screen needs loading,
   empty, error, and offline states; mutations queue or fail gracefully with
   retry — never silent data loss on connectivity drops.
4. **Performance budgets.** Startup time and list scroll frame budgets are
   user-visible features: lazy-load heavy screens, virtualize lists, avoid
   layout thrash in render, compress images before bundling.
5. **Secrets stay out of the app.** API keys that must be secret belong
   server-side with short-lived tokens; anything in the bundle is public.

## React Native / Expo

- Prefer Expo managed workflow where the project uses it: config via
  `app.json`/`app.config`, EAS builds/profiles, Expo Router file routes.
  Don't eject or touch native directories without the project doing so.
- Lists via `FlatList` with `keyExtractor`, `getItemLayout` where fixed;
  memoize row components. Hooks discipline follows `react-patterns`.
- Native modules only through the project's autolinking/config plugins;
  document any prebuild implications.

## Flutter

- `StatelessWidget` by default, state localized; Riverpod/Bloc/provider per
  project convention — no parallel state systems.
- Const constructors, `ListView.builder`, and deferred heavy work in
  `initState`-safe patterns; respect platform theming (Material/Cupertino)
  per project choice.

## Capacitor

- The web app is the product; keep native bridges thin (plugins for camera,
  biometrics, storage). Respect CSP and the asset bundle rules of the
  project; test in the actual WebView, not only desktop Chrome.

## Pitfalls

- Fixed pixel layouts breaking on notch/gesture-bar devices; missing
  safe-area handling.
- Shipping console logs and dev menus in release builds.
- Permission prompts at first launch for features not yet used.
- `latest` native dependencies without a tested device pass.

## Verification

- Run on device/emulator: cold start, the changed flow, background/foreground
  resume, and one airplane-mode pass.
- Build the release artifact the project ships (EAS/`flutter build`/Gradle)
  and confirm it installs and launches.
