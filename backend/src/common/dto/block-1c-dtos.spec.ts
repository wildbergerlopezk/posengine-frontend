import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { CustomerPaymentFilterDto } from '../../modules/customer-payment/dto/customer-payment-filter.dto'
import { InternalReceiptFilterDto } from '../../modules/internal-receipts/dto/internal-receipt-filter.dto'
import { CustomerFilterDto } from '../../modules/customer/dto/customer-filter.dto'
import { ProductPriceHistoryQueryDto } from '../../modules/product/dto/product-price-history-query.dto'
import { CashSessionHistoryQueryDto } from '../../modules/cash-session/dto/cash-session-history-query.dto'

describe('Block 1C filter and query DTO validation', () => {
  it('parses CustomerPaymentFilterDto booleans accurately and caps limit', async () => {
    const valid = plainToInstance(CustomerPaymentFilterDto, { isVoided: 'false', limit: '50' })
    expect(valid.isVoided).toBe(false)
    expect(await validate(valid)).toHaveLength(0)

    const tooMany = plainToInstance(CustomerPaymentFilterDto, { limit: '101' })
    expect((await validate(tooMany)).length).toBeGreaterThan(0)
  })

  it('parses InternalReceiptFilterDto booleans accurately and validates page/limit bounds', async () => {
    const valid = plainToInstance(InternalReceiptFilterDto, { voided: 'false', page: '2', limit: '20' })
    expect(valid.voided).toBe(false)
    expect(await validate(valid)).toHaveLength(0)

    const badLimit = plainToInstance(InternalReceiptFilterDto, { limit: '101' })
    expect((await validate(badLimit)).length).toBeGreaterThan(0)

    const badPage = plainToInstance(InternalReceiptFilterDto, { page: '0' })
    expect((await validate(badPage)).length).toBeGreaterThan(0)
  })

  it('allows CustomerFilterDto page > 100 while keeping limit <= 100', async () => {
    const deepPage = plainToInstance(CustomerFilterDto, { page: '250', limit: '15' })
    expect(await validate(deepPage)).toHaveLength(0)

    const badLimit = plainToInstance(CustomerFilterDto, { limit: '101' })
    expect((await validate(badLimit)).length).toBeGreaterThan(0)
  })

  it('validates ProductPriceHistoryQueryDto page and limit', async () => {
    expect((await validate(plainToInstance(ProductPriceHistoryQueryDto, { page: 'abc' }))).length).toBeGreaterThan(0)
    expect((await validate(plainToInstance(ProductPriceHistoryQueryDto, { limit: '101' }))).length).toBeGreaterThan(0)
    expect(await validate(plainToInstance(ProductPriceHistoryQueryDto, { page: '2', limit: '20' }))).toHaveLength(0)
  })

  it('validates CashSessionHistoryQueryDto year and month', async () => {
    expect((await validate(plainToInstance(CashSessionHistoryQueryDto, { year: 'abc', month: '12' }))).length).toBeGreaterThan(0)
    expect((await validate(plainToInstance(CashSessionHistoryQueryDto, { year: '2026', month: '13' }))).length).toBeGreaterThan(0)
    expect((await validate(plainToInstance(CashSessionHistoryQueryDto, { year: '2026', month: '0' }))).length).toBeGreaterThan(0)
    expect(await validate(plainToInstance(CashSessionHistoryQueryDto, { year: '2026', month: '12' }))).toHaveLength(0)
  })
})
