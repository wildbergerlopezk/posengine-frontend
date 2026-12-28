import { Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { Prisma } from '../../generated/prisma/client'
import { ProductRequestStatus } from '../../generated/prisma/enums'
import { CreateProductRequestDto } from './dto/create-product-request.dto'
import { UpdateProductRequestDto } from './dto/update-product-request.dto'
import { ProductRequestFilterDto } from './dto/product-request-filter.dto'

export function normalizeProductRequestName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

function mergeNotes(existing: string | null | undefined, incoming: string | undefined): string | null {
  const cleanIncoming = incoming?.trim()
  if (!cleanIncoming) return existing ?? null
  const cleanExisting = existing?.trim()
  if (!cleanExisting) return cleanIncoming.slice(0, 500)
  if (cleanExisting.toLowerCase().includes(cleanIncoming.toLowerCase())) {
    return cleanExisting.slice(0, 500)
  }
  return `${cleanExisting} · ${cleanIncoming}`.slice(0, 500)
}

@Injectable()
export class ProductRequestService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(tenantId: string, query: ProductRequestFilterDto) {
    const page = query.page ?? 1
    const limit = query.limit ?? 20
    const skip = (page - 1) * limit
    const statusFilter = query.status && query.status !== 'ALL' ? query.status : undefined
    const search = query.search?.trim()

    const where: Prisma.ProductRequestWhereInput = {
      tenantId,
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: Prisma.QueryMode.insensitive } },
              { notes: { contains: search, mode: Prisma.QueryMode.insensitive } },
            ],
          }
        : {}),
    }

    const [items, total, grouped] = await Promise.all([
      this.prisma.productRequest.findMany({
        where,
        orderBy: [{ requestCount: 'desc' }, { lastRequestedAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: {
          createdByUser: { select: { id: true, name: true } },
        },
      }),
      this.prisma.productRequest.count({ where }),
      this.prisma.productRequest.groupBy({
        by: ['status'],
        where: { tenantId },
        _count: { _all: true },
      }),
    ])

    const counts = {
      pending: 0,
      purchased: 0,
      dismissed: 0,
    }
    for (const row of grouped) {
      if (row.status === ProductRequestStatus.PENDING) counts.pending = row._count._all
      if (row.status === ProductRequestStatus.PURCHASED) counts.purchased = row._count._all
      if (row.status === ProductRequestStatus.DISMISSED) counts.dismissed = row._count._all
    }

    return { items, total, page, limit, counts }
  }

  async create(tenantId: string, userId: string | null, dto: CreateProductRequestDto) {
    const cleanName = dto.name.trim()
    const normalizedName = normalizeProductRequestName(cleanName)
    const now = new Date()

    const existing = await this.prisma.productRequest.findFirst({
      where: {
        tenantId,
        normalizedName,
        status: ProductRequestStatus.PENDING,
      },
      select: { id: true, notes: true },
    })

    if (existing) {
      const updated = await this.prisma.productRequest.update({
        where: { id: existing.id },
        data: {
          requestCount: { increment: 1 },
          lastRequestedAt: now,
          ...(dto.notes?.trim() ? { notes: mergeNotes(existing.notes, dto.notes) } : {}),
        },
        include: {
          createdByUser: { select: { id: true, name: true } },
        },
      })
      return { ...updated, merged: true }
    }

    const created = await this.prisma.productRequest.create({
      data: {
        tenantId,
        name: cleanName,
        normalizedName,
        notes: dto.notes?.trim() || null,
        requestCount: 1,
        status: ProductRequestStatus.PENDING,
        lastRequestedAt: now,
        createdByUserId: userId,
      },
      include: {
        createdByUser: { select: { id: true, name: true } },
      },
    })
    return { ...created, merged: false }
  }

  async increment(id: string, tenantId: string) {
    const existing = await this.prisma.productRequest.findFirst({
      where: { id, tenantId },
      select: { id: true },
    })
    if (!existing) {
      throw new NotFoundException(`Solicitud de producto con id "${id}" no encontrada`)
    }

    return this.prisma.productRequest.update({
      where: { id: existing.id },
      data: {
        requestCount: { increment: 1 },
        lastRequestedAt: new Date(),
      },
      include: {
        createdByUser: { select: { id: true, name: true } },
      },
    })
  }

  async update(id: string, tenantId: string, dto: UpdateProductRequestDto) {
    const existing = await this.prisma.productRequest.findFirst({
      where: { id, tenantId },
      select: { id: true },
    })
    if (!existing) {
      throw new NotFoundException(`Solicitud de producto con id "${id}" no encontrada`)
    }

    const data: Prisma.ProductRequestUpdateInput = {}
    if (dto.name !== undefined) {
      const cleanName = dto.name.trim()
      data.name = cleanName
      data.normalizedName = normalizeProductRequestName(cleanName)
    }
    if (dto.notes !== undefined) {
      data.notes = dto.notes.trim() || null
    }
    if (dto.status !== undefined) {
      data.status = dto.status
    }

    return this.prisma.productRequest.update({
      where: { id: existing.id },
      data,
      include: {
        createdByUser: { select: { id: true, name: true } },
      },
    })
  }

  async remove(id: string, tenantId: string) {
    const existing = await this.prisma.productRequest.findFirst({
      where: { id, tenantId },
      select: { id: true },
    })
    if (!existing) {
      throw new NotFoundException(`Solicitud de producto con id "${id}" no encontrada`)
    }

    await this.prisma.productRequest.delete({
      where: { id: existing.id },
    })

    return { deleted: true, id: existing.id }
  }
}
