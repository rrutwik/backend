I hit Google Sign-In error code 10 on Android in an Expo app. The account picker opened, I chose an account, and sign-in failed with `DEVELOPER_ERROR`. The sign-in code wasn't the cause. Google didn't recognise the certificate that had signed the app.

## What code 10 means

When an Android app uses Google's native sign-in, Google checks two things about it:

- its package name, such as `com.example.app`
- the SHA-1 fingerprint of the certificate that signed it

Both must match an Android OAuth client in your Google Cloud or Firebase project. If they don't, you get code 10. The [library's troubleshooting page](https://react-native-google-signin.github.io/docs/troubleshooting) says this error is always a mismatch between the app and that setup.

So don't start by rewriting the sign-in code.

## Why one app has several fingerprints

An Expo app can be signed by a different key depending on how it was built and installed:

- **A local build** is signed with the debug key in your project, usually `android/app/debug.keystore`.
- **An EAS build** is signed with the key stored in your Expo account.
- **An install from Google Play** is signed with Google's app signing key, not the one you uploaded with.

That is why sign-in can work on your own phone and fail for someone who installed the app from Play. Each of these fingerprints has to be registered.

## Find the fingerprint of the build that fails

Start with the exact file you installed. `apksigner` comes with the Android SDK build tools:

```bash
apksigner verify --print-certs app.apk
```

Compare its SHA-1 with the ones in Google Cloud. If it isn't there, you have found the problem.

To collect the others:

```bash
# Local builds, run from the project folder
keytool -list -v -keystore android/app/debug.keystore \
  -alias androiddebugkey -storepass android

# EAS builds
eas credentials -p android
```

Check that you use the keystore inside the project. There is often another one at `~/.android/debug.keystore`, with a different fingerprint.

For Play installs, open Play Console and look for App Integrity. It shows two certificates: the upload key and the app signing key. **The app signing key is the one that people's phones see.**

The library also has a tool that checks this setup:

```bash
npx @react-native-google-signin/config-doctor
```

## Register every fingerprint

In Google Cloud, create one Android OAuth client for each fingerprint, all with the same package name. If you use Firebase, add the fingerprints to the Android app in the project settings, then download `google-services.json` again.

The check happens on Google's side. Give a new fingerprint a few minutes before you decide it hasn't worked.

## The app code

The native library takes the **web** client ID, even on Android. The Android clients only need to exist in the same project.

```ts
import {
  GoogleSignin,
  isSuccessResponse,
} from '@react-native-google-signin/google-signin'

GoogleSignin.configure({
  webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
})

export async function signInWithGoogle(): Promise<string | null> {
  await GoogleSignin.hasPlayServices()
  const response = await GoogleSignin.signIn()

  if (!isSuccessResponse(response)) return null // the person closed the picker
  if (!response.data.idToken) throw new Error('Google returned no ID token')

  return response.data.idToken
}
```

Putting the Android client ID in `webClientId` is another common cause of the same error.

This library uses native code, so it doesn't run in Expo Go. You need a development build.

## If you are starting a new app

Google has deprecated the older Android sign-in SDK and recommends Credential Manager. [Expo's Google guide](https://docs.expo.dev/guides/google-authentication/) compares two libraries and says which of them supports it for free. You still register package names and fingerprints, so the checks above stay useful.

## Checklist

1. Read the SHA-1 from the build that fails.
2. Confirm the package name matches exactly.
3. Register the debug, EAS and Play app signing fingerprints.
4. Confirm `webClientId` is the web client's ID.
5. Test an install from Google Play before release, not only a local build.

## Key takeaway

Code 10 means Google doesn't recognise this signed app. Read the fingerprint from the build that fails, register it, and leave the sign-in code alone until those two match.
