import { attachUser, requireAuth } from './auth.js';

/** Populates req.user when a valid token is present, otherwise leaves it null. */
export const optionalAuthUser = attachUser;

export { requireAuth };
