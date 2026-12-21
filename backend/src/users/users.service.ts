import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, QueryFailedError, Repository } from 'typeorm';
import { Prediction } from '../predictions/entities/prediction.entity';
import {
  ListUserPredictionsDto,
  PaginatedPublicUserPredictionsResponse,
  PublicPredictionOutcomeFilter,
  PublicUserPredictionItem,
} from './dto/list-user-predictions.dto';
import { User } from './entities/user.entity';
import { UserPreferences } from './entities/user-preferences.entity';
import { UserFollow } from './entities/user-follow.entity';
import { ReferralStatus, UserReferral } from './entities/user-referral.entity';
import {
  ClaimReferralResponseDto,
  MyReferralsResponseDto,
} from './dto/referral.dto';
import { Market } from '../markets/entities/market.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateProfileVisibilityDto } from './dto/update-profile-visibility.dto';
import {
  applyProfileVisibility,
  canViewProfileField,
  DEFAULT_PROFILE_VISIBILITY,
} from './profile-visibility';
import {
  UpdateUserPreferencesDto,
  UserPreferencesResponseDto,
} from './dto/user-preferences.dto';
import {
  PaginationDto,
  UserFollowResponseDto,
  FollowersListDto,
  FollowingListDto,
} from './dto/user-follow.dto';

import { CompetitionParticipant } from '../competitions/entities/competition-participant.entity';
import {
  ListUserCompetitionsDto,
  UserCompetitionFilterStatus,
} from './dto/list-user-competitions.dto';
import {
  ListUserMarketsDto,
  PaginatedUserMarketsResponse,
  UserMarketFilterStatus,
  UserMarketsSortBy,
  UserMarketsSortOrder,
} from './dto/list-user-markets.dto';
import { UserBookmark } from '../markets/entities/user-bookmark.entity';
import {
  ListUserBookmarksDto,
  PaginatedUserBookmarksResponse,
} from './dto/list-user-bookmarks.dto';
import { UserStatsResponseDto } from './dto/user-stats.dto';
import {
  accuracyRateFromUser,
  predictorTierFromReputation,
} from '../analytics/analytics.service';
import { GetFeedQueryDto } from './dto/get-feed-query.dto';
import { FeedItemDto, FeedResponseDto } from './dto/feed-response.dto';

/** Postgres SQLSTATE for a unique-constraint violation. */
const PG_UNIQUE_VIOLATION = '23505';

/**
 * Canonical form of a Stellar address: surrounding whitespace removed and
 * upper-cased. Stellar StrKey addresses are RFC 4648 base32, whose alphabet
 * is upper-case only, so `gabc…` and `GABC…` are the same account. Every
 * address is normalized before it is stored or used in a lookup, which makes
 * the unique constraint on `users.stellar_address` apply to the canonical
 * form.
 */
export function normalizeStellarAddress(stellar_address: string): string {
  return stellar_address.trim().toUpperCase();
}

export type ProfileCompletenessField = 'username' | 'avatar_url' | 'email';

/** Weight of each profile field in the completeness score (relative, not %). */
export const PROFILE_COMPLETENESS_WEIGHTS: Record<
  ProfileCompletenessField,
  number
> = {
  username: 40,
  avatar_url: 30,
  email: 30,
};

/**
 * Percentage (0-100, integer) of the weighted profile fields that are filled.
 * Blank strings count as unfilled. Clamped to [0, 100] so odd weights
 * (e.g. negative) can never push the score out of range.
 */
export function computeProfileCompleteness(
  user: Partial<Record<ProfileCompletenessField, string | null>>,
  weights: Record<ProfileCompletenessField, number> = PROFILE_COMPLETENESS_WEIGHTS,
): number {
  const fields = Object.keys(weights) as ProfileCompletenessField[];
  const total = fields.reduce((sum, field) => sum + weights[field], 0);
  if (total <= 0) {
    return 0;
  }

  const filled = fields.reduce(
    (sum, field) => sum + (user[field]?.trim() ? weights[field] : 0),
    0,
  );
  const score = Math.round((filled / total) * 100);

  return Math.min(100, Math.max(0, score));
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(UserPreferences)
    private readonly preferencesRepository: Repository<UserPreferences>,
    @InjectRepository(UserFollow)
    private readonly followRepository: Repository<UserFollow>,
    @InjectRepository(Prediction)
    private readonly predictionsRepository: Repository<Prediction>,
    @InjectRepository(Market)
    private readonly marketsRepository: Repository<Market>,
    @InjectRepository(Notification)
    private readonly notificationsRepository: Repository<Notification>,
    @InjectRepository(CompetitionParticipant)
    private readonly participantsRepository: Repository<CompetitionParticipant>,
    @InjectRepository(UserBookmark)
    private readonly userBookmarksRepository: Repository<UserBookmark>,
    @InjectRepository(UserReferral)
    private readonly referralsRepository: Repository<UserReferral>,
  ) {}

  async findAll(): Promise<User[]> {
    return this.usersRepository.find({ where: { deleted_at: IsNull() } });
  }

  async getMyStats(userId: string): Promise<UserStatsResponseDto> {
    const user = await this.findById(userId);

    return {
      total_predictions: user.total_predictions,
      correct_predictions: user.correct_predictions,
      incorrect_predictions: user.total_predictions - user.correct_predictions,
      accuracy_rate: accuracyRateFromUser(user),
      tier: predictorTierFromReputation(user.reputation_score),
      reputation_score: user.reputation_score,
      season_points: user.season_points,
      total_staked_stroops: user.total_staked_stroops,
      total_winnings_stroops: user.total_winnings_stroops,
    };
  }

  async findById(id: string): Promise<User> {
    const user = await this.usersRepository.findOne({
      where: { id, deleted_at: IsNull() },
    });
    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }
    return user;
  }

  async findByAddress(stellar_address: string): Promise<User> {
    const address = normalizeStellarAddress(stellar_address);
    const user = await this.usersRepository.findOne({
      where: { stellar_address: address, deleted_at: IsNull() },
    });
    if (!user) {
      throw new NotFoundException(`User with address ${address} not found`);
    }
    return user;
  }

  /**
   * Returns the user for `stellar_address`, creating it if needed. The
   * address is normalized first, so differently-cased forms of the same
   * address always resolve to a single user. If a concurrent request
   * inserts the same canonical address first, the unique constraint
   * rejects our insert and the existing row is returned instead.
   */
  async findOrCreateByAddress(stellar_address: string): Promise<User> {
    const address = normalizeStellarAddress(stellar_address);

    const existing = await this.usersRepository.findOne({
      where: { stellar_address: address },
    });
    if (existing) {
      return existing;
    }

    try {
      return await this.usersRepository.save(
        this.usersRepository.create({ stellar_address: address }),
      );
    } catch (error) {
      const code = (error as { driverError?: { code?: string } }).driverError
        ?.code;
      if (error instanceof QueryFailedError && code === PG_UNIQUE_VIOLATION) {
        const winner = await this.usersRepository.findOne({
          where: { stellar_address: address },
        });
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }

  async findPublicPredictionsByAddress(
    stellar_address: string,
    dto: ListUserPredictionsDto,
    viewerId?: string,
  ): Promise<PaginatedPublicUserPredictionsResponse> {
    const user = await this.findByAddress(stellar_address);

    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    if (!canViewProfileField(user, 'predictions', viewerId)) {
      return { data: [], total: 0, page, limit };
    }

    const qb = this.predictionsRepository
      .createQueryBuilder('prediction')
      .leftJoinAndSelect('prediction.market', 'market')
      .where('prediction.userId = :userId', { userId: user.id })
      .andWhere('market.is_resolved = true')
      .orderBy('prediction.submitted_at', 'DESC')
      .skip(skip)
      .take(limit);

    if (dto.outcome === PublicPredictionOutcomeFilter.Correct) {
      qb.andWhere('prediction.chosen_outcome = market.resolved_outcome');
    } else if (dto.outcome === PublicPredictionOutcomeFilter.Incorrect) {
      qb.andWhere('market.resolved_outcome IS NOT NULL').andWhere(
        'prediction.chosen_outcome != market.resolved_outcome',
      );
    } else if (dto.outcome === PublicPredictionOutcomeFilter.Pending) {
      qb.andWhere('market.resolved_outcome IS NULL');
    }

    const [predictions, total] = await qb.getManyAndCount();

    const data = predictions.map((prediction) =>
      this.mapPublicPrediction(prediction),
    );

    return { data, total, page, limit };
  }

  private mapPublicPrediction(
    prediction: Prediction,
  ): PublicUserPredictionItem {
    const outcome = this.computePublicOutcome(prediction);

    return {
      id: prediction.id,
      chosen_outcome: prediction.chosen_outcome,
      stake_amount_stroops: prediction.stake_amount_stroops,
      payout_claimed: prediction.payout_claimed,
      payout_amount_stroops: prediction.payout_amount_stroops,
      tx_hash: prediction.tx_hash ?? null,
      submitted_at: prediction.submitted_at,
      outcome,
      market: {
        id: prediction.market.id,
        title: prediction.market.title,
        end_time: prediction.market.end_time,
        resolved_outcome: prediction.market.resolved_outcome ?? null,
        is_resolved: prediction.market.is_resolved,
        is_cancelled: prediction.market.is_cancelled,
      },
    };
  }

  private computePublicOutcome(
    prediction: Prediction,
  ): PublicPredictionOutcomeFilter {
    if (prediction.market.resolved_outcome == null) {
      return PublicPredictionOutcomeFilter.Pending;
    }

    if (prediction.market.resolved_outcome === prediction.chosen_outcome) {
      return PublicPredictionOutcomeFilter.Correct;
    }

    return PublicPredictionOutcomeFilter.Incorrect;
  }

  async updateProfile(userId: string, dto: UpdateUserDto): Promise<User> {
    const user = await this.findById(userId);
    const updates: Partial<Pick<User, 'username' | 'avatar_url'>> = {};

    if (dto.username !== undefined) {
      updates.username = dto.username;
    }
    if (dto.avatar_url !== undefined) {
      updates.avatar_url = dto.avatar_url;
    }

    Object.assign(user, updates);

    return this.usersRepository.save(user);
  }

  /**
   * Change which of the user's own profile fields other viewers can see.
   * Fields not present in `dto` keep their current visibility.
   */
  async updateProfileVisibility(
    userId: string,
    dto: UpdateProfileVisibilityDto,
  ): Promise<User> {
    const user = await this.findById(userId);
    const changes = Object.fromEntries(
      Object.entries(dto).filter(([, visibility]) => visibility !== undefined),
    );

    user.profile_visibility = { ...user.profile_visibility, ...changes };

    return this.usersRepository.save(user);
  }

  async findUserCompetitions(
    address: string,
    dto: ListUserCompetitionsDto,
    viewerId?: string,
  ) {
    const user = await this.findByAddress(address);
    const { page = 1, limit = 20, status } = dto;
    const skip = (page - 1) * limit;
    const now = new Date();

    if (!canViewProfileField(user, 'competitions', viewerId)) {
      return { data: [], total: 0, page, limit };
    }

    const qb = this.participantsRepository
      .createQueryBuilder('participant')
      .leftJoinAndSelect('participant.competition', 'competition')
      .where('participant.user_id = :userId', { userId: user.id });

    if (status === UserCompetitionFilterStatus.Active) {
      qb.andWhere('competition.end_time >= :now', { now });
    } else if (status === UserCompetitionFilterStatus.Completed) {
      qb.andWhere('competition.end_time < :now', { now });
    }

    const [items, total] = await qb
      .orderBy('competition.end_time', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const data = items.map((p) => ({
      id: p.competition.id,
      title: p.competition.title,
      rank: p.rank,
      score: p.score,
      end_time: p.competition.end_time,
      status: p.competition.end_time < now ? 'completed' : 'active',
    }));

    return { data, total, page, limit };
  }

  async findMarketsByAddress(
    stellar_address: string,
    dto: ListUserMarketsDto,
    viewerId?: string,
  ): Promise<PaginatedUserMarketsResponse> {
    const user = await this.findByAddress(stellar_address);
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    const qb = this.marketsRepository
      .createQueryBuilder('market')
      .leftJoinAndSelect('market.creator', 'creator')
      .where('market.creatorId = :userId', { userId: user.id });

    if (dto.status) {
      switch (dto.status) {
        case UserMarketFilterStatus.Active:
          qb.andWhere(
            'market.is_resolved = false AND market.is_cancelled = false',
          );
          break;
        case UserMarketFilterStatus.Resolved:
          qb.andWhere('market.is_resolved = true');
          break;
        case UserMarketFilterStatus.Cancelled:
          qb.andWhere('market.is_cancelled = true');
          break;
      }
    }

    const sortColumn =
      dto.sort_by === UserMarketsSortBy.ParticipantCount
        ? 'market.participant_count'
        : 'market.created_at';
    const sortDir =
      (dto.order ?? UserMarketsSortOrder.Desc) === UserMarketsSortOrder.Asc
        ? 'ASC'
        : 'DESC';

    qb.orderBy(sortColumn, sortDir).skip(skip).take(limit);

    const [markets, total] = await qb.getManyAndCount();

    const data = markets.map((market) => ({
      ...market,
      creator: applyProfileVisibility(market.creator, viewerId) as User,
    }));

    return { data, total, page, limit };
  }

  async findUserBookmarks(
    userId: string,
    dto: ListUserBookmarksDto,
  ): Promise<PaginatedUserBookmarksResponse> {
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    const [bookmarks, total] = await this.userBookmarksRepository.findAndCount({
      where: { user: { id: userId } },
      relations: ['market'],
      order: { created_at: 'DESC' },
      skip,
      take: limit,
    });

    const data = bookmarks.map((b) => ({
      id: b.id,
      market: b.market,
      created_at: b.created_at,
    }));

    return { data, total, page, limit };
  }

  /**
   * Bookmark a market on behalf of the authenticated user.
   * Throws NotFoundException when the market does not exist and
   * ConflictException when the market is already bookmarked by the user.
   */
  async addBookmark(userId: string, marketId: string): Promise<UserBookmark> {
    const market = await this.marketsRepository.findOneBy({ id: marketId });
    if (!market) {
      throw new NotFoundException(`Market with ID "${marketId}" not found`);
    }

    const existing = await this.userBookmarksRepository.findOne({
      where: { user: { id: userId }, market: { id: marketId } },
    });
    if (existing) {
      throw new ConflictException('Market is already bookmarked');
    }

    const bookmark = this.userBookmarksRepository.create({
      user: { id: userId } as User,
      market,
    });

    return this.userBookmarksRepository.save(bookmark);
  }

  /**
   * Remove a bookmark owned by the authenticated user.
   * Ownership is enforced by scoping the lookup to the caller's userId —
   * another user's bookmark is indistinguishable from a missing one (404).
   */
  async removeBookmark(userId: string, bookmarkId: string): Promise<void> {
    const bookmark = await this.userBookmarksRepository.findOne({
      where: { id: bookmarkId, user: { id: userId } },
    });

    if (!bookmark) {
      throw new NotFoundException('Bookmark not found');
    }

    await this.userBookmarksRepository.delete({ id: bookmarkId });
  }

  async exportUserData(userId: string) {
    const user = await this.findById(userId);

    const [predictions, markets, notifications, competitions] =
      await Promise.all([
        this.predictionsRepository.find({
          where: { user: { id: user.id } },
          relations: ['market'],
        }),
        this.marketsRepository.find({
          where: { creator: { id: user.id } },
        }),
        this.notificationsRepository.find({
          where: { user_address: user.stellar_address },
          order: { created_at: 'DESC' },
        }),
        this.participantsRepository.find({
          where: { user_id: user.id },
          relations: ['competition'],
        }),
      ]);

    return {
      profile: {
        id: user.id,
        stellar_address: user.stellar_address,
        username: user.username,
        avatar_url: user.avatar_url,
        reputation_score: user.reputation_score,
        season_points: user.season_points,
        created_at: user.created_at,
      },
      stats: {
        total_predictions: user.total_predictions,
        correct_predictions: user.correct_predictions,
        total_staked_stroops: user.total_staked_stroops,
        total_winnings_stroops: user.total_winnings_stroops,
      },
      predictions: predictions.map((p) => ({
        id: p.id,
        market_id: p.market.id,
        market_title: p.market.title,
        chosen_outcome: p.chosen_outcome,
        stake_amount_stroops: p.stake_amount_stroops,
        submitted_at: p.submitted_at,
      })),
      markets_created: markets.map((m) => ({
        id: m.id,
        title: m.title,
        category: m.category,
        is_resolved: m.is_resolved,
        created_at: m.created_at,
      })),
      notifications: notifications.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        message: n.message,
        read: n.read,
        created_at: n.created_at,
      })),
      competitions_joined: competitions.map((c) => ({
        id: c.competition.id,
        title: c.competition.title,
        rank: c.rank,
        score: c.score,
      })),
      exported_at: new Date().toISOString(),
    };
  }

  async getOrCreatePreferences(userId: string): Promise<UserPreferences> {
    let prefs = await this.preferencesRepository.findOne({
      where: { userId },
    });

    if (!prefs) {
      prefs = this.preferencesRepository.create({ userId });
      prefs = await this.preferencesRepository.save(prefs);
    }

    return prefs;
  }

  async updatePreferences(
    userId: string,
    dto: UpdateUserPreferencesDto,
  ): Promise<UserPreferencesResponseDto> {
    const prefs = await this.getOrCreatePreferences(userId);

    if (dto.email_notifications !== undefined) {
      prefs.email_notifications = dto.email_notifications;
    }
    if (dto.market_resolution_notifications !== undefined) {
      prefs.market_resolution_notifications =
        dto.market_resolution_notifications;
    }
    if (dto.competition_notifications !== undefined) {
      prefs.competition_notifications = dto.competition_notifications;
    }
    if (dto.leaderboard_notifications !== undefined) {
      prefs.leaderboard_notifications = dto.leaderboard_notifications;
    }
    if (dto.marketing_emails !== undefined) {
      prefs.marketing_emails = dto.marketing_emails;
    }
    if (dto.digest_frequency !== undefined) {
      prefs.digest_frequency = dto.digest_frequency;
    }
    if (dto.digest_hour !== undefined) {
      prefs.digest_hour = dto.digest_hour;
    }
    if (dto.digest_timezone !== undefined) {
      prefs.digest_timezone = dto.digest_timezone;
    }

    const updated = await this.preferencesRepository.save(prefs);

    return {
      id: updated.id,
      email_notifications: updated.email_notifications,
      market_resolution_notifications: updated.market_resolution_notifications,
      competition_notifications: updated.competition_notifications,
      leaderboard_notifications: updated.leaderboard_notifications,
      marketing_emails: updated.marketing_emails,
      digest_frequency: updated.digest_frequency,
      digest_hour: updated.digest_hour,
      digest_timezone: updated.digest_timezone,
      created_at: updated.created_at,
      updated_at: updated.updated_at,
    };
  }

  async followUser(
    followerId: string,
    followingAddress: string,
  ): Promise<{ success: boolean; message: string }> {
    const follower = await this.findById(followerId);
    const following = await this.findByAddress(followingAddress);

    if (follower.id === following.id) {
      throw new BadRequestException('Cannot follow yourself');
    }

    const existing = await this.followRepository.findOne({
      where: { follower_id: followerId, following_id: following.id },
    });

    if (existing) {
      throw new ConflictException('Already following this user');
    }

    await this.followRepository.save({
      follower_id: followerId,
      following_id: following.id,
    });

    return { success: true, message: 'User followed successfully' };
  }

  async unfollowUser(
    followerId: string,
    followingAddress: string,
  ): Promise<{ success: boolean; message: string }> {
    const following = await this.findByAddress(followingAddress);

    const result = await this.followRepository.delete({
      follower_id: followerId,
      following_id: following.id,
    });

    if (result.affected === 0) {
      throw new NotFoundException('Follow relationship not found');
    }

    return { success: true, message: 'User unfollowed successfully' };
  }

  async getFollowers(
    address: string,
    dto: PaginationDto,
    viewerId?: string,
  ): Promise<FollowersListDto> {
    const user = await this.findByAddress(address);
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    const [followers, total] = await this.followRepository
      .createQueryBuilder('follow')
      .leftJoinAndSelect('follow.follower', 'follower')
      .where('follow.following_id = :userId', { userId: user.id })
      .orderBy('follow.created_at', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const data = followers.map((f) =>
      this.mapUserToFollowResponse(f.follower, viewerId),
    );

    return { data, total, page, limit };
  }

  async getFollowing(
    address: string,
    dto: PaginationDto,
    viewerId?: string,
  ): Promise<FollowingListDto> {
    const user = await this.findByAddress(address);
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    const [following, total] = await this.followRepository
      .createQueryBuilder('follow')
      .leftJoinAndSelect('follow.following', 'following')
      .where('follow.follower_id = :userId', { userId: user.id })
      .orderBy('follow.created_at', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const data = following.map((f) =>
      this.mapUserToFollowResponse(f.following, viewerId),
    );

    return { data, total, page, limit };
  }

  async getFollowStats(
    address: string,
  ): Promise<{ followers_count: number; following_count: number }> {
    const user = await this.findByAddress(address);

    const [, followersCount] = await this.followRepository
      .createQueryBuilder('follow')
      .where('follow.following_id = :userId', { userId: user.id })
      .getManyAndCount();

    const [, followingCount] = await this.followRepository
      .createQueryBuilder('follow')
      .where('follow.follower_id = :userId', { userId: user.id })
      .getManyAndCount();

    return {
      followers_count: followersCount,
      following_count: followingCount,
    };
  }

  private mapUserToFollowResponse(
    user: User,
    viewerId?: string,
  ): UserFollowResponseDto {
    const visible = applyProfileVisibility(user, viewerId);

    return {
      id: user.id,
      stellar_address: user.stellar_address,
      username: visible.username,
      avatar_url: user.avatar_url,
      reputation_score: visible.reputation_score,
    };
  }

  /**
   * Record that `userId` was referred by `referrerId`. A user's own ID
   * doubles as their shareable referral code, so this just links two
   * existing accounts - no separate code table is needed. Each user can be
   * the "referred" side of at most one relationship (enforced by the
   * unique constraint on referred_id as well as this check), and
   * self-referral is rejected outright.
   */
  async claimReferral(
    userId: string,
    referrerId: string,
  ): Promise<ClaimReferralResponseDto> {
    if (referrerId === userId) {
      throw new BadRequestException('You cannot refer yourself');
    }

    const referrer = await this.usersRepository.findOne({
      where: { id: referrerId, deleted_at: IsNull() },
    });
    if (!referrer) {
      throw new NotFoundException('Referrer not found');
    }

    const existing = await this.referralsRepository.findOne({
      where: { referred_id: userId },
    });
    if (existing) {
      throw new ConflictException(
        'A referral has already been recorded for this account',
      );
    }

    await this.referralsRepository.save(
      this.referralsRepository.create({
        referrer_id: referrerId,
        referred_id: userId,
      }),
    );

    return {
      success: true,
      message: 'Referral recorded successfully',
    };
  }

  /**
   * Referrals made by `userId`, with aggregate counts by status. The
   * `referral_code` returned is simply the user's own ID - share it as a
   * link/param for others to submit via claimReferral.
   */
  async getMyReferrals(userId: string): Promise<MyReferralsResponseDto> {
    const referrals = await this.referralsRepository.find({
      where: { referrer_id: userId },
      relations: ['referred'],
      order: { created_at: 'DESC' },
    });

    let pending = 0;
    let qualified = 0;
    for (const referral of referrals) {
      if (referral.status === ReferralStatus.QUALIFIED) {
        qualified++;
      } else {
        pending++;
      }
    }

    return {
      referral_code: userId,
      total: referrals.length,
      pending,
      qualified,
      referrals: referrals.map((referral) => ({
        id: referral.id,
        referred_id: referral.referred_id,
        referred_username: referral.referred?.username ?? null,
        referred_stellar_address: referral.referred?.stellar_address ?? '',
        status: referral.status,
        created_at: referral.created_at,
        qualified_at: referral.qualified_at,
      })),
    };
  }

  /**
   * Returns a paginated feed of predictions made by users that `userId`
   * follows, ordered by recency (submitted_at DESC).
   *
   * Exclusions applied:
   *  - Predictions whose author has been soft-deleted (deleted_at IS NOT NULL).
   *  - Predictions whose author has made their predictions private.
   *  - No block exclusion is applied because this codebase has no
   *    blocked-users model (no user_blocks table or is_blocked column).
   *    Add that filter here once the model is introduced.
   *
   * "Activity" in this codebase is Prediction rows — there is no separate
   * activity/event entity. Broader activity types are out of scope for this
   * iteration.
   */
  async getFeed(
    userId: string,
    dto: GetFeedQueryDto,
  ): Promise<FeedResponseDto> {
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 50);
    const skip = (page - 1) * limit;

    // Collect the IDs of everyone this user follows.
    const follows = await this.followRepository.find({
      where: { follower_id: userId },
      select: ['following_id'],
    });

    if (follows.length === 0) {
      return { data: [], total: 0, page, limit };
    }

    const followedIds = follows.map((f) => f.following_id);

    // Query predictions authored by followed users, excluding soft-deleted authors.
    const [predictions, total] = await this.predictionsRepository
      .createQueryBuilder('prediction')
      .leftJoinAndSelect('prediction.user', 'author')
      .leftJoinAndSelect('prediction.market', 'market')
      .where('prediction.userId IN (:...followedIds)', { followedIds })
      // Exclude predictions belonging to soft-deleted user accounts.
      .andWhere('author.deleted_at IS NULL')
      .andWhere(
        "COALESCE(author.profile_visibility ->> 'predictions', :defaultVisibility) = 'public'",
        { defaultVisibility: DEFAULT_PROFILE_VISIBILITY.predictions },
      )
      .orderBy('prediction.submitted_at', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const data: FeedItemDto[] = predictions.map((prediction) => {
      const author = applyProfileVisibility(prediction.user, userId);

      return {
        id: prediction.id,
        chosen_outcome: prediction.chosen_outcome,
        stake_amount_stroops: prediction.stake_amount_stroops,
        payout_claimed: prediction.payout_claimed,
        payout_amount_stroops: prediction.payout_amount_stroops,
        tx_hash: prediction.tx_hash ?? null,
        note: prediction.note ?? null,
        submitted_at: prediction.submitted_at,
        market: {
          id: prediction.market.id,
          title: prediction.market.title,
          end_time: prediction.market.end_time,
          resolved_outcome: prediction.market.resolved_outcome ?? null,
          is_resolved: prediction.market.is_resolved,
          is_cancelled: prediction.market.is_cancelled,
        },
        author: {
          stellar_address: prediction.user.stellar_address,
          username: author.username,
          avatar_url: prediction.user.avatar_url,
          reputation_score: author.reputation_score,
        },
      };
    });

    return { data, total, page, limit };
  }

  /**
   * Advances a referred user's PENDING referral (if any) to QUALIFIED.
   * Idempotent: a no-op if the user isn't a pending referral (already
   * qualified, or was never referred). Intended to be called by other
   * modules when a referred user completes a meaningful first action
   * (e.g. their first prediction).
   */
  async recordQualifyingAction(userId: string): Promise<void> {
    const referral = await this.referralsRepository.findOne({
      where: { referred_id: userId, status: ReferralStatus.PENDING },
    });

    if (!referral) {
      return;
    }

    referral.status = ReferralStatus.QUALIFIED;
    referral.qualified_at = new Date();
    await this.referralsRepository.save(referral);
  }
}
