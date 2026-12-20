import { ConfigService } from '@nestjs/config';
import {
  Contract,
  Keypair,
  nativeToScVal,
  rpc as SorobanRpc,
  SorobanDataBuilder,
  StrKey,
  Transaction,
} from '@stellar/stellar-sdk';
import { SorobanService, SorobanSimulationError } from './soroban.service';

describe('SorobanService simulation before submit', () => {
  const contractId = StrKey.encodeContract(Buffer.alloc(32));
  const serverKeypair = Keypair.random();
  const txHash = 'a'.repeat(64);

  let service: SorobanService;
  let simulateSpy: jest.SpyInstance;
  let sendSpy: jest.SpyInstance;

  const successfulSimulation = (overrides: Record<string, unknown> = {}) => ({
    transactionData: new SorobanDataBuilder().setResourceFee(5000),
    result: { auth: [], retval: nativeToScVal(42n, { type: 'i128' }) },
    minResourceFee: '5000',
    _parsed: true,
    ...overrides,
  });

  beforeEach(() => {
    const config: Record<string, string> = {
      SOROBAN_CONTRACT_ID: contractId,
      STELLAR_NETWORK: 'testnet',
      SERVER_SECRET_KEY: serverKeypair.secret(),
    };
    service = new SorobanService({
      get: (key: string) => config[key],
    } as unknown as ConfigService);

    const server = SorobanRpc.Server.prototype;
    jest
      .spyOn(server, 'getFeeStats')
      .mockResolvedValue({ sorobanInclusionFee: { p90: '1000' } } as never);
    jest.spyOn(server, 'getAccount').mockResolvedValue({
      sequenceNumber: () => '1',
      accountId: () => serverKeypair.publicKey(),
      incrementSequenceNumber: () => {},
    } as never);
    jest
      .spyOn(server, 'getTransaction')
      .mockResolvedValue({ status: 'SUCCESS' } as never);
    simulateSpy = jest
      .spyOn(server, 'simulateTransaction')
      .mockResolvedValue(successfulSimulation() as never);
    sendSpy = jest
      .spyOn(server, 'sendTransaction')
      .mockResolvedValue({ status: 'PENDING', hash: txHash } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('submits after a passing simulation and surfaces what it predicted', async () => {
    const ledgerKey = new Contract(contractId).getFootprint();
    simulateSpy.mockResolvedValue(
      successfulSimulation({
        transactionData: new SorobanDataBuilder().setReadOnly([ledgerKey]),
      }),
    );

    await expect(service.finalizeEvent(1)).resolves.toEqual({
      tx_hash: txHash,
      simulation: {
        predicted_result: '"42"',
        footprint: {
          read_only: [ledgerKey.toXDR('base64')],
          read_write: [],
        },
        resource_fee_stroops: '5000',
      },
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(simulateSpy.mock.invocationCallOrder[0]).toBeLessThan(
      sendSpy.mock.invocationCallOrder[0],
    );
  });

  it('adds the simulated resource fee to the submitted transaction', async () => {
    await service.finalizeEvent(1);

    const [simulatedTx] = simulateSpy.mock.calls[0] as [Transaction];
    const [submittedTx] = sendSpy.mock.calls[0] as [Transaction];
    expect(Number(submittedTx.fee)).toBeGreaterThanOrEqual(
      Number(simulatedTx.fee) + 5000,
    );
  });

  it.each([
    [
      'a contract error',
      { error: 'HostError: Error(Contract, #7)', _parsed: true },
      'Simulation failed: HostError: Error(Contract, #7)',
    ],
    [
      'archived ledger entries',
      successfulSimulation({
        restorePreamble: {
          minResourceFee: '1',
          transactionData: new SorobanDataBuilder(),
        },
      }),
      'Simulation failed: archived ledger entries must be restored first',
    ],
    [
      'a response without transaction data',
      { _parsed: true },
      'Simulation failed: RPC returned no transaction data',
    ],
  ])('does not submit on %s', async (_case, response, message) => {
    simulateSpy.mockResolvedValue(response);

    const error: unknown = await service
      .finalizeEvent(1)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(SorobanSimulationError);
    expect(error).toMatchObject({ message, operation: 'finalizeEvent' });
    expect(simulateSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('does not submit a refund whose simulation fails', async () => {
    simulateSpy.mockResolvedValue({
      error: 'Contract Error: EscrowEmpty',
      _parsed: true,
    });

    await expect(
      service.refundCompetitionParticipant(
        Keypair.random().publicKey(),
        'comp_123',
        '1000000',
      ),
    ).rejects.toThrow('Simulation failed: Contract Error: EscrowEmpty');
    expect(sendSpy).not.toHaveBeenCalled();
  });
});
