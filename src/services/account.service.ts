import Container, { Service } from 'typedi';
import { cache } from '@/cache';
import { SessionDBService } from '@/dbservice/session';
import { User } from '@/interfaces/users.interface';
import { ChatSessionModel } from '@/models/chat_session.model';
import { DeletedAccountModel, hashEmail } from '@/models/deleted_account.model';
import { UserModel } from '@/models/user.model';
import { UserProfileModel } from '@/models/user_profile.model';
import { UserService } from '@/services/users.service';

@Service()
export class AccountService {
  private sessionDBService = Container.get(SessionDBService);
  private userService = Container.get(UserService);

  // Removes the user's data for good. Payment records stay, as financial records. The sessions go last,
  // so a deletion that failed halfway can be repeated.
  public async deleteAccount(user: User): Promise<void> {
    const userId = user._id.toString();
    const email_hash = hashEmail(user.email);
    await DeletedAccountModel.updateOne({ email_hash }, { $setOnInsert: { email_hash } }, { upsert: true });
    await ChatSessionModel.deleteMany({ user_id: userId });
    await UserProfileModel.deleteMany({ user_id: userId });
    await this.userService.clearUserProfileCache(userId);
    await UserModel.findByIdAndDelete(userId);
    await cache.del('auth:' + userId);
    await this.sessionDBService.deleteAllSessionForUserId(userId);
  }
}
