import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } from '@/config';
import { HttpException } from '@/exceptions/HttpException';
import { GoogleLoginBody } from '@/interfaces/auth.interface';
import { logger } from '@/utils/logger';
import { google, Auth } from 'googleapis';

export const oauth2Client = new google.auth.OAuth2(
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
);

// Generate a url that asks permissions for the user's email and profile
export const scopes = [
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email'
];
export interface GoogleUserInfo {
  id: string;
  email: string;
  verified_email: boolean;
  name: string;
  given_name: string;
  family_name: string;
  picture: string;
  locale: string;
}

if (!GOOGLE_CLIENT_ID) {
  logger.error('GOOGLE_CLIENT_ID is not set: every Google login will be rejected.');
}

// `audience` rejects ID tokens that Google issued to some other app. Without it, anyone who runs a
// site with Google sign-in could replay a visitor's token here and be logged in as that visitor.
async function verifyGoogleIdToken(client: Auth.OAuth2Client, idToken: string): Promise<Auth.TokenPayload> {
  const ticket = await client.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
  const payload = ticket.getPayload();
  if (!payload?.email || !payload.email_verified) {
    throw new HttpException(401, 'Google account email is not verified');
  }
  return payload;
}

export async function getGoogleUserInfo(body: GoogleLoginBody): Promise<Auth.TokenPayload> {
  try {
    return await verifyGoogleIdToken(oauth2Client, body.credential);
  } catch (error) {
    throw rejected('Failed to verify Google credential', error);
  }
}

// Google's messages can end with the whole token ("...: <token>"), so only their first part is logged.
function rejected(what: string, error: Error): HttpException {
  if (error instanceof HttpException) return error;
  logger.error(`${what}: ${error.message.split(':')[0]}`);
  return new HttpException(401, 'Google sign-in failed');
}

export async function getGoogleUserInfoFromCode(code: string, redirectUri: string): Promise<Auth.TokenPayload> {
  try {
    const client = new google.auth.OAuth2(
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      redirectUri
    );
    const response = await client.getToken(code);
    return await verifyGoogleIdToken(client, response.tokens.id_token);
  } catch (error) {
    // Only the message: the full error object can carry the code and client secret of the token request.
    throw rejected('Failed to exchange Google code', error);
  }
}
