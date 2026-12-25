import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { XianyuImService } from '../src/xianyu-im-service.js';
import { MemoryStore } from '../src/store-memory.js';
import { createVerificationReadRequest } from '../src/xianyu-verification-request.js';

const USER_QUERY_API = 'mtop.taobao.idlemessage.pc.user.query';

function makeRawConversation(index: number, overrides: Record<string, unknown> = {}) {
  return {
    singleChatConversation: {
      cid: `conv-${index}@goofish`,
      pairFirst: 'seller-100',
      pairSecond: `buyer-${index}`,
      lastMessage: {
        message: {
          content: {
            custom: { summary: `hello-${index}` },
          },
          createAt: Date.now() - index * 1000,
        },
      },
      ...overrides,
    },
  };
}

async function createFixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: 'issue39@example.test', passwordHash: 'fixture', displayName: 'fixture' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-100' });
  await store.updateAccount(admin.id, account.id, { status: 'connected', platformUserId: 'seller-100' });
  const credential = await store.upsertCredential({
    adminId: admin.id,
    accountId: account.id,
    platform: 'xianyu',
    cookieHeader: 'unb=seller-100; _m_h5_tk=token1_123',
    accessToken: 'access-1',
    deviceId: 'device-1',
    metadata: {},
  });
  return { store, admin, account, credential };
}

describe('xianyu chat user.query verification pause and recovery', () => {
  it('pauses user.query immediately after first verification failure across batches, pages, and inbound events while still saving conversations', async () => {
    const { store, admin, account, credential } = await createFixture();
    let userQueryCalls = 0;
    const mtop = {
      fetchChatUserInfo: async (_adminId: string, _accountId: string, sessionId: string) => {
        userQueryCalls += 1;
        await store.recordAccountRisk({
          adminId: admin.id,
          accountId: account.id,
          riskCode: 'ACCOUNT_VALIDATION_REQUIRED',
          source: USER_QUERY_API,
          recoveryRequest: createVerificationReadRequest(USER_QUERY_API, '4.0', { type: 0, sessionType: 1, sessionId, isOwner: false }),
          expectedGeneration: credential.generation,
          occurredAt: new Date().toISOString(),
        });
        return {
          success: false,
          accountInvalid: true,
          errorCode: 'ACCOUNT_VALIDATION_REQUIRED',
          message: 'FAIL_SYS_USER_VALIDATE::RGV587_ERROR',
        };
      },
    };
    const messages = {
      importExternalMessage: async () => ({ created: true, message: { id: 'msg-1' } }),
    };
    const service = new XianyuImService(store, mtop as never, messages as never);
    const client = {
      connected: true,
      selfUserIds: ['seller-100'],
      connect: async () => undefined,
      disconnect: async () => undefined,
      listConversations: async (cursor?: number) => {
        if (cursor === undefined) {
          return {
            userConvs: Array.from({ length: 12 }, (_, i) => makeRawConversation(i + 1)),
            hasMore: true,
            nextCursor: 2,
          };
        }
        return {
          userConvs: Array.from({ length: 12 }, (_, i) => makeRawConversation(i + 13)),
          hasMore: false,
          nextCursor: undefined,
        };
      },
    };
    (service as unknown as { clients: Map<string, unknown> }).clients.set(`${admin.id}:${account.id}`, client);

    try {
      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 1, 'should stop immediately after first cold-probe verification failure');

      const stored = await store.listConversations(admin.id, { accountId: account.id, limit: 50 });
      assert.equal(stored.items.length, 24, 'all fetched conversations must still be persisted');
      assert.equal((await store.getAccount(admin.id, account.id))?.status, 'verification_required');

      // Subsequent listConversations on the same credential generation must not call user.query again.
      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 1);

      // Inbound event without senderName must also skip user.query while paused.
      await service.handleExternalEvent(admin.id, {
        kind: 'message',
        accountId: account.id,
        direction: 'inbound',
        externalConversationRef: 'conv-new@goofish',
        externalMessageRef: 'ext-msg-1',
        senderRef: 'buyer-new',
        body: 'hi',
        bodyType: 'text',
        sentAt: Date.now(),
      });
      assert.equal(userQueryCalls, 1);
    } finally {
      await service.close();
    }
  });

  it('reuses locally stored buyer identity across restarts without calling user.query', async () => {
    const { store, admin, account } = await createFixture();
    await store.upsertExternalConversation({
      adminId: admin.id,
      accountId: account.id,
      externalConversationRef: 'conv-1',
      buyerRef: 'buyer-1',
      buyerDisplayName: '已存买家',
      buyerAvatarUrl: 'https://img.example.test/avatar-1.png',
    });

    let userQueryCalls = 0;
    const mtop = {
      fetchChatUserInfo: async () => {
        userQueryCalls += 1;
        return { success: true, accountInvalid: false, buyerDisplayName: '远端买家', buyerAvatarUrl: 'https://img.example.test/remote.png' };
      },
    };
    const service = new XianyuImService(store, mtop as never, {} as never);
    const client = {
      connected: true,
      selfUserIds: ['seller-100'],
      connect: async () => undefined,
      disconnect: async () => undefined,
      listConversations: async () => ({
        userConvs: [makeRawConversation(1)],
        hasMore: false,
      }),
    };
    (service as unknown as { clients: Map<string, unknown> }).clients.set(`${admin.id}:${account.id}`, client);

    try {
      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 0);
      const saved = await store.findConversationByExternalRef(admin.id, account.id, 'conv-1');
      assert.equal(saved?.buyerDisplayName, '已存买家');
      assert.equal(saved?.buyerAvatarUrl, 'https://img.example.test/avatar-1.png');
    } finally {
      await service.close();
    }
  });

  it('deduplicates concurrent first-page listConversations refreshes for the same account and limit', async () => {
    const { store, admin, account } = await createFixture();
    let imListCalls = 0;
    let userQueryCalls = 0;
    const mtop = {
      fetchChatUserInfo: async () => {
        userQueryCalls += 1;
        return { success: true, accountInvalid: false, buyerDisplayName: '买家A', buyerAvatarUrl: 'https://img.example.test/a.png' };
      },
    };
    const service = new XianyuImService(store, mtop as never, {} as never);
    const client = {
      connected: true,
      selfUserIds: ['seller-100'],
      connect: async () => undefined,
      disconnect: async () => undefined,
      listConversations: async () => {
        imListCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return { userConvs: [makeRawConversation(1)], hasMore: false };
      },
    };
    (service as unknown as { clients: Map<string, unknown> }).clients.set(`${admin.id}:${account.id}`, client);

    try {
      await Promise.all([
        service.listConversations(admin.id, account.id, undefined, 50),
        service.listConversations(admin.id, account.id, undefined, 50),
      ]);
      assert.equal(imListCalls, 1);
      assert.equal(userQueryCalls, 1);
    } finally {
      await service.close();
    }
  });

  it('clears verification_required after Cookie reauthorization (resetClient) even when browser verification is disabled', async () => {
    const { store, admin, account, credential } = await createFixture();
    await store.recordAccountRisk({
      adminId: admin.id,
      accountId: account.id,
      riskCode: 'ACCOUNT_VALIDATION_REQUIRED',
      source: USER_QUERY_API,
      recoveryRequest: createVerificationReadRequest(USER_QUERY_API, '4.0', { type: 0, sessionType: 1, sessionId: 'conv-1', isOwner: false }),
      expectedGeneration: credential.generation,
      occurredAt: new Date().toISOString(),
    });
    assert.equal((await store.getAccount(admin.id, account.id))?.status, 'verification_required');

    let recheckCalls = 0;
    let userQueryCalls = 0;
    const mtop = {
      createCredentialSession: (_adminId: string, _accountId: string, expected: Record<string, unknown>) => ({
        client: {
          recheckReadRequest: async () => {
            recheckCalls += 1;
            return { success: true, accountInvalid: false, response: { ret: ['SUCCESS::ok'] }, cookieHeader: 'unb=seller-100; _m_h5_tk=token2_456' };
          },
        },
        getCredential: () => expected,
      }),
      fetchChatUserInfo: async () => {
        userQueryCalls += 1;
        return { success: true, accountInvalid: false, buyerDisplayName: '恢复买家', buyerAvatarUrl: 'https://img.example.test/recovered.png' };
      },
    };
    // verificationBrowser is undefined (browser verification disabled).
    const service = new XianyuImService(store, mtop as never, {} as never, undefined, undefined, undefined);
    service.pauseChatUserInfoLookup(admin.id, account.id, credential.generation);

    try {
      // Simulate saving a refreshed Cookie and calling resetClient.
      await store.upsertCredential({
        adminId: admin.id,
        accountId: account.id,
        platform: 'xianyu',
        cookieHeader: 'unb=seller-100; _m_h5_tk=token2_456',
        accessToken: 'access-2',
        deviceId: 'device-1',
        metadata: {},
      });
      await service.resetClient(admin.id, account.id);
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const current = await store.getAccount(admin.id, account.id);
        if (recheckCalls >= 1 && current?.riskEpisode === undefined && current?.status !== 'verification_required') break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      assert.equal(recheckCalls, 1, 'should run HTTP-only recheck without requiring verificationBrowser');
      const recoveredAccount = await store.getAccount(admin.id, account.id);
      assert.notEqual(recoveredAccount?.status, 'verification_required');
      assert.equal(recoveredAccount?.riskEpisode, undefined);

      const client = {
        connected: true,
        selfUserIds: ['seller-100'],
        connect: async () => undefined,
        disconnect: async () => undefined,
        listConversations: async () => ({
          userConvs: [makeRawConversation(1), makeRawConversation(2)],
          hasMore: false,
        }),
      };
      (service as unknown as { clients: Map<string, unknown> }).clients.set(`${admin.id}:${account.id}`, client);
      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 2, 'should resume user.query after recovery');
    } finally {
      await service.close();
    }
  });

  it('skips only the current run on transient cold-probe failure without permanently pausing healthy accounts', async () => {
    const { store, admin, account } = await createFixture();
    let userQueryCalls = 0;
    let shouldFailFirst = true;
    const mtop = {
      fetchChatUserInfo: async () => {
        userQueryCalls += 1;
        if (shouldFailFirst) {
          shouldFailFirst = false;
          throw new Error('transient network error');
        }
        return { success: true, accountInvalid: false, buyerDisplayName: '恢复成功买家', buyerAvatarUrl: 'https://img.example.test/ok.png' };
      },
    };
    const service = new XianyuImService(store, mtop as never, {} as never);
    const client = {
      connected: true,
      selfUserIds: ['seller-100'],
      connect: async () => undefined,
      disconnect: async () => undefined,
      listConversations: async () => ({
        userConvs: [makeRawConversation(1), makeRawConversation(2), makeRawConversation(3)],
        hasMore: false,
      }),
    };
    (service as unknown as { clients: Map<string, unknown> }).clients.set(`${admin.id}:${account.id}`, client);

    try {
      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 1, 'should stop remaining batch on transient cold-probe failure');

      await service.listConversations(admin.id, account.id);
      assert.equal(userQueryCalls, 4, 'healthy account should recover and enrich all 3 rows on next run');
      const saved = await store.findConversationByExternalRef(admin.id, account.id, 'conv-1');
      assert.equal(saved?.buyerDisplayName, '恢复成功买家');
    } finally {
      await service.close();
    }
  });
});
