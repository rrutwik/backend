import { cleanEnv, port, str, bool, num } from 'envalid';
import { config } from 'dotenv';

config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

export const env = cleanEnv(process.env, {
  NODE_ENV: str({ default: 'development' }),
  PORT: port({ default: 3000 }),
  // Address to listen on. Unset means every interface (local dev); production sets 127.0.0.1 so only nginx reaches it.
  HOST: str({ default: undefined }),
  CREDENTIALS: bool({ default: true }),
  SECRET_KEY: str({ default: 'secretKey' }),
  ADMIN_API_KEY: str(),
  LOG_FORMAT: str({ default: 'dev' }),
  LOG_DIR: str({ default: '../logs' }),
  ORIGINS: str({ default: '*' }),

  DB_HOST: str({ default: 'localhost' }),
  DB_URL: str({ default: 'mongodb://localhost:27017' }),
  DB_PORT: port({ default: 27017 }),
  DB_NAME: str({ default: 'devDatabase' }),
  DB_USERNAME: str({ default: 'root' }),
  DB_PASSWORD: str({ default: 'password' }),

  REDIS_URL: str({ default: 'redis://127.0.0.1:6379' }),


  GOOGLE_CLIENT_SECRET: str({ default: '' }),
  GOOGLE_CLIENT_ID: str({ default: '' }),
  GEMINI_API_KEY: str({ default: '' }),
  GEMINI_MODEL_NAME: str({ default: 'gemini-3.5-flash' }),
  // Answers when the main model fails, usually because its free limit is used up.
  GEMINI_FALLBACK_MODEL_NAME: str({ default: 'gemini-3.5-flash-lite' }),
  MAXIMUM_CHAT_BUFFER: num({ default: 10 }),

  // Card-chess matchmaking bots (fill the lobby / opponents when few real players are online)
  BOTS_ENABLED: bool({ default: false }),
  BOT_COUNT: num({ default: 50 }),
});
