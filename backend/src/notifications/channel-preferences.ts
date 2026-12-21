import {
  NotificationCategory,
  NotificationCategoryPreference,
} from './entities/notification-category-preference.entity';
import { NotificationChannelPreference } from './entities/notification-channel-preference.entity';
import { NotificationChannel } from './entities/notification-preference.entity';

/**
 * Defaults for users who have not set a preference: in-app and email are on
 * (opt-out), push is off (opt-in).
 */
export const DEFAULT_CHANNEL_ENABLED: Record<NotificationChannel, boolean> = {
  [NotificationChannel.IN_APP]: true,
  [NotificationChannel.EMAIL]: true,
  [NotificationChannel.PUSH]: false,
};

/** Column of NotificationCategoryPreference that holds each channel's toggle. */
export const CATEGORY_CHANNEL_COLUMN = {
  [NotificationChannel.IN_APP]: 'in_app',
  [NotificationChannel.EMAIL]: 'email',
  [NotificationChannel.PUSH]: 'push',
} as const;

/** Category sharing its name with `type`, or null for types without one. */
export function categoryForType(type: string): NotificationCategory | null {
  return (
    Object.values(NotificationCategory).find(
      (category) => (category as string) === type,
    ) ?? null
  );
}

/**
 * Resolves whether `type` is delivered on `channel`, most specific first:
 * the (type, channel) preference, then the category preference, then
 * DEFAULT_CHANNEL_ENABLED. Both lists must belong to a single user and may
 * contain preferences for other types.
 */
export function isChannelEnabled(
  type: string,
  channel: NotificationChannel,
  channelPreferences: NotificationChannelPreference[],
  categoryPreferences: NotificationCategoryPreference[],
): boolean {
  const explicit = channelPreferences.find(
    (p) => (p.type as string) === type && p.channel === channel,
  );
  if (explicit) return explicit.enabled;

  const category = categoryPreferences.find(
    (p) => (p.category as string) === type,
  );
  if (category) return category[CATEGORY_CHANNEL_COLUMN[channel]];

  return DEFAULT_CHANNEL_ENABLED[channel];
}
