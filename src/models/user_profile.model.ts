import { model, Schema, Document, Model } from 'mongoose';
import { PasswordResetObject, User, UserProfile } from '@interfaces/users.interface';
import { getHashedPassoword } from '@/utils/encrypt';
import { logger } from '@/utils/logger';

const UserProfileSchema: Schema = new Schema({
  user_id: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  first_name: {
    type: String,
    required: false,
    default: ''
  },
  last_name: {
    type: String,
    required: false,
    default: ''
  },
  credits: {
    type: Number,
    required: true,
    default: 10
  },
  // Ids of replies that were charged and not yet finished. A refund removes the id in the same
  // update that returns the credit, so each charge can be refunded only once.
  pending_charges: {
    type: [String],
    default: [],
    select: false
  },
  avatar: {
    type: Buffer,
    default: null,
    required: false
  },
  language: {
    type: String,
    required: false,
    default: 'en'
  }
}, { timestamps: true
});

export const UserProfileModel = model<UserProfile & Document>('user_profile', UserProfileSchema);
UserProfileModel.syncIndexes({ background: true });;
