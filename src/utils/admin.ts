// The one account that may manage the guides.
const ADMIN_EMAIL = 'rutwik2808@gmail.com';

export const isAdmin = (email?: string): boolean => email === ADMIN_EMAIL;
