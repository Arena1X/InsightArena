import { ConfigService } from '@nestjs/config';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { ContractService } from './contract.service';

const makeService = (overrides: Record<string, string | number> = {}) => {
  const values: Record<string, string | number> = {
    SOROBAN_CONTRACT_ID:
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    STELLAR_NETWORK: 'testnet',
    SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
    CONTRACT_RETRY_MAX_ATTEMPTS: 3,
    CONTRACT_RETRY_BASE_DELAY_MS: 1,
    CONTRACT_RETRY_MAX_WAIT_MS: 500,
    ...overrides,
  };
  const config = {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
  return new ContractService(config);
};

const getRpcServer = (service: ContractService) =>
  (
    service as unknown as {
      rpcServer: { simulateTransaction: jest.Mock };
    }
  ).rpcServer;

describe('ContractService viewCall retry/backoff (#2100)', () => {
  it('retries a transient RPC failure and returns the result once it succeeds', async () => {
    const service = makeService({
      CONTRACT_RETRY_MAX_ATTEMPTS: 3,
      CONTRACT_RETRY_BASE_DELAY_MS: 1,
    });
    const simulateTransaction = jest
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
      .mockResolvedValueOnce({
        result: { retval: nativeToScVal('42', { type: 'string' }) },
      });
    getRpcServer(service).simulateTransaction = simulateTransaction;

    const fee = await service.getCreationFee();

    expect(fee).toBe('42');
    expect(simulateTransaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry validation or permanent contract errors', async () => {
    const service = makeService({
      CONTRACT_RETRY_MAX_ATTEMPTS: 4,
      CONTRACT_RETRY_BASE_DELAY_MS: 1,
    });
    const simulateTransaction = jest
      .fn()
      .mockRejectedValue(new Error('Simulation failed: invalid argument'));
    getRpcServer(service).simulateTransaction = simulateTransaction;

    const result = await service.getConfig();

    expect(result).toBeNull();
    expect(simulateTransaction).toHaveBeenCalledTimes(1);
  });

  it('stops retrying when the configured maxAttempts cap is reached', async () => {
    const service = makeService({
      CONTRACT_RETRY_MAX_ATTEMPTS: 2,
      CONTRACT_RETRY_BASE_DELAY_MS: 1,
    });
    const simulateTransaction = jest
      .fn()
      .mockRejectedValue(new Error('HTTP 429 Too Many Requests'));
    getRpcServer(service).simulateTransaction = simulateTransaction;

    const result = await service.getConfig();

    expect(result).toBeNull();
    expect(simulateTransaction).toHaveBeenCalledTimes(2);
  });

  it('stops retrying when the cumulative wait budget is exhausted', async () => {
    const service = makeService({
      CONTRACT_RETRY_MAX_ATTEMPTS: 5,
      CONTRACT_RETRY_BASE_DELAY_MS: 20,
      CONTRACT_RETRY_MAX_WAIT_MS: 25,
    });
    const simulateTransaction = jest
      .fn()
      .mockRejectedValue(new Error('HTTP 502 Bad Gateway'));
    getRpcServer(service).simulateTransaction = simulateTransaction;

    const result = await service.getConfig();

    expect(result).toBeNull();
    expect(simulateTransaction.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(simulateTransaction.mock.calls.length).toBeLessThan(5);
  });
});
