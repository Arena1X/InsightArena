import { CallHandler, ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { from, lastValueFrom } from 'rxjs';
import { IdempotencyInterceptor } from '../common/idempotency/idempotency.interceptor';
import { IdempotencyKey } from '../common/idempotency/idempotency-key.entity';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import { Market } from '../markets/entities/market.entity';
import { SorobanService } from '../soroban/soroban.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { SubmitPredictionDto } from './dto/submit-prediction.dto';
import { SubmitPredictionResponseDto } from './dto/submit-prediction-response.dto';
import { PredictionFraudFlag } from './entities/prediction-fraud-flag.entity';
import { Prediction } from './entities/prediction.entity';
import { PredictionsService } from './predictions.service';
import { PredictionFraudRulesService } from './services/prediction-fraud-rules.service';
import { SlippageCheckerService } from './services/slippage-checker.service';

const CLIENT_KEY = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

describe('Prediction submission idempotency', () => {
  let interceptor: IdempotencyInterceptor;
  let service: PredictionsService;
  let predictions: Prediction[];
  let keyRecords: IdempotencyKey[];

  const alice = { id: 'user-a', stellar_address: 'GA' } as User;
  const bob = { id: 'user-b', stellar_address: 'GB' } as User;

  beforeEach(async () => {
    predictions = [];
    keyRecords = [];
    let sequence = 0;

    // In-memory idempotency_keys table with its unique (key, userId) index.
    const keyRepository = {
      create: (data: Partial<IdempotencyKey>) => data,
      save: (data: IdempotencyKey) => {
        if (
          keyRecords.some((r) => r.key === data.key && r.userId === data.userId)
        ) {
          return Promise.reject(
            Object.assign(new Error('duplicate key'), { code: '23505' }),
          );
        }
        const record = {
          ...data,
          id: `key-${++sequence}`,
          created_at: new Date(),
        };
        keyRecords.push(record);
        return Promise.resolve(record);
      },
      findOneBy: ({ key, userId }: { key: string; userId: string }) =>
        Promise.resolve(
          keyRecords.find((r) => r.key === key && r.userId === userId) ?? null,
        ),
      update: (id: string, data: Partial<IdempotencyKey>) => {
        Object.assign(keyRecords.find((r) => r.id === id) ?? {}, data);
        return Promise.resolve();
      },
      delete: (id: string) => {
        keyRecords = keyRecords.filter((r) => r.id !== id);
        return Promise.resolve({ affected: 1 });
      },
    };

    const predictionsRepository = {
      findOne: ({
        where,
      }: {
        where: {
          clientIdempotencyKey?: string;
          user?: { id: string };
          market?: { id: string };
        };
      }) =>
        Promise.resolve(
          predictions.find(
            (p) =>
              (!where.clientIdempotencyKey ||
                p.clientIdempotencyKey === where.clientIdempotencyKey) &&
              (!where.user || p.user.id === where.user.id) &&
              (!where.market || p.market.id === where.market.id),
          ) ?? null,
        ),
      find: jest.fn().mockResolvedValue([]),
    };

    const updateQuery = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const dataSource = {
      transaction: (run: (manager: unknown) => Promise<Prediction>) =>
        run({
          create: (_entity: unknown, data: Partial<Prediction>) => data,
          save: (data: Prediction) => {
            const saved = { ...data, id: `prediction-${++sequence}` };
            predictions.push(saved);
            return Promise.resolve(saved);
          },
          createQueryBuilder: () => updateQuery,
        }),
    };

    const module = await Test.createTestingModule({
      providers: [
        IdempotencyInterceptor,
        IdempotencyService,
        PredictionsService,
        {
          provide: getRepositoryToken(IdempotencyKey),
          useValue: keyRepository,
        },
        {
          provide: getRepositoryToken(Prediction),
          useValue: predictionsRepository,
        },
        {
          provide: getRepositoryToken(Market),
          useValue: {
            findOne: ({ where }: { where: { id: string } }) =>
              Promise.resolve({
                id: where.id,
                on_chain_market_id: `on-chain-${where.id}`,
                outcome_options: ['Yes', 'No'],
                end_time: new Date(Date.now() + 86_400_000),
              }),
          },
        },
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: getRepositoryToken(PredictionFraudFlag), useValue: {} },
        {
          provide: SorobanService,
          useValue: {
            submitPrediction: jest.fn().mockResolvedValue({
              tx_hash: 'tx',
              realized_price: '5000000',
              shares_received: '2000000',
            }),
          },
        },
        { provide: SlippageCheckerService, useValue: {} },
        {
          provide: UsersService,
          useValue: {
            recordQualifyingAction: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: PredictionFraudRulesService,
          useValue: { evaluate: jest.fn().mockResolvedValue([]) },
        },
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();

    interceptor = module.get(IdempotencyInterceptor);
    service = module.get(PredictionsService);

    // Advisory only and irrelevant here; keeps the fakes small.
    jest
      .spyOn(service, 'evaluateFraudSignalsForUser')
      .mockResolvedValue(undefined as never);
  });

  /** Sends POST /predictions through the interceptor into the real service. */
  async function post(
    user: User,
    key: string,
    marketId: string,
  ): Promise<SubmitPredictionResponseDto> {
    const body: SubmitPredictionDto = {
      market_id: marketId,
      chosen_outcome: 'Yes',
      stake_amount_stroops: '10000000',
      clientIdempotencyKey: CLIENT_KEY,
    };
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'idempotency-key': key },
          method: 'POST',
          originalUrl: '/predictions',
          body,
          user,
        }),
        getResponse: () => ({ statusCode: 201 }),
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () => from(service.submit(body, user)),
    };

    return lastValueFrom(
      await interceptor.intercept(context, next),
    ) as Promise<SubmitPredictionResponseDto>;
  }

  it('creates one prediction and returns the same body for a repeated key', async () => {
    const first = await post(alice, 'key-1', 'market-1');
    const second = await post(alice, 'key-1', 'market-1');

    expect(predictions).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('creates a new prediction for a different key', async () => {
    const first = await post(alice, 'key-1', 'market-1');
    const second = await post(alice, 'key-2', 'market-2');

    expect(predictions).toHaveLength(2);
    expect(second.prediction.id).not.toBe(first.prediction.id);
  });

  it('treats an expired key as a fresh request', async () => {
    const first = await post(alice, 'key-1', 'market-1');
    keyRecords[0].created_at = new Date(Date.now() - 25 * 60 * 60 * 1000);

    const second = await post(alice, 'key-1', 'market-2');

    expect(predictions).toHaveLength(2);
    expect(second.prediction.id).not.toBe(first.prediction.id);
  });

  it('never collides across users sharing the same keys', async () => {
    const first = await post(alice, 'key-1', 'market-1');
    const second = await post(bob, 'key-1', 'market-1');

    expect(predictions).toHaveLength(2);
    expect(second.prediction.id).not.toBe(first.prediction.id);
    expect(second.prediction.user.id).toBe(bob.id);
  });
});
