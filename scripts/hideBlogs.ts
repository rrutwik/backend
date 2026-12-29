/**
 * Hides the blog posts reviewed on 29 Dec 2026, all except KEEP_SLUGS (sets `hidden: true`).
 * Hidden posts leave the blog list, search and sitemap; their pages stay up, marked noindex.
 *
 *   npm run blogs:hide               shows what would change, writes nothing
 *   npm run blogs:hide -- --apply    hides them
 *   npm run blogs:hide -- --undo     shows them again
 *
 * Writes through the raw collection, not BlogModel, so `updatedAt` keeps its value: hiding a post
 * is not a content change.
 */
import mongoose from 'mongoose';
import { dbConnection } from '../src/database';

const BLOG_COLLECTION = 'blogs';
const APPLY_FLAG = '--apply';
const UNDO_FLAG = '--undo';

/** Posts published after the review are never touched. */
const REVIEWED_UNTIL = new Date('2026-12-29T23:59:59Z');
/** Posts the review decided to hide. Any other count means the data changed, so nothing is written. */
const EXPECTED_HIDE_COUNT = 107;

const KEEP_SLUGS = [
  'instagram-business-manage-messages-meta-app-review',
  'google-sign-in-error-code-10-expo-android',
  'safari-ios-oauth-hang-expo-auth-session',
  'node-socketio-pm2-cluster-oci-sticky-sessions',
  'lets-encrypt-standalone-nginx-renewal-fix',
  'revenuecat-expo-platform-module-stubbing',
  'websocket-candle-aggregator-go-zerodha-kite-connect',
  'nse-intraday-foundation-model-patchtst',
  'apple-watch-voice-ai-websocket-pcm-go',
];

async function main() {
  const apply = process.argv.includes(APPLY_FLAG);
  const undo = process.argv.includes(UNDO_FLAG);
  if (apply && undo) throw new Error(`Use ${APPLY_FLAG} or ${UNDO_FLAG}, not both.`);

  await dbConnection();
  const blogs = mongoose.connection.collection(BLOG_COLLECTION);
  const toHide = { slug: { $nin: KEEP_SLUGS }, publishedAt: { $lte: REVIEWED_UNTIL } };

  const posts = await blogs.find(toHide).project({ slug: 1 }).sort({ publishedAt: -1 }).toArray();
  const keptCount = await blogs.countDocuments({ slug: { $in: KEEP_SLUGS } });

  posts.forEach((post) => console.log(post.slug));
  console.log(`\n${posts.length} posts to hide (expected ${EXPECTED_HIDE_COUNT}), ${keptCount} posts kept (expected ${KEEP_SLUGS.length}).`);

  if (posts.length !== EXPECTED_HIDE_COUNT || keptCount !== KEEP_SLUGS.length) {
    throw new Error('The counts do not match the review. Nothing was changed.');
  }

  if (apply) {
    const result = await blogs.updateMany(toHide, { $set: { hidden: true } });
    console.log(`Done: ${result.modifiedCount} posts hidden.`);
  } else if (undo) {
    const result = await blogs.updateMany(toHide, { $unset: { hidden: '' } });
    console.log(`Done: ${result.modifiedCount} posts shown again.`);
  } else {
    console.log(`Nothing was changed. Add "-- ${APPLY_FLAG}" to hide them.`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
