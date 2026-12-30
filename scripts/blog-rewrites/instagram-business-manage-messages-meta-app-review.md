PostIQ replies to Instagram messages for creators and small businesses. To do that for accounts that aren't ours, it needed Meta's approval for `instagram_business_manage_messages`. This post covers what that permission is, how I'd prepare the review, and what has changed for new apps.

## Check which permission you need first

Meta has similar permission names for different login methods:

- **`instagram_business_manage_messages`** belongs to the Instagram API with Instagram Login. People log in with Instagram, no Facebook Page is needed, and calls go to `graph.instagram.com`.
- **`instagram_manage_messages`** is used by the Instagram API with Facebook Login, where the Instagram account must be linked to a Facebook Page. It is also the name used by the newer Unified Login, which doesn't need a Page.

**If you are starting now, use Unified Login.** Meta's [migration guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide) says newly created apps can't set up the Instagram Login version any more. Existing apps keep working, and Meta hasn't given an end date. The [platform overview](https://developers.facebook.com/documentation/instagram-platform/overview) compares the options.

The review advice below applies to both, because the reviewer's job is the same: see the permission being used in your app.

## Make the reviewer's path short

A reviewer starts with nothing: no account in your app, no connected Instagram profile and no knowledge of your screens. Every step you skip is a place where they can get stuck.

Record the video from a logged-out state and show the whole path:

1. Sign in to the app.
2. Connect an Instagram professional account, including the permission screen.
3. Create a reply rule, for example for the word "pricing".
4. Send "pricing" from a second Instagram account.
5. Show the message arriving in the app.
6. Show the reply arriving in Instagram.
7. Disconnect the account.

Write the same steps as a numbered list in the review notes. Use the same accounts, button names and test word in both. If the notes and the video disagree, the reviewer can't tell which one is right.

## Say exactly what the permission does

Keep the explanation short and only describe what is visible in the app. For a keyword reply feature, this is enough:

```text
The app uses instagram_business_manage_messages to receive messages sent to
an Instagram professional account that its owner has connected, and to reply
to them. Replies are sent only after someone messages the account, based on
rules the account owner has created.
```

Leave out your architecture, your roadmap and any feature the reviewer can't open.

## Check the webhook signature

Meta sends each new message to your webhook. The address is public, so check that a request really came from Meta before you use it. Meta signs the raw body with your app's secret and puts the result in the `X-Hub-Signature-256` header.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

const SIGNATURE_PREFIX = 'sha256='

function hasValidSignature(rawBody: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith(SIGNATURE_PREFIX)) return false

  const expected = createHmac('sha256', process.env.INSTAGRAM_APP_SECRET!)
    .update(rawBody)
    .digest()
  const received = Buffer.from(header.slice(SIGNATURE_PREFIX.length), 'hex')

  return received.length === expected.length && timingSafeEqual(received, expected)
}

app.post('/webhooks/instagram', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!hasValidSignature(req.body, req.header('x-hub-signature-256'))) {
    return res.sendStatus(401)
  }

  await queue.add('instagram-webhook', JSON.parse(req.body.toString('utf8')))
  res.sendStatus(200)
})
```

Use `express.raw` on this route. If a JSON parser runs first, the original bytes are lost and the signature won't match. The Instagram Login setup has its own app ID and secret, so make sure you use the right pair.

Log the time and account ID of each webhook, but not the message text. During a review this tells you how far the reviewer got. No webhook means the problem is in the setup. A webhook without a reply means the problem is in your code.

## Make the privacy policy specific

"We collect social account data" is too vague. For a messaging feature, say:

- which Instagram data you store, including message text if you keep it
- why you need it
- how long you keep it
- how someone disconnects their account
- how someone gets their data deleted

Then check that the app does what the policy says. Disconnecting should stop the reply rules and delete the stored access token. If your policy says that access is also revoked at Meta, your code has to do that too: deleting a row from your own database doesn't.

## Before you submit

- Log out and follow your own notes from the first step, with the reviewer's account.
- Confirm the test account is a professional account.
- Confirm webhooks arrive for that exact account.
- Watch the video once with the notes next to it.
- Ask for only the permissions the video shows.

## Key takeaway

A review is a test of whether a stranger can see your permission being used. Prepare the reviewer's path as carefully as the feature itself, and check which login method Meta offers for new apps before you build on one.
