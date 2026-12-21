import type { User } from './entities/user.entity';

export const PROFILE_VISIBILITY_VALUES = ['public', 'private'] as const;
export type ProfileVisibility = (typeof PROFILE_VISIBILITY_VALUES)[number];

/**
 * Documented default visibility of every field a user can hide. Only the
 * user's own choices are stored, so a new profile - or a field added here
 * later - resolves to the value listed in this table.
 *
 * `predictions` and `competitions` are the activity lists served under
 * `/users/:address/...`; the others are fields of the profile itself. The
 * Stellar address identifies the profile and cannot be hidden.
 */
export const DEFAULT_PROFILE_VISIBILITY = {
  username: 'public',
  reputation_score: 'public',
  total_predictions: 'public',
  correct_predictions: 'public',
  created_at: 'public',
  predictions: 'public',
  competitions: 'public',
} as const satisfies Record<string, ProfileVisibility>;

export type ProfileVisibilityField = keyof typeof DEFAULT_PROFILE_VISIBILITY;
export type ProfileVisibilitySettings = Record<
  ProfileVisibilityField,
  ProfileVisibility
>;

type ProfileOwner = Pick<User, 'id'> &
  Partial<Pick<User, 'profile_visibility'>>;

/** The user's stored choices on top of the documented defaults. */
export function resolveProfileVisibility(
  user: Partial<Pick<User, 'profile_visibility'>>,
): ProfileVisibilitySettings {
  return { ...DEFAULT_PROFILE_VISIBILITY, ...user.profile_visibility };
}

/** Owners always see their own fields; everyone else only public ones. */
export function canViewProfileField(
  user: ProfileOwner,
  field: ProfileVisibilityField,
  viewerId?: string,
): boolean {
  return (
    user.id === viewerId || resolveProfileVisibility(user)[field] === 'public'
  );
}

/**
 * Copy of `user` without the fields `viewerId` may not see. Private fields
 * are removed rather than nulled, so they are absent from the response. The
 * settings themselves are only returned to the owner.
 */
export function applyProfileVisibility(
  user: User,
  viewerId?: string,
): Partial<User> {
  if (user.id === viewerId) {
    return user;
  }

  const visible: Partial<User> & Record<string, unknown> = { ...user };
  delete visible.profile_visibility;
  for (const field of Object.keys(
    DEFAULT_PROFILE_VISIBILITY,
  ) as ProfileVisibilityField[]) {
    if (!canViewProfileField(user, field, viewerId)) {
      delete visible[field];
    }
  }
  return visible;
}
