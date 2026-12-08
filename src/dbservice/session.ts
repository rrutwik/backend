import { cache } from "@/cache";
import { DatabaseException } from "@/exceptions/DependencyException";
import { Session } from "@/interfaces/session.interface";
import { SessionModel } from "@/models/session.model";
import { logger } from "@/utils/logger";
import { Service } from "typedi";

// Versioned: the previous release stored a different format under 'session_cache_' and cannot read this
// one, which matters while both run during a reload and after a rollback.
const SESSION_CACHE_PREFIX = 'session_cache_v2_';
// How long a looked-up session is served from Redis before Mongo is asked again.
const SESSION_CACHE_TTL_MS = 60 * 60 * 1000;
// A used refresh token still works for this long, because a page fires several requests at once and
// each of them refreshes with the same token.
const REFRESH_REUSE_GRACE_MS = 30 * 1000;

@Service()
export class SessionDBService {
    public async createSessionForUserId(user_id: string, session_token: string, refresh_token: string, expiresAt: Date, refreshExpiresAt: Date) {
        const session = await SessionModel.create({ user_id, session_token, refresh_token, expiresAt, refreshExpiresAt });
        return session;
    }

    public async getSessionBySessionToken(sessionToken: string): Promise<Session> {
        try {
            const cacheKey = SESSION_CACHE_PREFIX + sessionToken;
            const cachedSession = await cache.getShared<Session>(cacheKey);
            if (cachedSession) {
                return cachedSession;
            }
            const session = await SessionModel.findOne({ session_token: sessionToken });
            if (!session) return null;
            await cache.setShared(cacheKey, session, SESSION_CACHE_TTL_MS);
            // A logout between the read and the write above would leave a deleted session cached.
            if (!(await SessionModel.exists({ session_token: sessionToken }))) {
                await cache.del(cacheKey);
                return null;
            }
            return session;
        } catch (error) {
            // Not "no such session": that would sign the user out because the database had a hiccup.
            logger.error(`Error while finding a session by session token: ${error}`);
            throw new DatabaseException(error);
        }
    }

    // Marks the refresh token as used and returns its session, or null if the token is unknown or was
    // already used longer ago than the grace period. Never cached: it must see logouts immediately.
    public async consumeRefreshToken(refreshToken: string): Promise<Session> {
        try {
            const now = new Date();
            const session = await SessionModel.findOneAndUpdate(
                {
                    refresh_token: refreshToken,
                    $or: [{ rotated_at: null }, { rotated_at: { $gt: new Date(now.getTime() - REFRESH_REUSE_GRACE_MS) } }]
                },
                // $min keeps the first use time, so repeated calls cannot keep extending the grace period.
                { $min: { rotated_at: now } },
                { new: true }
            );
            return session;
        } catch (error) {
            logger.error(`Error while using a refresh token: ${error}`);
            throw new DatabaseException(error);
        }
    }

    public async deleteAllSessionForUserId(user_id: string): Promise<void> {
        try {
            const sessions = await SessionModel.find({ user_id: user_id }, { session_token: 1 });
            await SessionModel.deleteMany({ user_id: user_id });
            // After the delete: a lookup caching one of these right now re-checks Mongo and sees it is gone.
            await Promise.all(sessions.map((session) => cache.del(SESSION_CACHE_PREFIX + session.session_token)));
        } catch (error) {
            const errorMessage = `Error while deleting all sessions for user id: ${user_id}`;
            logger.error(errorMessage);
            throw new DatabaseException(error);
        }
    }
}
