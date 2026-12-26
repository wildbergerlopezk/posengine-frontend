import { BadRequestException, ConflictException } from '@nestjs/common'
import { executeIdempotentTransaction, hashIdempotencyRequest } from './idempotency'

describe('executeIdempotentTransaction', () => {
  it('replays immediately when an existing completed idempotency record is found', async () => {
    const payload = { amount: 100 }
    const prisma: any = {
      idempotencyRecord: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'idem-1',
          requestHash: hashIdempotencyRequest(payload),
          resourceType: 'SALE',
          resourceIds: ['sale-1'],
        }),
      },
      $transaction: jest.fn(),
    }

    const result = await executeIdempotentTransaction({
      prisma,
      tenantId: 't1',
      operation: 'SALE_CREATE',
      resourceType: 'SALE',
      key: 'key-1',
      payload,
      loadReplay: async (_client, claim) => ({ id: claim.resourceIds[0], replayed: true }),
      runTransaction: jest.fn(),
    })

    expect(result).toEqual({ id: 'sale-1', replayed: true })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('recovers a concurrent winner if beforeTransaction validation fails', async () => {
    const payload = { invoiceNumber: '001-001-0000001' }
    const prisma: any = {
      idempotencyRecord: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'idem-2',
            requestHash: hashIdempotencyRequest(payload),
            resourceType: 'PURCHASE',
            resourceIds: ['pur-1'],
          }),
      },
      $transaction: jest.fn(),
    }

    const result = await executeIdempotentTransaction({
      prisma,
      tenantId: 't1',
      operation: 'PURCHASE_CREATE',
      resourceType: 'PURCHASE',
      key: 'key-2',
      payload,
      beforeTransaction: async () => {
        throw new ConflictException('Invoice already exists')
      },
      loadReplay: async (_client, claim) => ({ id: claim.resourceIds[0], recovered: true }),
      runTransaction: jest.fn(),
    })

    expect(result).toEqual({ id: 'pur-1', recovered: true })
  })

  it('claims, runs, and completes idempotency inside transaction for fresh keys', async () => {
    const payload = { total: 500 }
    const tx: any = {
      idempotencyRecord: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ id: 'idem-3' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    }
    const prisma: any = {
      idempotencyRecord: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    }

    const result = await executeIdempotentTransaction({
      prisma,
      tenantId: 't1',
      operation: 'OP_CREATE',
      resourceType: 'ITEM',
      key: 'key-3',
      payload,
      loadReplay: jest.fn(),
      runTransaction: async () => ({ result: { id: 'item-1' }, resourceIds: ['item-1'] }),
    })

    expect(result).toEqual({ id: 'item-1' })
    expect(tx.idempotencyRecord.updateMany).toHaveBeenCalledWith({
      where: { id: 'idem-3', tenantId: 't1', resourceType: null },
      data: { resourceType: 'ITEM', resourceIds: ['item-1'] },
    })
  })

  it('rejects malformed idempotency keys', async () => {
    const prisma: any = { idempotencyRecord: { findUnique: jest.fn() }, $transaction: jest.fn() }
    await expect(
      executeIdempotentTransaction({
        prisma,
        tenantId: 't1',
        operation: 'OP',
        resourceType: 'ITEM',
        key: 'bad key with spaces',
        payload: {},
        loadReplay: jest.fn(),
        runTransaction: jest.fn(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException)
  })
})
