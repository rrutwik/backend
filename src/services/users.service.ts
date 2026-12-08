import Container, { Service } from 'typedi';
import { User, UserProfile } from '@interfaces/users.interface';
import { UserModel } from '@/models/user.model';
import { UserProfileModel } from '@/models/user_profile.model';
import { AuthService } from './auth.service';
import { randomUUID } from 'crypto';
import { Auth } from 'googleapis';
import axios from 'axios';
import { cache } from '@/cache';

@Service()
export class UserService {
  private authService = Container.get(AuthService);

  public async findUserByEmail(email: string): Promise<User> {
    const findUser = await UserModel.findOne({ email: email });
    if (!findUser) {
      return null;
    }
    return findUser.toJSON();
  }

  public async createUserFromGoogle(googleUser: Auth.TokenPayload): Promise<User> {
    const { email } = googleUser;
    const user = await this.authService.signupwithemail(email);
    return user;
  }

  public async createUserFromPhone(phone: string): Promise<User> {
    const user = await this.authService.signupwithphone(phone);
    return user;
  }

  public async fetchAvatarFromURL(url: string): Promise<Buffer> {
    if (!url) {
      return null;
    }
    const response = await axios.get(url, { responseType: 'arraybuffer' });
    return Buffer.from(response.data);
  }
  
  public async getUserFromID(_id: string): Promise<User> {
    const key = "auth:" + _id;
    let findUser: User = await cache.get(key);
    if (findUser) return findUser;
    findUser = await UserModel.findById(_id);
    if (findUser) {
      cache.set(key, findUser, 30 * 60 * 1000);
      return findUser;
    }
    return null;
  }

  private getUserProfileKey(userId: string) {
    return "user:profile:" + userId;
  }

  public async clearUserProfileCache(userId: string) {
    const key = this.getUserProfileKey(userId.toString());
    await cache.del(key);
  }

  public async getUserProfile(userId: string): Promise<UserProfile> {
    const cacheKey = this.getUserProfileKey(userId.toString());
    // Shared (Redis only): credits change often and every PM2 instance must see the new balance.
    const cachedProfile = await cache.getShared<UserProfile>(cacheKey);
    if (cachedProfile) return cachedProfile;

    const userProfile = await UserProfileModel.findOne({ user_id: userId });
    if (userProfile) {
      await cache.setShared(cacheKey, userProfile.toJSON(), 30 * 60 * 1000); // 30 minutes cache
    }
    return userProfile.toJSON();
  }
}
