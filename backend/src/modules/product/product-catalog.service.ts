import { Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { ProductFilterDto } from './dto/product-filter.dto'
import { ProductSearchDto } from './dto/product-search.dto'
import { Prisma } from '../../generated/prisma/client'

@Injectable()
export class ProductCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(tenantId: string, query: ProductFilterDto) {
    const { search, categoryId, subcategoryId, isActive, lowStock, stockStatus, limit, skip, page } = query

    const lowStockFilter = lowStock || stockStatus === 'LOW'
    const normalStockFilter = stockStatus === 'NORMAL'

    const where: Prisma.ProductWhereInput = {
      tenantId,
      ...(isActive !== undefined && { isActive }),
      ...(categoryId && { categoryId }),
      ...(subcategoryId && { subcategoryId }),
      ...(lowStockFilter && { stock: { lte: this.prisma.product.fields.stockMinimum } }),
      ...(normalStockFilter && { stock: { gt: this.prisma.product.fields.stockMinimum } }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { sku: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { barcode: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { description: { contains: search, mode: Prisma.QueryMode.insensitive } },
        ],
      }),
    }

    const orderBy: Prisma.ProductOrderByWithRelationInput[] = [
      { createdAt: 'desc' },
      { id: 'desc' },
    ]
    const include = {
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
      supplier: { select: { id: true, name: true } },
    }
    const useDeferredJoin =
      skip >= 100 &&
      !search &&
      !categoryId &&
      !subcategoryId &&
      !lowStockFilter &&
      !normalStockFilter

    if (useDeferredJoin) {
      const [idRows, total] = await Promise.all([
        this.prisma.product.findMany({
          where,
          select: { id: true },
          orderBy,
          take: limit,
          skip,
        }),
        this.prisma.product.count({ where }),
      ])

      if (idRows.length === 0) {
        return { items: [], total, page, limit }
      }

      const ids = idRows.map((row) => row.id)
      const fetched = await this.prisma.product.findMany({
        where: { tenantId, id: { in: ids } },
        include,
      })
      const orderIndex = new Map(ids.map((id, idx) => [id, idx]))
      fetched.sort((a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0))

      return { items: fetched, total, page, limit }
    }

    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include,
        orderBy,
        take: limit,
        skip,
      }),
      this.prisma.product.count({ where }),
    ])

    return { items, total, page, limit }
  }

  async searchForSelector(tenantId: string, query: ProductSearchDto) {
    const { search, isActive, limit } = query
    const where: Prisma.ProductWhereInput = {
      tenantId,
      ...(isActive !== undefined && { isActive }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { sku: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { barcode: { contains: search, mode: Prisma.QueryMode.insensitive } },
          { description: { contains: search, mode: Prisma.QueryMode.insensitive } },
        ],
      }),
    }

    const results = await this.prisma.product.findMany({
      where,
      select: {
        id: true,
        name: true,
        description: true,
        barcode: true,
        sku: true,
        imageUrl: true,
        price: true,
        wholesalePrice: true,
        cost: true,
        stock: true,
        unitType: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    })

    return {
      items: results.slice(0, limit),
      hasMore: results.length > limit,
    }
  }

  async getStockSummary(tenantId: string) {
    const tenantFilter: Prisma.ProductWhereInput = { tenantId }

    const [total, lowStock, normalStock] = await Promise.all([
      this.prisma.product.count({ where: tenantFilter }),
      this.prisma.product.count({
        where: { ...tenantFilter, stock: { lte: this.prisma.product.fields.stockMinimum } },
      }),
      this.prisma.product.count({
        where: { ...tenantFilter, stock: { gt: this.prisma.product.fields.stockMinimum } },
      }),
    ])

    return { total, lowStock, normalStock }
  }

  async getPriceHistory(productId: string, tenantId: string, page = 1, limit = 10) {
    const existing = await this.prisma.product.findFirst({
      where: { id: productId, tenantId },
      select: { id: true },
    })
    if (!existing) {
      throw new NotFoundException(`Producto con id "${productId}" no encontrado`)
    }

    const skip = (page - 1) * limit
    const where: Prisma.PurchaseItemWhereInput = {
      productId,
      purchase: { tenantId, status: 'RECEIVED' },
    }

    const [items, total] = await Promise.all([
      this.prisma.purchaseItem.findMany({
        where,
        include: {
          purchase: {
            select: {
              invoiceNumber: true,
              purchaseDate: true,
              supplier: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { purchase: { purchaseDate: 'desc' } },
        take: limit,
        skip,
      }),
      this.prisma.purchaseItem.count({ where }),
    ])

    return {
      items: items.map((item) => ({
        date: item.purchase.purchaseDate,
        invoiceNumber: item.purchase.invoiceNumber,
        supplier: item.purchase.supplier,
        quantity: item.quantity,
        unitCost: item.unitCost,
      })),
      total,
      page,
      limit,
    }
  }
}
