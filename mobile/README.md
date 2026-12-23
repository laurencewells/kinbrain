# Kinbrain app

The Flutter web app for [Kinbrain](../README.md): chat with Kinbrain, the family calendar, to-dos and the household "brain" (people, places, pets and things it remembers). Light and dark themes follow the device. The Worker serves it at `/app/`, where it installs to the home screen as a PWA; there are no native iOS or Android builds.

## Run it

Against your own Kinbrain server:

```bash
flutter run -d chrome --dart-define=KINBRAIN_API_BASE_URL=https://<your-domain>
```

Or in demo mode, with a made-up household and no server:

```bash
flutter run -d chrome --dart-define=KINBRAIN_DEMO=true
```

Family members sign in with the email address they were invited with; the server emails a 6-digit code (it needs `RESEND_API_KEY`).

## Develop

```bash
flutter analyze
flutter test
npm run icons   # from the repo root, after changing assets/icon/*.svg
```

- `lib/net/api_client.dart`: the HTTP API (`/api/mobile/*`) behind the `KinbrainApi` interface.
- `lib/net/demo_api.dart`: the demo household used by `KINBRAIN_DEMO`.
- `lib/theme/`: the icy light/dark palette and the logo (drawn in code).
