An Expo sign-in flow of mine got stuck on a real iPhone. The provider accepted the login, but the browser sheet stayed open and the app never got a result. This post explains how that sheet decides to close, and the order in which I'd check a flow that hangs.

## How the sheet closes on iOS

On iOS, Expo opens the login page with Apple's `ASWebAuthenticationSession`. It looks like Safari inside your app. It waits for one thing: a redirect to a URL that starts with your app's scheme, for example `myapp://`.

When it sees that URL, it closes and gives the URL to your app. Until then, it stays open. An `https://` page that says "Login successful" doesn't count, even if the login worked.

So a sheet that hangs after login usually means one thing: **the last redirect never reached your app's scheme.** [Expo's WebBrowser docs](https://docs.expo.dev/versions/latest/sdk/webbrowser/) say the same: the redirect has to use the scheme from your app config, `demo://` and not `https://`.

## Check 1: print the redirect address

Don't assume you know what it is. Print it in the build that fails.

```ts
import * as AuthSession from 'expo-auth-session'

const redirectUri = AuthSession.makeRedirectUri({
  scheme: 'myapp',
  path: 'oauth/callback',
})

console.log('redirectUri', redirectUri)
```

The value changes with the environment. A development or production build gives you `myapp://oauth/callback`. Expo Go can't use your custom scheme, so it gives you an `exp://` address. The web gives you an `https://` one.

Register the exact value with your provider. Providers compare the whole string, so a missing path or an extra slash is enough to fail.

## Check 2: confirm the scheme is in the build

```json
{
  "expo": {
    "scheme": "myapp"
  }
}
```

The scheme is built into the native app. If you add or change it, make a new build. Reloading the JavaScript isn't enough.

## Check 3: look for a page in the middle

Some setups send the provider back to a web page first, and that page then opens the app:

```text
provider -> https://example.com/callback -> myapp://oauth/callback
```

If that page fails to redirect, the sheet stays there. Where the provider allows it, redirect straight to the app's scheme. If you need the web page, make it send a real HTTP redirect instead of relying on JavaScript, and test it on its own.

Some providers don't allow custom schemes for every type of client. Check that you created a native or iOS client and not a web one. For Google, Expo now recommends a [native sign-in library](https://docs.expo.dev/guides/google-authentication/) instead of this flow.

## Check 4: log what comes back

```ts
const result = await promptAsync()

console.log('auth result', result.type)
if (result.type === 'error') {
  console.log(result.error?.code, result.error?.description)
}
```

- **Nothing is printed:** the sheet is still waiting. Go back to checks 1 to 3.
- **`cancel` or `dismiss`:** the sheet was closed before a redirect arrived.
- **`error`:** the redirect works, and the provider refused the request.
- **`success`:** the redirect works. If the app still looks stuck, the problem is in the token exchange.

Don't log the full result in production. It contains the login code.

## What `maybeCompleteAuthSession()` is for

You'll often see this line in iPhone fixes:

```ts
WebBrowser.maybeCompleteAuthSession()
```

It is for the web version of your app, where the login opens in a separate window that has to be closed. On iOS and Android it returns "Not supported on this platform". Keep it if you ship a web version, but it can't fix a hang on an iPhone.

## Keep the client secret on the server

If the provider gave you a client secret, don't put it in the app, because anyone can extract it. Send the login code and the PKCE verifier to your backend and exchange them there. The backend must send the same redirect address that the app used.

This won't fix a hang, but it splits the problem in two: the app only has to receive a code, and the server does the rest.

## Test on a real iPhone

Test with a development build or a TestFlight build, not only in the simulator or Expo Go. Expo Go uses a different redirect address, so a login that works there proves little about the app you will ship.

## Key takeaway

The login sheet on iOS closes when it sees your app's scheme, and not before. If it hangs, print the redirect address, compare it with what the provider has, and find the step that never gets to `myapp://`.
