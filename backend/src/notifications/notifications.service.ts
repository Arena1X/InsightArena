import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, FindOptionsWhere } from 'typeorm';
import { Notification, NotificationType } from './entities/notification.entity';
import {
  NotificationPreference,
  NotificationChannel,
  NotificationFrequency,
} from './entities/notification-preference.entity';
import {
  NotificationCategoryPreference,
  NotificationCategory,
} from './entities/notification-category-preference.entity';
import { NotificationChannelPreference } from './entities/notification-channel-preference.entity';
import { NotificationBroadcasterService } from '../websocket/notification-broadcaster.service';
import { UpdateCategoryPreferenceDto } from './dto/update-category-preference.dto';
import { CategoryPreferenceResponseDto } from './dto/category-preference-response.dto';
import { ChannelPreferenceDto } from './dto/channel-preference.dto';
import {
  CATEGORY_CHANNEL_COLUMN,
  categoryForType,
  isChannelEnabled,
} from './channel-preferences';

// ---------------------------------------------------------------------------
// Pending-bucket type (in-memory, per HOURLY/DAILY users)
// ---------------------------------------------------------------------------

interface PendingEntry {
  userAddress: string;
  notification: Notification;
  enqueuedAt: Date;
}

// ---------------------------------------------------------------------------
// Quiet-hours helper
// ---------------------------------------------------------------------------

/**
 * Returns true when the current UTC time falls inside the quiet window
 * expressed as "HH:MM-HH:MM".
 *
 * Handles overnight windows (e.g. "22:00-07:00").
 */
export function isInQuietHours(quietHours: string, now = new Date()): boolean {
  const [startStr, endStr] = quietHours.split('-');
  const [sh, sm] = startStr.split(':').map(Number);
  const [eh, em] = endStr.split(':').map(Number);
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const startMinutes = sh * 60 + sm;
  const endMinutes = eh * 60 + em;

  if (startMinutes <= endMinutes) {
    // Same-day window, e.g. "10:00-18:00"
    return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  } else {
    // Overnight window, e.g. "22:00-07:00"
    return nowMinutes >= startMinutes || nowMinutes < endMinutes;
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

@Injectable()
export class NotificationsService {
  /**
   * In-memory pending buckets for HOURLY and DAILY users.
   * Key: `${frequency}:${userAddress}`, Value: ordered list of saved notifications.
   *
   * The DigestService (or a scheduler) calls `drainPending` to consume these.
   */
  private readonly pendingBuckets = new Map<string, PendingEntry[]>();

  constructor(
    @InjectRepository(Notification)
    private readonly notificationsRepository: Repository<Notification>,
    @InjectRepository(NotificationPreference)
    private readonly preferencesRepository: Repository<NotificationPreference>,
    @InjectRepository(NotificationCategoryPreference)
    private readonly categoryPreferencesRepository: Repository<NotificationCategoryPreference>,
    @InjectRepository(NotificationChannelPreference)
    private readonly channelPreferencesRepository: Repository<NotificationChannelPreference>,
    private readonly notificationBroadcaster: NotificationBroadcasterService,
  ) {}

  // -------------------------------------------------------------------------
  // Preference helpers
  // -------------------------------------------------------------------------

  /** Returns the stored preference for the user+channel, or a safe default. */
  async getPreference(
    userId: string,
    channel: NotificationChannel = NotificationChannel.IN_APP,
  ): Promise<NotificationPreference> {
    const pref = await this.preferencesRepository.findOne({
      where: { userId, channel },
    });
    if (pref) return pref;

    // Default: INSTANT delivery, no quiet hours
    const defaultPref = this.preferencesRepository.create({
      userId,
      channel,
      frequency: NotificationFrequency.INSTANT,
      quietHours: null,
    });
    return defaultPref;
  }

  // -------------------------------------------------------------------------
  // create — the main delivery entry-point
  // -------------------------------------------------------------------------

  async create(
    userAddress: string,
    type: NotificationType | string,
    title: string,
    message: string,
    data?: Record<string, unknown>,
    /**
     * Optional userId (UUID). When provided the method looks up the user's
     * notification preferences, applies frequency/quiet-hours rules, and
     * hides the notification when the in-app channel is off for its type.
     * When omitted the original instant-delivery behaviour is preserved.
     */
    userId?: string,
  ): Promise<Notification> {
    const inApp =
      !userId ||
      (await this.isChannelEnabledForUser(
        userId,
        type,
        NotificationChannel.IN_APP,
      ));

    const notification = this.notificationsRepository.create({
      user_address: userAddress,
      type,
      title,
      message,
      data: data ?? null,
      in_app: inApp,
    });
    const saved = await this.notificationsRepository.save(notification);

    if (!userId) {
      // Legacy path — no preference lookup, deliver immediately
      this.deliverInstant(userAddress, saved);
      return saved;
    }

    // Kept for email digests only — nothing to deliver in-app
    if (!inApp) return saved;

    const pref = await this.getPreference(userId, NotificationChannel.IN_APP);

    // Respect quiet hours: during quiet window, always defer regardless of frequency
    if (pref.quietHours && isInQuietHours(pref.quietHours)) {
      this.enqueue(userAddress, saved, pref.frequency);
      return saved;
    }

    switch (pref.frequency) {
      case NotificationFrequency.INSTANT:
        this.deliverInstant(userAddress, saved);
        break;
      case NotificationFrequency.HOURLY:
        this.enqueue(userAddress, saved, NotificationFrequency.HOURLY);
        break;
      case NotificationFrequency.DAILY:
        this.enqueue(userAddress, saved, NotificationFrequency.DAILY);
        break;
    }

    return saved;
  }

  // -------------------------------------------------------------------------
  // Instant delivery (WebSocket broadcast)
  // -------------------------------------------------------------------------

  private deliverInstant(userAddress: string, saved: Notification): void {
    this.notificationBroadcaster.broadcastNewNotification(userAddress, {
      id: saved.id,
      type: saved.type,
      title: saved.title,
      message: saved.message,
      data: saved.data ?? undefined,
      created_at: saved.created_at,
    });
  }

  // -------------------------------------------------------------------------
  // Pending-bucket management
  // -------------------------------------------------------------------------

  private enqueue(
    userAddress: string,
    notification: Notification,
    frequency: NotificationFrequency,
  ): void {
    const key = `${frequency}:${userAddress}`;
    const bucket = this.pendingBuckets.get(key) ?? [];
    bucket.push({ userAddress, notification, enqueuedAt: new Date() });
    this.pendingBuckets.set(key, bucket);
  }

  /**
   * Idempotent drain: returns (and removes from the bucket) all entries for
   * the given frequency and userAddress.  Calling it twice returns nothing on
   * the second call — preventing duplicates.
   */
  drainPending(
    userAddress: string,
    frequency: NotificationFrequency,
  ): Notification[] {
    const key = `${frequency}:${userAddress}`;
    const bucket = this.pendingBuckets.get(key) ?? [];
    this.pendingBuckets.delete(key);
    return bucket.map((e) => e.notification);
  }

  /**
   * Returns all userAddresses that have pending entries for the given frequency.
   * Used by the digest scheduler to discover who needs a batch digest.
   */
  getPendingUsers(frequency: NotificationFrequency): string[] {
    const prefix = `${frequency}:`;
    return Array.from(this.pendingBuckets.keys())
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  // -------------------------------------------------------------------------
  // Query / mutation methods (unchanged from original)
  // -------------------------------------------------------------------------

  async findAllForUser(
    userAddress: string,
    page = 1,
    limit = 20,
    readFilter?: boolean,
    type?: string,
  ): Promise<{
    data: Notification[];
    total: number;
    page: number;
    limit: number;
    unreadCount: number;
  }> {
    const take = Math.min(limit, 100);
    const skip = (page - 1) * take;

    const where: Record<string, unknown> = {
      user_address: userAddress,
      in_app: true,
    };
    if (readFilter !== undefined) {
      where.read = readFilter;
    }
    if (type) {
      where.type = type;
    }

    const [data, total] = await this.notificationsRepository.findAndCount({
      where: where as FindOptionsWhere<Notification>,
      order: { created_at: 'DESC' },
      skip,
      take,
    });

    const unreadCount = await this.getUnreadCount(userAddress);

    return { data, total, page, limit: take, unreadCount };
  }

  async markAsRead(id: number, userAddress: string): Promise<void> {
    const result = await this.notificationsRepository.update(
      { id, user_address: userAddress },
      { read: true },
    );

    if (!result.affected) {
      throw new NotFoundException('Notification not found');
    }

    this.notificationBroadcaster.broadcastNotificationRead(userAddress, id);
  }

  async markAllAsRead(
    userAddress: string,
  ): Promise<{ updated: number; unreadCount: number }> {
    const result = await this.notificationsRepository.update(
      { user_address: userAddress, read: false, in_app: true },
      { read: true },
    );

    const unreadCount = await this.getUnreadCount(userAddress);
    return { updated: result.affected ?? 0, unreadCount };
  }

  /**
   * Marks the given notifications as read. IDs that are already read or that
   * belong to another user are ignored and not counted in `updated`.
   */
  async markMultipleAsRead(
    userAddress: string,
    notificationIds: number[],
  ): Promise<{ updated: number; unreadCount: number }> {
    let updated = 0;
    if (notificationIds.length > 0) {
      const result = await this.notificationsRepository.update(
        {
          user_address: userAddress,
          id: In(notificationIds),
          read: false,
          in_app: true,
        },
        { read: true },
      );
      updated = result.affected ?? 0;
    }

    const unreadCount = await this.getUnreadCount(userAddress);
    return { updated, unreadCount };
  }

  async markAllAsUnread(userAddress: string): Promise<{ unreadCount: number }> {
    await this.notificationsRepository.update(
      { user_address: userAddress, read: true },
      { read: false },
    );

    const unreadCount = await this.getUnreadCount(userAddress);
    return { unreadCount };
  }

  async markMultipleAsUnread(
    userAddress: string,
    notificationIds: number[],
  ): Promise<{ unreadCount: number }> {
    if (notificationIds.length > 0) {
      await this.notificationsRepository.update(
        { user_address: userAddress, id: In(notificationIds) },
        { read: false },
      );
    }

    const unreadCount = await this.getUnreadCount(userAddress);
    return { unreadCount };
  }

  async remove(id: number, userAddress: string): Promise<void> {
    const notification = await this.notificationsRepository.findOne({
      where: { id, user_address: userAddress },
    });

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    await this.notificationsRepository.softDelete(id);
  }

  async getUnreadCount(userAddress: string): Promise<number> {
    return this.notificationsRepository.count({
      where: { user_address: userAddress, read: false, in_app: true },
    });
  }

  // -------------------------------------------------------------------------
  // Preferences CRUD (exposed via controller)
  // -------------------------------------------------------------------------

  async getPreferences(userId: string): Promise<NotificationPreference[]> {
    return this.preferencesRepository.find({ where: { userId } });
  }

  async upsertPreference(
    userId: string,
    channel: NotificationChannel,
    frequency: NotificationFrequency,
    quietHours?: string | null,
  ): Promise<NotificationPreference> {
    let pref = await this.preferencesRepository.findOne({
      where: { userId, channel },
    });

    if (!pref) {
      pref = this.preferencesRepository.create({ userId, channel });
    }

    pref.frequency = frequency;
    pref.quietHours = quietHours !== undefined ? quietHours : pref.quietHours;

    return this.preferencesRepository.save(pref);
  }

  // -------------------------------------------------------------------------
  // Per-type, per-channel preferences
  // -------------------------------------------------------------------------

  /**
   * Effective on/off state of every (type, channel) pair for the user. Pairs
   * they have never set report the defaults in DEFAULT_CHANNEL_ENABLED.
   */
  async getChannelPreferences(userId: string): Promise<ChannelPreferenceDto[]> {
    const [channelPrefs, categoryPrefs] = await Promise.all([
      this.channelPreferencesRepository.find({ where: { userId } }),
      this.categoryPreferencesRepository.find({ where: { userId } }),
    ]);

    return Object.values(NotificationType).flatMap((type) =>
      Object.values(NotificationChannel).map((channel) => ({
        type,
        channel,
        enabled: isChannelEnabled(type, channel, channelPrefs, categoryPrefs),
      })),
    );
  }

  async setChannelPreference(
    userId: string,
    { type, channel, enabled }: ChannelPreferenceDto,
  ): Promise<ChannelPreferenceDto> {
    await this.channelPreferencesRepository.upsert(
      { userId, type, channel, enabled },
      ['userId', 'type', 'channel'],
    );
    return { type, channel, enabled };
  }

  async isChannelEnabledForUser(
    userId: string,
    type: string,
    channel: NotificationChannel,
  ): Promise<boolean> {
    const category = categoryForType(type);
    const [channelPrefs, categoryPrefs] = await Promise.all([
      this.channelPreferencesRepository.find({
        where: { userId, type: type as NotificationType, channel },
      }),
      category
        ? this.categoryPreferencesRepository.find({
            where: { userId, category },
          })
        : [],
    ]);
    return isChannelEnabled(type, channel, channelPrefs, categoryPrefs);
  }

  // -------------------------------------------------------------------------
  // Category preference helpers
  // -------------------------------------------------------------------------

  async getCategoryPreferences(
    userId: string,
  ): Promise<CategoryPreferenceResponseDto[]> {
    let prefs = await this.categoryPreferencesRepository.find({
      where: { userId },
    });

    // Auto-create defaults for any missing categories
    const existingCategories = new Set(prefs.map((p) => p.category));
    const missingCategories = Object.values(NotificationCategory).filter(
      (cat) => !existingCategories.has(cat),
    );

    if (missingCategories.length > 0) {
      const newPrefs = missingCategories.map((category) =>
        this.categoryPreferencesRepository.create({
          userId,
          category,
          in_app: true,
          email: true,
          push: false,
        }),
      );
      const saved = await this.categoryPreferencesRepository.save(newPrefs);
      prefs = [...prefs, ...saved];
    }

    return prefs.map((p) => ({
      id: p.id,
      userId: p.userId,
      category: p.category,
      in_app: p.in_app,
      email: p.email,
      push: p.push,
    }));
  }

  async upsertCategoryPreference(
    userId: string,
    dto: UpdateCategoryPreferenceDto,
  ): Promise<CategoryPreferenceResponseDto> {
    let pref = await this.categoryPreferencesRepository.findOne({
      where: { userId, category: dto.category },
    });

    if (!pref) {
      pref = this.categoryPreferencesRepository.create({
        userId,
        category: dto.category,
        in_app: true,
        email: true,
        push: false,
      });
    }

    if (dto.in_app !== undefined) pref.in_app = dto.in_app;
    if (dto.email !== undefined) pref.email = dto.email;
    if (dto.push !== undefined) pref.push = dto.push;

    const saved = await this.categoryPreferencesRepository.save(pref);

    // Per-channel preferences take precedence, so drop the ones this update
    // replaces — otherwise the new category toggles would have no effect.
    const replacedChannels = Object.values(NotificationChannel).filter(
      (channel) => dto[CATEGORY_CHANNEL_COLUMN[channel]] !== undefined,
    );
    if (replacedChannels.length > 0) {
      await this.channelPreferencesRepository.delete({
        userId,
        type: dto.category as string as NotificationType,
        channel: In(replacedChannels),
      });
    }

    return {
      id: saved.id,
      userId: saved.userId,
      category: saved.category,
      in_app: saved.in_app,
      email: saved.email,
      push: saved.push,
    };
  }

  /**
   * Check whether a specific category+channel combination is enabled for a user.
   * Returns true (enabled) by default if no preference record exists.
   */
  async isCategoryEnabled(
    userId: string,
    category: NotificationCategory,
    channel: 'in_app' | 'email' | 'push' = 'in_app',
  ): Promise<boolean> {
    const pref = await this.categoryPreferencesRepository.findOne({
      where: { userId, category },
    });

    if (!pref) return true;
    return pref[channel];
  }
}
