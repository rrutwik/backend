I used RevenueCat for subscriptions in an Expo app that also had a web version. The purchase call was the easy part. The work was in keeping purchase code out of the web build, tying each purchase to the right user, and not trusting the app about who has paid.

## Do you still need a web stub?

When you import a native module in a web build, the build or the page can break. A stub is a second file with the same functions that does nothing on web.

RevenueCat's React Native SDK can now [sell on the web](https://github.com/RevenueCat/react-native-purchases) through RevenueCat Billing. So decide first:

- **You want to sell on your website:** use the SDK's web support. You don't need a stub.
- **You sell only in the mobile apps:** a stub is still a simple way to keep purchase code out of the web build.

The rest of this post is about the second case.

## Two files, one import

```text
billing/purchases.ts        used on iOS and Android
billing/purchases.web.ts    used on web
```

Everything else imports from `billing/purchases`. Metro picks the `.web.ts` file for web builds. The name without a suffix matters: TypeScript needs it to find the types.

The web file:

```ts
import type { PurchasesPackage } from 'react-native-purchases'

export const canPurchase = false

export async function identifyUser(_userId: string): Promise<void> {}

export async function getPackages(): Promise<PurchasesPackage[]> {
  return []
}
```

`import type` is removed when the code is built, so no native code reaches the browser. Screens check `canPurchase` and show "Subscriptions are managed in the mobile app" when it is false.

## Configure once, then switch users

`Purchases.configure()` should run once. When a different person signs in, call `logIn()` instead.

```ts
import { Platform } from 'react-native'
import Purchases, { type PurchasesPackage } from 'react-native-purchases'

export const canPurchase = true

let configured = false

export async function identifyUser(userId: string): Promise<void> {
  if (configured) {
    await Purchases.logIn(userId)
    return
  }

  const apiKey = Platform.select({
    ios: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
    android: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
  })
  if (!apiKey) throw new Error('RevenueCat API key is missing')

  Purchases.configure({ apiKey, appUserID: userId })
  configured = true
}

export async function getPackages(): Promise<PurchasesPackage[]> {
  const offerings = await Purchases.getOfferings()
  return offerings.current?.availablePackages ?? []
}
```

Use your own account ID as the RevenueCat user ID. I used the Firebase user ID. It lets your backend match a purchase to an account without guessing. Don't use an email address, because people change them.

## Show the store's price

Don't write prices in the app. The store knows the person's country and currency:

```ts
const label = pkg.product.priceString // for example ₹499.00 or $4.99
```

## Cancelling is not an error

When someone closes the payment sheet, the SDK throws. Handle that case separately, or people see an error message for changing their mind.

```ts
export async function buy(pkg: PurchasesPackage): Promise<boolean> {
  try {
    const { customerInfo } = await Purchases.purchasePackage(pkg)
    return Object.keys(customerInfo.entitlements.active).length > 0
  } catch (error) {
    if ((error as { userCancelled?: boolean }).userCancelled) return false
    throw error
  }
}
```

## Let the backend decide who has paid

The app can use the result above to unlock the screen quickly. The backend should make its own decision, because an app can be modified.

RevenueCat calls your webhook when something changes. [Its docs](https://www.revenuecat.com/docs/integrations/webhooks) recommend three things: check the authorization header, answer quickly, and fetch the customer's current state instead of working it out from each event.

```ts
const webhookAuth = process.env.REVENUECAT_WEBHOOK_AUTH
if (!webhookAuth) throw new Error('REVENUECAT_WEBHOOK_AUTH is missing')

app.post('/webhooks/revenuecat', async (req, res) => {
  if (req.header('authorization') !== webhookAuth) return res.sendStatus(401)

  // The job asks RevenueCat for this customer's current subscriptions.
  await queue.add('sync-subscription', { appUserId: req.body.event.app_user_id })
  res.sendStatus(200)
})
```

Return exactly 200. RevenueCat treats any other status as a failure and sends the event again. The same event can arrive twice, and fetching the current state makes that harmless.

If you do read entitlements from the event, use the `entitlement_ids` list. The single `entitlement_id` is [deprecated](https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields).

## When no products appear

An empty list is usually a setup problem, not a code problem. Check that:

1. the bundle ID and package name match in the store, RevenueCat and Expo
2. the product exists in the store and is available to your test account
3. the product is attached to an offering, and that offering is the current one
4. you are using a development build, since Expo Go only simulates purchases

Show a clear message for this state while you test. "No current offering" is easier to act on than an empty screen.

## Don't forget restore

People change phones and reinstall apps. Put a "Restore purchases" button where they manage their subscription, and after `Purchases.restorePurchases()`, have the backend check again.

## Key takeaway

Keep purchase code behind one small file, use your own account ID everywhere, and let the backend ask RevenueCat who has paid. And check whether you still need the web stub at all, because the SDK may already do what you want.
