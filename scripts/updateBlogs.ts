/**
 * Replaces the text of the 9 kept blog posts with the rewrites in scripts/blog-rewrites/, through
 * POST /blogs on this server (it updates a post when the slug exists and keeps publishedAt).
 *
 *   NODE_ENV=production npx ts-node --transpile-only -r tsconfig-paths/register scripts/updateBlogs.ts
 *
 *   (no flag)   shows what would change, sends nothing
 *   --apply     saves the current posts to BACKUP_FILE, then updates them
 *   --undo      puts the saved posts back
 */
import axios from 'axios';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { env } from '../src/env';

const API_URL = `http://127.0.0.1:${env.PORT}/blogs`;
const REWRITES_DIR = path.join(__dirname, 'blog-rewrites');
/** logs/ is not in git, so this stays on the server. */
const BACKUP_FILE = path.join(__dirname, '../logs/blogs-before-rewrite.json');
const APPLY_FLAG = '--apply';
const UNDO_FLAG = '--undo';
const REQUEST_TIMEOUT_MS = 10_000;
const WORDS_PER_MINUTE = 200;

interface PostUpdate {
  slug: string;
  title: string;
  excerpt: string;
  tags: string[];
  readTime: string;
  content: string;
}

const REWRITES: Omit<PostUpdate, 'content' | 'readTime'>[] = [
  {
    slug: 'instagram-business-manage-messages-meta-app-review',
    title: 'Getting instagram_business_manage_messages Through Meta App Review',
    excerpt: 'Which Instagram messaging permission you need, how to prepare the review video and notes, and what changed for new apps.',
    tags: ['Meta App Review', 'Instagram API', 'PostIQ', 'Webhooks'],
  },
  {
    slug: 'google-sign-in-error-code-10-expo-android',
    title: 'How I Fixed Google Sign-In Error Code 10 on Android with Expo',
    excerpt: 'Error code 10 means Google does not recognise the certificate that signed your app. How to find and register the right SHA-1 for local, EAS and Play builds.',
    tags: ['Expo', 'Android', 'Google Sign-In', 'Firebase', 'EAS'],
  },
  {
    slug: 'safari-ios-oauth-hang-expo-auth-session',
    title: 'Expo OAuth Login Hangs on iPhone: What to Check',
    excerpt: 'The iOS login sheet closes only when it sees your app\'s scheme. Four checks for an expo-auth-session flow that gets stuck after login.',
    tags: ['Expo', 'OAuth', 'iOS', 'AuthSession'],
  },
  {
    slug: 'node-socketio-pm2-cluster-oci-sticky-sessions',
    title: 'Socket.IO with PM2 Cluster Mode, Without Sticky Sessions',
    excerpt: 'How my game server runs Socket.IO on two PM2 processes with WebSocket-only clients and a Redis adapter, and what that setup gives up.',
    tags: ['Node.js', 'Socket.IO', 'PM2', 'Redis', 'WebSockets'],
  },
  {
    slug: 'lets-encrypt-standalone-nginx-renewal-fix',
    title: 'Why Certbot Standalone Mode Breaks Renewal on Nginx, and How to Fix It',
    excerpt: 'Standalone mode needs port 80, which Nginx already uses. How to switch renewals to webroot, reload Nginx, and monitor the expiry date.',
    tags: ['Nginx', "Let's Encrypt", 'Certbot', 'DevOps', 'TLS'],
  },
  {
    slug: 'revenuecat-expo-platform-module-stubbing',
    title: 'RevenueCat in an Expo App with a Web Build',
    excerpt: 'When you still need a web stub for RevenueCat, how to tie purchases to your own users, and how to let the backend decide who has paid.',
    tags: ['Expo', 'RevenueCat', 'Subscriptions', 'Firebase', 'TypeScript'],
  },
  {
    slug: 'websocket-candle-aggregator-go-zerodha-kite-connect',
    title: 'Building 1-Minute Candles in Go from the Zerodha Kite WebSocket',
    excerpt: 'Parsing Kite Connect ticks in Go, and two candle bugs to avoid: volume lost between minutes and candles that never close.',
    tags: ['Go', 'Zerodha Kite Connect', 'WebSockets', 'TimescaleDB'],
  },
  {
    slug: 'nse-intraday-foundation-model-patchtst',
    title: 'PatchTST on NSE 1-Minute Candles: Data, Splits and Costs',
    excerpt: 'What to get right around a time-series model for NSE intraday data: features, splitting by time, simple rules to beat, and real costs.',
    tags: ['PatchTST', 'NSE', 'Algo Trading', 'Python'],
  },
  {
    slug: 'apple-watch-voice-ai-websocket-pcm-go',
    title: 'Voice AI on Apple Watch: Check the Networking Rules First',
    excerpt: 'watchOS blocks WebSockets for most apps, and the simulator hides it. The designs that are allowed, and how to send audio in the right format.',
    tags: ['watchOS', 'Go', 'WebSockets', 'Voice AI', 'Swift'],
  },
];

const readTimeOf = (content: string) => `${Math.ceil(content.split(/\s+/).length / WORDS_PER_MINUTE)} min read`;

const loadRewrites = (): PostUpdate[] =>
  REWRITES.map((meta) => {
    const content = readFileSync(path.join(REWRITES_DIR, `${meta.slug}.md`), 'utf8').trim();
    return { ...meta, content, readTime: readTimeOf(content) };
  });

// Throws when a slug is unknown, so a typo can never create a new post.
async function fetchPost(slug: string): Promise<PostUpdate> {
  const res = await axios.get(`${API_URL}/${slug}`, { timeout: REQUEST_TIMEOUT_MS });
  const { title, excerpt, tags, readTime, content } = res.data.data;
  return { slug, title, excerpt, tags, readTime, content };
}

async function sendPosts(posts: PostUpdate[]) {
  for (const post of posts) {
    await axios.post(API_URL, post, { timeout: REQUEST_TIMEOUT_MS, headers: { 'x-api-key': env.ADMIN_API_KEY } });
    console.log(`Updated: ${post.slug}`);
  }
  console.log(`\nDone: ${posts.length} posts updated.`);
}

async function main() {
  const apply = process.argv.includes(APPLY_FLAG);
  const undo = process.argv.includes(UNDO_FLAG);
  if (apply && undo) throw new Error(`Use ${APPLY_FLAG} or ${UNDO_FLAG}, not both.`);

  if (undo) {
    if (!existsSync(BACKUP_FILE)) throw new Error(`No saved posts found at ${BACKUP_FILE}`);
    await sendPosts(JSON.parse(readFileSync(BACKUP_FILE, 'utf8')) as PostUpdate[]);
    return;
  }

  const rewrites = loadRewrites();
  const current: PostUpdate[] = [];
  for (const post of rewrites) {
    const old = await fetchPost(post.slug);
    current.push(old);
    console.log(`${post.slug}\n  old: ${old.title} (${old.readTime})\n  new: ${post.title} (${post.readTime})`);
  }

  if (!apply) {
    console.log(`\n${rewrites.length} posts ready. Nothing was changed. Add ${APPLY_FLAG} to update them.`);
    return;
  }

  // Keep the first backup: on a second run the current posts are already the rewrites.
  if (!existsSync(BACKUP_FILE)) {
    writeFileSync(BACKUP_FILE, JSON.stringify(current, null, 2));
    console.log(`\nOld posts saved to ${BACKUP_FILE}\n`);
  }
  await sendPosts(rewrites);
}

// Print the message only: the full axios error includes the request headers, and so the admin key.
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Update failed');
  process.exitCode = 1;
});
