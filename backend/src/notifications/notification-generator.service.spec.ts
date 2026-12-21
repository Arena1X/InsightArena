import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationGeneratorService } from './notification-generator.service';
import { Notification, NotificationType } from './entities/notification.entity';
import { NotificationCategoryPreference } from './entities/notification-category-preference.entity';
import { NotificationChannelPreference } from './entities/notification-channel-preference.entity';
import { NotificationChannel } from './entities/notification-preference.entity';
import { CreatorEvent } from '../matches/entities/creator-event.entity';
import { Match } from '../matches/entities/match.entity';
import { MatchPrediction } from '../matches/entities/match-prediction.entity';
import { UserPreferences } from '../users/entities/user-preferences.entity';
import { User } from '../users/entities/user.entity';

describe('NotificationGeneratorService', () => {
  let service: NotificationGeneratorService;
  let notificationsRepository: Repository<Notification>;
  let creatorEventRepository: Repository<CreatorEvent>;
  let matchRepository: Repository<Match>;
  let matchPredictionRepository: Repository<MatchPrediction>;
  let userRepository: Repository<User>;
  let categoryPreferencesRepository: Repository<NotificationCategoryPreference>;
  let channelPreferencesRepository: Repository<NotificationChannelPreference>;

  const mockUser: User = {
    id: 'user-1',
    stellar_address: 'GABC123',
    username: 'testuser',
    preferences: {
      event_created_notifications: true,
      match_added_notifications: true,
      prediction_submitted_notifications: true,
      match_resolved_notifications: true,
      winner_verified_notifications: true,
      event_cancelled_notifications: true,
    },
  } as User;

  const mockCreatorEvent: CreatorEvent = {
    id: 'event-1',
    on_chain_event_id: 1,
    creator_address: 'GABC123',
    title: 'Test Event',
    description: 'Test Description',
    creation_fee_paid: '100',
    on_chain_created_at: new Date(),
    is_active: true,
    is_cancelled: false,
    invite_code: null,
    max_participants: 100,
    participant_count: 1,
    match_count: 1,
  } as CreatorEvent;

  const mockMatch: Match = {
    id: 'match-1',
    on_chain_match_id: 1,
    event: mockCreatorEvent,
    team_a: 'Team A',
    team_b: 'Team B',
    match_time: new Date(),
    result_submitted: false,
    winning_team: null,
    submitted_by: null,
    submitted_at: null,
  } as Match;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationGeneratorService,
        {
          provide: getRepositoryToken(Notification),
          useValue: {
            create: jest.fn().mockReturnValue({}),
            save: jest.fn().mockResolvedValue({}),
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(NotificationCategoryPreference),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(NotificationChannelPreference),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(CreatorEvent),
          useValue: {
            findOne: jest.fn().mockResolvedValue(mockCreatorEvent),
            find: jest.fn().mockResolvedValue([mockCreatorEvent]),
          },
        },
        {
          provide: getRepositoryToken(Match),
          useValue: {
            findOne: jest.fn().mockResolvedValue(mockMatch),
            find: jest.fn().mockResolvedValue([mockMatch]),
          },
        },
        {
          provide: getRepositoryToken(MatchPrediction),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(UserPreferences),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn().mockResolvedValue(mockUser),
            find: jest.fn().mockResolvedValue([mockUser]),
          },
        },
      ],
    }).compile();

    service = module.get<NotificationGeneratorService>(
      NotificationGeneratorService,
    );
    notificationsRepository = module.get<Repository<Notification>>(
      getRepositoryToken(Notification),
    );
    creatorEventRepository = module.get<Repository<CreatorEvent>>(
      getRepositoryToken(CreatorEvent),
    );
    matchRepository = module.get<Repository<Match>>(getRepositoryToken(Match));
    matchPredictionRepository = module.get<Repository<MatchPrediction>>(
      getRepositoryToken(MatchPrediction),
    );
    userRepository = module.get<Repository<User>>(getRepositoryToken(User));
    categoryPreferencesRepository = module.get<
      Repository<NotificationCategoryPreference>
    >(getRepositoryToken(NotificationCategoryPreference));
    channelPreferencesRepository = module.get<
      Repository<NotificationChannelPreference>
    >(getRepositoryToken(NotificationChannelPreference));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('handleEventCreated', () => {
    it('should create notification for event creator', async () => {
      const data = {
        event_id: 1,
        creator: 'GABC123',
        title: 'Test Event',
      };

      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockUser as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleEventCreated(data);
      // Flush the queue to process queued notifications
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });

    it('creates only one notification when the same event is delivered twice', async () => {
      const data = {
        event_id: 1,
        creator: 'GABC123',
        title: 'Test Event',
      };

      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockUser as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleEventCreated(data);
      await service.handleEventCreated(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalledTimes(1);
    });

    it('should skip notification if user has disabled event_created_notifications', async () => {
      const data = {
        event_id: 1,
        creator: 'GABC123',
        title: 'Test Event',
      };

      const userWithDisabledPrefs = {
        ...mockUser,
        preferences: {
          ...mockUser.preferences,
          event_created_notifications: false,
        },
      };

      jest
        .spyOn(userRepository, 'findOne')
        .mockResolvedValue(userWithDisabledPrefs as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleEventCreated(data);
      await service.flushQueue();

      expect(notificationsRepository.create).not.toHaveBeenCalled();
    });

    it('should skip notification if missing event_id', async () => {
      const data = {
        creator: 'GABC123',
        title: 'Test Event',
      };

      await service.handleEventCreated(data);
      await service.flushQueue();

      expect(notificationsRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('handleMatchAdded', () => {
    it('should create notifications for all event participants', async () => {
      const data = {
        match_id: 1,
        event_id: 1,
        team_a: 'Team A',
        team_b: 'Team B',
      };

      jest
        .spyOn(creatorEventRepository, 'findOne')
        .mockResolvedValue(mockCreatorEvent as any);
      jest
        .spyOn(service as any, 'getEventParticipants')
        .mockResolvedValue(['GABC123', 'GDEF456']);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleMatchAdded(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });

    it('should skip notification if event not found', async () => {
      const data = {
        match_id: 1,
        event_id: 1,
        team_a: 'Team A',
        team_b: 'Team B',
      };

      jest.spyOn(creatorEventRepository, 'findOne').mockResolvedValue(null);

      await service.handleMatchAdded(data);
      await service.flushQueue();

      expect(notificationsRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('handleUserJoinedEvent', () => {
    it('should create notification for event creator', async () => {
      const data = {
        event_id: 1,
        user_address: 'GDEF456',
      };

      jest
        .spyOn(creatorEventRepository, 'findOne')
        .mockResolvedValue(mockCreatorEvent as any);
      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockUser as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleUserJoinedEvent(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('handlePredictionSubmitted', () => {
    it('should create notification for predictor', async () => {
      const data = {
        match_id: 1,
        predictor: 'GABC123',
        predicted_outcome: 'TEAM_A',
      };

      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockUser as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handlePredictionSubmitted(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('handleMatchResultSubmitted', () => {
    it('should create notifications for all predictors', async () => {
      const data = {
        match_id: 1,
        event_id: 1,
        winning_team: 0,
      };

      const mockPredictions = [
        {
          user: { stellar_address: 'GABC123' },
        },
        {
          user: { stellar_address: 'GDEF456' },
        },
      ];

      jest
        .spyOn(matchRepository, 'findOne')
        .mockResolvedValue(mockMatch as any);
      jest
        .spyOn(matchPredictionRepository, 'find')
        .mockResolvedValue(mockPredictions as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleMatchResultSubmitted(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('handleWinnersVerified', () => {
    it('should create notifications for winners', async () => {
      const data = {
        event_id: 1,
        winners: ['GABC123', 'GDEF456'],
      };

      const mockMatchWithPrediction = {
        ...mockMatch,
        predictions: [
          {
            user: { stellar_address: 'GABC123' },
            is_correct: true,
          },
          {
            user: { stellar_address: 'GDEF456' },
            is_correct: true,
          },
        ],
      };

      jest
        .spyOn(creatorEventRepository, 'findOne')
        .mockResolvedValue(mockCreatorEvent as any);
      jest
        .spyOn(matchRepository, 'find')
        .mockResolvedValue([mockMatchWithPrediction] as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleWinnersVerified(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('handleEventCancelled', () => {
    it('should create notifications for all participants', async () => {
      const data = {
        event_id: 1,
      };

      jest
        .spyOn(creatorEventRepository, 'findOne')
        .mockResolvedValue(mockCreatorEvent as any);
      jest
        .spyOn(service as any, 'getEventParticipants')
        .mockResolvedValue(['GABC123', 'GDEF456']);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.handleEventCancelled(data);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('batching', () => {
    it('should batch notifications when queue size exceeds batch size', async () => {
      const notifications = Array.from({ length: 100 }, (_, i) => ({
        userAddress: `GUSER${i}`,
        type: NotificationType.EventCreated,
        title: 'Test',
        message: 'Test message',
      }));

      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service['queueBatchNotifications'](notifications);
      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('queue flushing', () => {
    it('should call save once with all 30 items when fewer than BATCH_SIZE are queued', async () => {
      const saveSpy = jest
        .spyOn(notificationsRepository, 'save')
        .mockResolvedValue({} as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);

      const notifications = Array.from({ length: 30 }, (_, i) => ({
        userAddress: `GUSER${i}`,
        type: NotificationType.EventCreated,
        title: 'Test',
        message: 'Test message',
      }));

      await service['queueBatchNotifications'](notifications);
      await service.flushQueue();

      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][0]).toHaveLength(30);
    });

    it('should call save three times with batch sizes of 50, 50, and 10 for 110 items', async () => {
      const saveSpy = jest
        .spyOn(notificationsRepository, 'save')
        .mockResolvedValue({} as any);
      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);

      const notifications = Array.from({ length: 110 }, (_, i) => ({
        userAddress: `GUSER${i}`,
        type: NotificationType.EventCreated,
        title: 'Test',
        message: 'Test message',
      }));

      await service['queueBatchNotifications'](notifications);
      await service.flushQueue();

      expect(saveSpy).toHaveBeenCalledTimes(3);
      expect(saveSpy.mock.calls[0][0]).toHaveLength(50);
      expect(saveSpy.mock.calls[1][0]).toHaveLength(50);
      expect(saveSpy.mock.calls[2][0]).toHaveLength(10);
    });

    it('should not call save when the queue is empty', async () => {
      const saveSpy = jest.spyOn(notificationsRepository, 'save');

      await service.flushQueue();

      expect(saveSpy).not.toHaveBeenCalled();
    });
  });

  describe('flushQueue', () => {
    it('should flush all queued notifications', async () => {
      // Queue some notifications first
      await service['queueNotification']({
        userAddress: 'GABC123',
        type: NotificationType.EventCreated,
        title: 'Test',
        message: 'Test message',
      });

      jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
      jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

      await service.flushQueue();

      expect(notificationsRepository.create).toHaveBeenCalled();
    });
  });

  describe('Category Preference Enforcement', () => {
    describe('getEnabledChannels', () => {
      it('enables in-app and email by default for users without preferences', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest
          .spyOn(categoryPreferencesRepository, 'find')
          .mockResolvedValue([]);

        const result = await service['getEnabledChannels'](
          'GABC123',
          NotificationType.EventCreated,
        );

        expect(result).toEqual({ inApp: true, email: true });
      });

      it('enables every channel when category is enabled', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: true,
          email: true,
          push: false,
        }] as any);

        const result = await service['getEnabledChannels'](
          'GABC123',
          NotificationType.EventCreated,
        );

        expect(result).toEqual({ inApp: true, email: true });
      });

      it('disables the channels turned off in the category preference', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        const result = await service['getEnabledChannels'](
          'GABC123',
          NotificationType.EventCreated,
        );

        expect(result).toEqual({ inApp: false, email: false });
      });

      it('enables every channel when user is not found (safe fallback)', async () => {
        jest.spyOn(userRepository, 'findOne').mockResolvedValue(null);

        const result = await service['getEnabledChannels'](
          'GABC123',
          NotificationType.EventCreated,
        );

        expect(result).toEqual({ inApp: true, email: true });
      });

      it('enables every channel for notification types without category mapping', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);

        const result = await service['getEnabledChannels'](
          'GABC123',
          'UnknownType' as any,
        );

        expect(result).toEqual({ inApp: true, email: true });
      });

      it('enables every channel on error (safe fallback)', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockRejectedValue(new Error('Database error'));

        const result = await service['getEnabledChannels'](
          'GABC123',
          NotificationType.EventCreated,
        );

        expect(result).toEqual({ inApp: true, email: true });
      });
    });

    describe('filterNotificationsByPreferences', () => {
      it('should filter out notifications for disabled categories', async () => {
        const notifications = [
          {
            userAddress: 'GABC123',
            type: NotificationType.EventCreated,
            title: 'Event Created',
            message: 'Message',
          },
          {
            userAddress: 'GABC123',
            type: NotificationType.MatchAdded,
            title: 'Match Added',
            message: 'Message',
          },
        ];

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest
          .spyOn(categoryPreferencesRepository, 'find')
          .mockImplementation((query: any) => {
            if (query.where.category === 'event_created') {
              return Promise.resolve([{
                id: 'pref-1',
                userId: 'user-1',
                category: 'event_created',
                in_app: false,
                email: false,
                push: false,
              }] as any);
            }
            if (query.where.category === 'match_added') {
              return Promise.resolve([{
                id: 'pref-2',
                userId: 'user-1',
                category: 'match_added',
                in_app: true,
                email: true,
                push: false,
              }] as any);
            }
            return Promise.resolve([]);
          });

        const result =
          await service['filterNotificationsByPreferences'](notifications);

        expect(result).toHaveLength(1);
        expect(result[0].type).toBe(NotificationType.MatchAdded);
      });

      it('should return all notifications when all categories are enabled', async () => {
        const notifications = [
          {
            userAddress: 'GABC123',
            type: NotificationType.EventCreated,
            title: 'Event Created',
            message: 'Message',
          },
          {
            userAddress: 'GABC123',
            type: NotificationType.MatchAdded,
            title: 'Match Added',
            message: 'Message',
          },
        ];

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: true,
          email: true,
          push: false,
        }] as any);

        const result =
          await service['filterNotificationsByPreferences'](notifications);

        expect(result).toHaveLength(2);
      });

      it('should return empty array when all notifications are filtered', async () => {
        const notifications = [
          {
            userAddress: 'GABC123',
            type: NotificationType.EventCreated,
            title: 'Event Created',
            message: 'Message',
          },
        ];

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        const result =
          await service['filterNotificationsByPreferences'](notifications);

        expect(result).toHaveLength(0);
      });
    });

    describe('queueNotification with category filtering', () => {
      it('should not queue notification when category is disabled', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        await service['queueNotification']({
          userAddress: 'GABC123',
          type: NotificationType.EventCreated,
          title: 'Test',
          message: 'Test message',
        });

        jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service.flushQueue();

        expect(notificationsRepository.create).not.toHaveBeenCalled();
      });

      it('should queue notification when category is enabled', async () => {
        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: true,
          email: true,
          push: false,
        }] as any);

        await service['queueNotification']({
          userAddress: 'GABC123',
          type: NotificationType.EventCreated,
          title: 'Test',
          message: 'Test message',
        });

        jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service.flushQueue();

        expect(notificationsRepository.create).toHaveBeenCalled();
      });
    });

    describe('queueBatchNotifications with category filtering', () => {
      it('should filter batch notifications based on category preferences', async () => {
        const notifications = [
          {
            userAddress: 'GABC123',
            type: NotificationType.EventCreated,
            title: 'Event Created',
            message: 'Message 1',
          },
          {
            userAddress: 'GABC123',
            type: NotificationType.MatchAdded,
            title: 'Match Added',
            message: 'Message 2',
          },
          {
            userAddress: 'GABC123',
            type: NotificationType.PredictionSubmitted,
            title: 'Prediction Submitted',
            message: 'Message 3',
          },
        ];

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest
          .spyOn(categoryPreferencesRepository, 'find')
          .mockImplementation((query: any) => {
            const category = query.where.category;
            return Promise.resolve([{
              id: 'pref-1',
              userId: 'user-1',
              category,
              in_app: category !== 'event_created', // Disable only EventCreated
              email: category !== 'event_created',
              push: false,
            }] as any);
          });

        const createSpy = jest
          .spyOn(notificationsRepository, 'create')
          .mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service['queueBatchNotifications'](notifications);
        await service.flushQueue();

        // Should create only 2 notifications (MatchAdded and PredictionSubmitted)
        expect(createSpy).toHaveBeenCalledTimes(2);
      });

      it('should not queue any notifications when all are filtered out', async () => {
        const notifications = [
          {
            userAddress: 'GABC123',
            type: NotificationType.EventCreated,
            title: 'Event Created',
            message: 'Message',
          },
        ];

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(mockUser as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service['queueBatchNotifications'](notifications);
        await service.flushQueue();

        expect(notificationsRepository.create).not.toHaveBeenCalled();
      });
    });

    describe('Integration with handler methods', () => {
      it('should respect category preferences in handleEventCreated', async () => {
        const data = {
          event_id: 1,
          creator: 'GABC123',
          title: 'Test Event',
        };

        const userWithPrefs = {
          ...mockUser,
          id: 'user-1',
        };

        jest
          .spyOn(userRepository, 'findOne')
          .mockResolvedValue(userWithPrefs as any);
        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'event_created' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service.handleEventCreated(data);
        await service.flushQueue();

        expect(notificationsRepository.create).not.toHaveBeenCalled();
      });

      it('should respect category preferences in handleMatchAdded', async () => {
        const data = {
          match_id: 1,
          event_id: 1,
          team_a: 'Team A',
          team_b: 'Team B',
        };

        jest
          .spyOn(creatorEventRepository, 'findOne')
          .mockResolvedValue(mockCreatorEvent as any);
        jest
          .spyOn(service as any, 'getEventParticipants')
          .mockResolvedValue(['GABC123', 'GDEF456']);

        jest.spyOn(userRepository, 'findOne').mockResolvedValue({
          id: 'user-1',
          stellar_address: 'GABC123',
        } as any);

        jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([{
          id: 'pref-1',
          userId: 'user-1',
          category: 'match_added' as any,
          in_app: false,
          email: false,
          push: false,
        }] as any);

        jest.spyOn(notificationsRepository, 'create').mockReturnValue({} as any);
        jest.spyOn(notificationsRepository, 'save').mockResolvedValue({} as any);

        await service.handleMatchAdded(data);
        await service.flushQueue();

        // No notifications should be created since category is disabled for both users
        expect(notificationsRepository.create).not.toHaveBeenCalled();
      });
    });
  });

  describe('Per-channel preferences', () => {
    const data = { event_id: 1, creator: 'GABC123', title: 'Test Event' };

    const withChannels = (channels: Partial<Record<string, boolean>>) =>
      jest.spyOn(channelPreferencesRepository, 'find').mockResolvedValue(
        Object.entries(channels).map(([channel, enabled]) => ({
          userId: 'user-1',
          type: NotificationType.EventCreated,
          channel,
          enabled,
        })) as any,
      );

    const dispatch = async () => {
      await service.handleEventCreated(data);
      await service.flushQueue();
    };

    it('delivers in-app by default for a new user', async () => {
      await dispatch();

      expect(notificationsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ in_app: true }),
      );
    });

    it('suppresses in-app but keeps the notification for email', async () => {
      withChannels({ [NotificationChannel.IN_APP]: false });

      await dispatch();

      expect(notificationsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ in_app: false }),
      );
    });

    it('still delivers in-app when only email is disabled', async () => {
      withChannels({ [NotificationChannel.EMAIL]: false });

      await dispatch();

      expect(notificationsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ in_app: true }),
      );
    });

    it('dispatches nothing when in-app and email are both disabled', async () => {
      withChannels({
        [NotificationChannel.IN_APP]: false,
        [NotificationChannel.EMAIL]: false,
      });

      await dispatch();

      expect(notificationsRepository.create).not.toHaveBeenCalled();
    });

    it('lets a channel preference override the category preference', async () => {
      jest.spyOn(categoryPreferencesRepository, 'find').mockResolvedValue([
        { category: 'event_created', in_app: false, email: false, push: false },
      ] as any);
      withChannels({ [NotificationChannel.IN_APP]: true });

      await dispatch();

      expect(notificationsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ in_app: true }),
      );
    });
  });
});
