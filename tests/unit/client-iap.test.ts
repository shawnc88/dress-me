import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const native = {
  purchase: vi.fn(),
  restorePurchases: vi.fn(),
  addListener: vi.fn(),
};
vi.mock('../../client/node_modules/@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'ios' },
  registerPlugin: () => native,
}));

const login = (userId: string) =>
  store.set('token', `h.${Buffer.from(JSON.stringify({ userId })).toString('base64url')}.s`);
const reply = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const pending = (userId: string) => JSON.parse(store.get(`iap_pending:${userId}`) || '[]');
const tx = (productId: string, jws: string) => ({ transactionId: '1', productId, signedTransactionInfo: jws });

describe('App Store purchases on the device', async () => {
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const iap = await import('../../client/src/services/iap');
  const onUpdate = native.addListener.mock.calls[0][1];

  beforeEach(() => {
    store.clear();
    fetchMock.mockReset();
    login('u1');
  });

  it('keeps a paid coin pack when the server fails, then credits it on retry', async () => {
    native.purchase.mockResolvedValue({ status: 'success', transaction: tx('bwm_threads_500', 'a.a.a') });
    fetchMock.mockImplementationOnce(() => reply(500, {}));
    await expect(iap.purchaseThreads('bwm_threads_500', 'u1')).rejects.toThrow(/saved on this phone/);
    expect(pending('u1')).toHaveLength(1);

    fetchMock.mockImplementationOnce(() => reply(200, { balance: 500 }));
    await iap.retryPendingTransactions();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ signedTransaction: 'a.a.a' });
    expect(pending('u1')).toHaveLength(0);
  });

  it('drops a purchase the server refuses for good, and says why', async () => {
    fetchMock.mockImplementationOnce(() => reply(409, { error: { message: 'Already used.' } }));
    await expect(iap.syncThreadPurchaseToBackend(tx('bwm_threads_500', 'b.b.b') as any)).rejects.toThrow('Already used.');
    expect(pending('u1')).toHaveLength(0);
  });

  it('restorePlus is true only when the server accepted it', async () => {
    native.restorePurchases.mockResolvedValue({ transactions: [] });
    expect(await iap.restorePlus()).toBe(false);
    native.restorePurchases.mockResolvedValue({ transactions: [tx('bwm_plus_monthly', 'c.c.c')] });
    fetchMock.mockImplementationOnce(() => reply(200, { count: 0 }));
    await expect(iap.restorePlus()).rejects.toThrow();
    fetchMock.mockImplementationOnce(() => reply(200, { count: 1 }));
    expect(await iap.restorePlus()).toBe(true);
  });

  it('gives a late approval to the account that bought it', async () => {
    native.purchase.mockResolvedValue({ status: 'pending' });
    await iap.purchaseThreads('bwm_threads_500', 'u1');
    const { appAccountToken } = native.purchase.mock.lastCall![0];
    login('u2');
    onUpdate({ ...tx('bwm_threads_500', 'd.d.d'), appAccountToken: appAccountToken.toUpperCase() });
    expect(pending('u1')).toHaveLength(1);
    expect(pending('u2')).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
