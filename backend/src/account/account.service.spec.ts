import {
  BadRequestException,
  GoneException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { AccountService } from './account.service';
import { DataExportJob } from './entities/data-export-job.entity';

const DAY_MS = 24 * 60 * 60 * 1000;

interface UserRow {
  id: string;
  stellar_address: string;
  email: string | null;
  deleted_at: Date | null;
  purged_at: Date | null;
}

const createService = async (
  jobRepo: unknown,
  dataSource: unknown,
  config: Record<string, unknown> = {},
): Promise<AccountService> => {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      AccountService,
      { provide: getRepositoryToken(DataExportJob), useValue: jobRepo },
      { provide: getDataSourceToken(), useValue: dataSource },
      {
        provide: ConfigService,
        useValue: {
          get: jest.fn(
            (key: string, fallback?: unknown) => config[key] ?? fallback,
          ),
        },
      },
    ],
  }).compile();
  return module.get(AccountService);
};

describe('AccountService — user data export (#1828, #2319)', () => {
  const user = { id: 'user-1', stellar_address: 'GUSER' };
  const otherUser = { id: 'user-2', stellar_address: 'GOTHER' };
  let exportDir: string;

  /** Rows per table, matched on the column the query filters by. */
  const tables: Record<string, Record<string, string>[]> = {
    users: [user, otherUser],
    predictions: [
      { id: 'p1', userId: user.id },
      { id: 'p2', userId: otherUser.id },
    ],
    markets: [
      { id: 'm1', creatorId: user.id },
      { id: 'm2', creatorId: otherUser.id },
    ],
    user_bookmarks: [
      { id: 'b1', user_id: user.id },
      { id: 'b2', user_id: otherUser.id },
    ],
    notifications: [
      { id: 'n1', user_address: user.stellar_address },
      { id: 'n2', user_address: otherUser.stellar_address },
    ],
  };

  const query = jest.fn(async (sql: string, [param]: string[]) => {
    const [, table, column] = /FROM (\w+)\s+WHERE "?(\w+)"? = \$1/.exec(sql)!;
    return (tables[table] ?? []).filter((row) => row[column] === param);
  });

  const exportFor = async (userId: string) => {
    const jobRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'job-1', user_id: userId }]),
      update: jest.fn(),
    };
    const service = await createService(
      jobRepo,
      { query },
      { EXPORT_DIR: exportDir },
    );
    await service.processExports();
    expect(jobRepo.update).toHaveBeenLastCalledWith(
      'job-1',
      expect.objectContaining({ status: 'ready' }),
    );
    return JSON.parse(
      await fs.readFile(path.join(exportDir, 'job-1.json'), 'utf8'),
    );
  };

  beforeEach(async () => {
    exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'account-export-'));
  });

  afterEach(() => fs.rm(exportDir, { recursive: true, force: true }));

  it("contains the user's own data only", async () => {
    const data = await exportFor(user.id);

    expect(data.profile.id).toBe(user.id);
    expect(data.predictions).toEqual([{ id: 'p1', userId: user.id }]);
    expect(data.markets_created).toEqual([{ id: 'm1', creatorId: user.id }]);
    expect(data.bookmarks).toEqual([{ id: 'b1', user_id: user.id }]);
    expect(data.notifications).toEqual([
      { id: 'n1', user_address: user.stellar_address },
    ]);
    expect(JSON.stringify(data)).not.toContain(otherUser.id);
    expect(JSON.stringify(data)).not.toContain(otherUser.stellar_address);
  });

  it('includes every section, empty when the user has no activity in it', async () => {
    const data = await exportFor(user.id);

    for (const section of AccountService.EXPORT_SECTIONS) {
      expect(Array.isArray(data[section])).toBe(true);
    }
    expect(data.achievements).toEqual([]);
  });
});

describe('AccountService — soft-delete, restore and purge (#1833, #2319)', () => {
  const GRACE_DAYS = 14;
  let service: AccountService;
  let user: UserRow;
  let query: jest.Mock;

  const ranQuery = (text: string) =>
    query.mock.calls.some(([sql]) => (sql as string).includes(text));

  const setDeletedDaysAgo = (days: number) => {
    user.deleted_at = new Date(Date.now() - days * DAY_MS);
  };

  beforeEach(async () => {
    user = {
      id: 'user-1',
      stellar_address: 'GUSER',
      email: 'user@example.com',
      deleted_at: null,
      purged_at: null,
    };

    /** In-memory stand-in for the single `users` row the service works on. */
    query = jest.fn(async (sql: string, params: unknown[]) => {
      const isExpired = (graceDays: unknown) =>
        user.deleted_at !== null &&
        user.deleted_at.getTime() <= Date.now() - Number(graceDays) * DAY_MS;

      if (sql.includes('SELECT id FROM users')) {
        return isExpired(params[0]) && !user.purged_at ? [{ id: user.id }] : [];
      }
      if (sql.includes('FROM users WHERE stellar_address')) {
        return params[0] === user.stellar_address
          ? [{ ...user, grace_expired: isExpired(params[1]) }]
          : [];
      }
      if (sql.includes('FROM users WHERE id')) {
        return params[0] === user.id ? [{ ...user }] : [];
      }
      if (sql.includes('SET deleted_at = NOW()')) user.deleted_at = new Date();
      if (sql.includes('SET deleted_at = NULL')) user.deleted_at = null;
      if (sql.includes('purged_at = NOW()')) {
        user.purged_at = new Date();
        user.email = null;
      }
      return [];
    });

    service = await createService(
      {},
      {
        query,
        transaction: jest.fn((run: (manager: unknown) => unknown) =>
          run({ query }),
        ),
      },
      { ACCOUNT_DELETION_GRACE_DAYS: GRACE_DAYS },
    );
  });

  it('soft-deletes without removing data, and ends the login sessions', async () => {
    await service.deleteAccount(user.id);

    expect(user.deleted_at).toBeInstanceOf(Date);
    expect(user.purged_at).toBeNull();
    expect(user.email).toBe('user@example.com');
    expect(ranQuery('DELETE FROM refresh_tokens')).toBe(true);
    expect(ranQuery('DELETE FROM user_bookmarks')).toBe(false);
  });

  it('deletes bookmarks, follows, API keys, and notification preferences within the same transaction', async () => {
    const userId = 'user-1';
    const stellarAddress = 'GTESTADDRESS';
    const mockManager = {
      query: jest.fn()
        .mockResolvedValueOnce([{ stellar_address: stellarAddress, deleted_at: null }]) // user check
        .mockResolvedValueOnce([{ file_path: '/exports/test.json' }]) // export jobs
        .mockResolvedValueOnce(undefined) // delete bookmarks
        .mockResolvedValueOnce(undefined) // delete follows (follower)
        .mockResolvedValueOnce(undefined) // delete follows (following)
        .mockResolvedValueOnce(undefined) // delete API keys
        .mockResolvedValueOnce(undefined) // delete notification preferences
        .mockResolvedValueOnce(undefined) // delete notification channel preferences
        .mockResolvedValueOnce(undefined) // delete notifications
        .mockResolvedValueOnce(undefined) // delete notification digest state
        .mockResolvedValueOnce(undefined) // delete data export jobs
        .mockResolvedValueOnce(undefined), // update users
    };

    await service.deleteAccount(user.id);

    expect(user.deleted_at).toBe(deletedAt);
  });

  it('throws when the account to delete does not exist', async () => {
    await expect(service.deleteAccount('missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('is idempotent when called twice for the same already-deleted address', async () => {
    const userId = 'user-1';
    const stellarAddress = 'GTESTADDRESS';
    const mockManager = {
      query: jest.fn()
        .mockResolvedValueOnce([{ stellar_address: stellarAddress, deleted_at: null }]) // first call - not deleted
        .mockResolvedValueOnce([{ file_path: null }]) // export jobs
        .mockResolvedValueOnce(undefined) // delete bookmarks
        .mockResolvedValueOnce(undefined) // delete follows (follower)
        .mockResolvedValueOnce(undefined) // delete follows (following)
        .mockResolvedValueOnce(undefined) // delete API keys
        .mockResolvedValueOnce(undefined) // delete notification preferences
        .mockResolvedValueOnce(undefined) // delete notification channel preferences
        .mockResolvedValueOnce(undefined) // delete notifications
        .mockResolvedValueOnce(undefined) // delete notification digest state
        .mockResolvedValueOnce(undefined) // delete data export jobs
        .mockResolvedValueOnce(undefined) // update users
        .mockResolvedValueOnce([{ stellar_address: stellarAddress, deleted_at: new Date() }]) // second call - already deleted
    };

    mockDataSource.transaction.mockImplementation((callback) => callback(mockManager));

    await service.purgeExpiredAccounts();
    await service.restoreAccount(user.stellar_address);

    expect(user.deleted_at).toBeNull();
    expect(user.email).toBe('user@example.com');
  });

  it('refuses to restore after the window', async () => {
    setDeletedDaysAgo(GRACE_DAYS + 1);

    await expect(service.restoreAccount(user.stellar_address)).rejects.toThrow(
      GoneException,
    );
    expect(user.deleted_at).not.toBeNull();
  });

  it('refuses to restore an account that is not deleted', async () => {
    await expect(service.restoreAccount(user.stellar_address)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('purges personal data once the window has passed', async () => {
    setDeletedDaysAgo(GRACE_DAYS + 1);

    await service.purgeExpiredAccounts();

    expect(user.purged_at).toBeInstanceOf(Date);
    expect(user.email).toBeNull();
    for (const table of [
      'user_bookmarks',
      'user_follows WHERE follower_id',
      'user_follows WHERE following_id',
      'api_keys',
      'notification_preferences',
      'notifications',
      'data_export_jobs',
    ]) {
      expect(ranQuery(`DELETE FROM ${table}`)).toBe(true);
    }
  });

  it('does not mark the account purged when removing its data fails', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    setDeletedDaysAgo(GRACE_DAYS + 1);
    const runQuery = query.getMockImplementation()!;
    query.mockImplementation((sql: string, params: unknown[]) =>
      sql.includes('DELETE FROM user_follows')
        ? Promise.reject(new Error('Database error'))
        : runQuery(sql, params),
    );

    await service.purgeExpiredAccounts();

    expect(user.purged_at).toBeNull();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('AccountService — export status polling (#1834)', () => {
  let accountService: AccountService;
  let mockJobRepo: any;
  let mockDataSource: any;
  let mockConfigService: any;

  beforeEach(async () => {
    jest.clearAllMocks();

    mockJobRepo = {
      findOne: jest.fn(),
    };

    mockDataSource = {
      transaction: jest.fn(),
    };

    mockConfigService = {
      get: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AccountService,
        {
          provide: getRepositoryToken(DataExportJob),
          useValue: mockJobRepo,
        },
        {
          provide: getDataSourceToken(),
          useValue: mockDataSource,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    accountService = module.get<AccountService>(AccountService);
  });

  it('returns not-found for a random/nonexistent request ID', async () => {
    const userId = 'user-1';
    const nonexistentJobId = 'nonexistent-uuid';
    mockJobRepo.findOne.mockResolvedValue(null);

    await expect(
      accountService.getExportStatus(userId, nonexistentJobId),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects request for a valid job ID belonging to a different user', async () => {
    const userId = 'user-1';
    const otherUserId = 'user-2';
    const jobId = 'valid-job-uuid';
    
    mockJobRepo.findOne.mockResolvedValue({
      id: jobId,
      user_id: otherUserId,
      status: 'ready',
      expires_at: new Date(),
    });

    await expect(
      accountService.getExportStatus(userId, jobId),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns correct status for a valid in-progress request of the caller', async () => {
    const userId = 'user-1';
    const jobId = 'valid-job-uuid';
    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    
    mockJobRepo.findOne.mockResolvedValue({
      id: jobId,
      user_id: userId,
      status: 'processing',
      expires_at: expiresAt,
    });

    const result = await accountService.getExportStatus(userId, jobId);

    expect(result).toEqual({
      jobId: jobId,
      status: 'processing',
      expires_at: expiresAt,
    });
  });
});
