import { createHash } from 'crypto';
import { model, Schema, Document } from 'mongoose';

// A one-way hash of the email of a deleted account, kept only so that deleting and signing up again
// does not hand out the free credits a second time.
interface DeletedAccount extends Document {
  email_hash: string;
}

const DeletedAccountSchema = new Schema<DeletedAccount>({
  email_hash: { type: String, required: true, unique: true },
}, { timestamps: true });

export const hashEmail = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

export const DeletedAccountModel = model<DeletedAccount>('deleted_account', DeletedAccountSchema);
DeletedAccountModel.syncIndexes({ background: true });
