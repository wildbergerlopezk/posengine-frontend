import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  InternalServerErrorException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductFilterDto } from './dto/product-filter.dto';
import { ProductSearchDto } from './dto/product-search.dto';
import { Prisma } from '../../generated/prisma/client';
import { StockMovementService } from '../stock-movement/stock-movement.service';
import { StockMovementType, UnitType } from '../../generated/prisma/enums';
import { UploadService } from '../upload/upload.service';
import { ProductCatalogService } from './product-catalog.service';

@Injectable()
export class ProductService {
  private readonly catalogService: ProductCatalogService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stockMovementService: StockMovementService,
    @Optional() private readonly uploadService?: UploadService,
    @Optional() catalogService?: ProductCatalogService,
  ) {
    this.catalogService = catalogService ?? new ProductCatalogService(prisma);
  }

  private getUploads() {
    if (!this.uploadService) {
      throw new InternalServerErrorException('El almacenamiento de archivos no está disponible')
    }
    return this.uploadService
  }

  // ── Validación de cantidad según unitType ────────────────────────────────
  // Se exporta como método público para que SaleService y PurchaseService
  // puedan reutilizarlo sin duplicar lógica
  validateQuantity(quantity: number, unitType: UnitType, productName: string) {
    this.validateQuantityForUnit(quantity, unitType, productName, 'La cantidad', false)
  }

  validateStockQuantity(
    quantity: number,
    unitType: UnitType,
    productName: string,
    fieldLabel: string,
  ) {
    this.validateQuantityForUnit(quantity, unitType, productName, fieldLabel, true)
  }

  private validateQuantityForUnit(
    quantity: number,
    unitType: UnitType,
    productName: string,
    fieldLabel: string,
    allowZero: boolean,
  ) {
    if (!Number.isFinite(quantity)) {
      throw new BadRequestException(
        `${fieldLabel} de "${productName}" debe ser un número válido`,
      )
    }

    if (quantity < 0 || (!allowZero && quantity === 0)) {
      const suffix = allowZero ? 'no puede ser negativo' : 'debe ser mayor a 0'
      throw new BadRequestException(`${fieldLabel} de "${productName}" ${suffix}`)
    }

    if (unitType === UnitType.UNIT && !Number.isInteger(quantity)) {
      throw new BadRequestException(
        `"${productName}" usa unidades. ${fieldLabel} no permite decimales (recibido: ${quantity})`,
      )
    }
  }

  // ── SKU generator ────────────────────────────────────────────────────────
  private async generateSku(
    tenantId: string,
    categoryId: string,
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const category = await tx.category.findUnique({
      where: { id: categoryId },
      select: { name: true },
    });

    const rawPrefix = (category?.name ?? 'PRD')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z]/g, '')
      .slice(0, 3)
      .toUpperCase();
    const prefix = rawPrefix || 'PRD';

    // Namespace 2 isolates product SKU generation from CashSessionService (namespace 1).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(2, hashtext(${tenantId}))`;

    const rows = await tx.$queryRaw<Array<{ max_seq: string | number | bigint | null }>>`
      SELECT COALESCE(MAX(CAST(substring("sku" FROM '-([0-9]{1,9})$') AS BIGINT)), 0) AS max_seq
      FROM "products"
      WHERE "tenantId" = ${tenantId}
        AND "sku" ~ '-[0-9]{1,9}$'
    `;
    let nextSeq = Number(rows[0]?.max_seq ?? 0) + 1;
    let candidate = `${prefix}-${String(nextSeq).padStart(5, '0')}`;
    while (
      await tx.product.findFirst({
        where: { tenantId, sku: candidate },
        select: { id: true },
      })
    ) {
      nextSeq += 1;
      candidate = `${prefix}-${String(nextSeq).padStart(5, '0')}`;
    }

    return candidate;
  }

  // ── Create ───────────────────────────────────────────────────────────────
  async create(tenantId: string, dto: CreateProductDto) {
    if (dto.imageUrl) await this.getUploads().assertOwnedAssetIfManaged(tenantId, dto.imageUrl)

    // Validar stock inicial según unitType
    const unitType = dto.unitType ?? UnitType.UNIT
    const initialStock = dto.stock ?? 0
    const stockMinimum = dto.stockMinimum ?? 0
    this.validateStockQuantity(initialStock, unitType, dto.name, 'El stock inicial')
    this.validateStockQuantity(stockMinimum, unitType, dto.name, 'El stock mínimo')

    return this.prisma.$transaction(async (tx) => {
      // Validate category
      const category = await tx.category.findFirst({
        where: { id: dto.categoryId, tenantId },
      });
      if (!category) {
        throw new NotFoundException(`Categoría con id "${dto.categoryId}" no encontrada`);
      }

      // Validate subcategory
      if (dto.subcategoryId) {
        const subcategory = await tx.subcategory.findFirst({
          where: { id: dto.subcategoryId, categoryId: dto.categoryId, tenantId },
        });
        if (!subcategory) {
          throw new NotFoundException(`Subcategoría con id "${dto.subcategoryId}" no encontrada`);
        }
      }

      // Validate supplier
      if (dto.supplierId) {
        const supplier = await tx.supplier.findFirst({
          where: { id: dto.supplierId, tenantId },
        });
        if (!supplier) {
          throw new NotFoundException(`Proveedor con id "${dto.supplierId}" no encontrado`);
        }
      }

      // Unique checks
      const nameConflict = await tx.product.findFirst({
        where: { name: dto.name, tenantId },
      });
      if (nameConflict) {
        throw new ConflictException(`Ya existe un producto con el nombre "${dto.name}"`);
      }

      if (dto.barcode) {
        const barcodeConflict = await tx.product.findFirst({
          where: { barcode: dto.barcode, tenantId },
        });
        if (barcodeConflict) {
          throw new ConflictException(`Ya existe un producto con el código de barras "${dto.barcode}"`);
        }
      }

      const sku = dto.sku ?? (await this.generateSku(tenantId, dto.categoryId, tx));

      if (dto.sku) {
        const skuConflict = await tx.product.findFirst({
          where: { sku, tenantId },
        });
        if (skuConflict) {
          throw new ConflictException(`Ya existe un producto con el SKU "${sku}"`);
        }
      }

      // Create product
      const product = await tx.product.create({
        data: {
          tenantId,
          categoryId: dto.categoryId,
          subcategoryId: dto.subcategoryId,
          supplierId: dto.supplierId,
          name: dto.name,
          description: dto.description,
          sku,
          barcode: dto.barcode,
          imageUrl: dto.imageUrl,
          price: dto.price,
          wholesalePrice: dto.wholesalePrice ?? 0,
          cost: dto.cost ?? 0,
          stock: initialStock,
          unitType,
          stockMinimum,
          isActive: dto.isActive ?? true,
        },
      });

      await this.stockMovementService.registerInitial(tenantId, product.id, initialStock, tx);

      return tx.product.findUnique({
        where: { id: product.id },
        include: {
          category: { select: { id: true, name: true } },
          subcategory: { select: { id: true, name: true } },
          supplier: { select: { id: true, name: true } },
        },
      });
    });
  }

  // ── Catalog queries (delegated to ProductCatalogService) ─────────────────
  findAll(tenantId: string, query: ProductFilterDto) {
    return this.catalogService.findAll(tenantId, query);
  }

  searchForSelector(tenantId: string, query: ProductSearchDto) {
    return this.catalogService.searchForSelector(tenantId, query);
  }

  getStockSummary(tenantId: string) {
    return this.catalogService.getStockSummary(tenantId);
  }

  // ── FindOne ──────────────────────────────────────────────────────────────
  async findOne(id: string, tenantId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, tenantId },
      include: {
        category: { select: { id: true, name: true } },
        subcategory: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
      },
    });

    if (!product) {
      throw new NotFoundException(`Producto con id "${id}" no encontrado`);
    }

    return product;
  }

  // ── FindByBarcode ────────────────────────────────────────────────────────
  async findByBarcode(barcode: string, tenantId: string) {
    const product = await this.prisma.product.findFirst({
      where: { barcode, tenantId, isActive: true },
      include: {
        category: { select: { id: true, name: true } },
        subcategory: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
      },
    });

    if (!product) {
      throw new NotFoundException(`Producto con código de barras "${barcode}" no encontrado`);
    }

    return product;
  }

  // ── GetPriceHistory ──────────────────────────────────────────────────────
  getPriceHistory(productId: string, tenantId: string, page = 1, limit = 10) {
    return this.catalogService.getPriceHistory(productId, tenantId, page, limit);
  }

  // ── Update ───────────────────────────────────────────────────────────────
  async update(
    id: string,
    tenantId: string,
    dto: UpdateProductDto,
    stockNotes?: string,
  ) {
    const { updatedProduct, replacedImageUrl } = await this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "products" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE
      `
      if (lockedRows.length !== 1) {
        throw new NotFoundException(`Producto con id "${id}" no encontrado`)
      }

      const current = await tx.product.findFirst({ where: { id, tenantId } })
      if (!current) {
        throw new NotFoundException(`Producto con id "${id}" no encontrado`)
      }

      // ── UNIQUE VALIDATIONS ────────────────────────────────────────────────
      if (dto.name) {
        const conflict = await tx.product.findFirst({
          where: { name: dto.name, tenantId, NOT: { id } },
        })
        if (conflict) {
          throw new ConflictException(`Ya existe otro producto con el nombre "${dto.name}"`)
        }
      }

      if (dto.barcode) {
        const conflict = await tx.product.findFirst({
          where: { barcode: dto.barcode, tenantId, NOT: { id } },
        })
        if (conflict) {
          throw new ConflictException(`Ya existe otro producto con el código de barras "${dto.barcode}"`)
        }
      }

      if (dto.sku) {
        const conflict = await tx.product.findFirst({
          where: { sku: dto.sku, tenantId, NOT: { id } },
        })
        if (conflict) {
          throw new ConflictException(`Ya existe otro producto con el SKU "${dto.sku}"`)
        }
      }

      if (dto.supplierId) {
        const supplier = await tx.supplier.findFirst({
          where: { id: dto.supplierId, tenantId },
        })
        if (!supplier) {
          throw new NotFoundException(`Proveedor con id "${dto.supplierId}" no encontrado`)
        }
      }

      const effectiveCategoryId = dto.categoryId ?? current.categoryId

      if (dto.categoryId) {
        const category = await tx.category.findFirst({
          where: { id: dto.categoryId, tenantId },
          select: { id: true },
        })
        if (!category) {
          throw new NotFoundException(`Categoría con id "${dto.categoryId}" no encontrada`)
        }
      }

      if (dto.subcategoryId) {
        const subcategory = await tx.subcategory.findFirst({
          where: {
            id: dto.subcategoryId,
            categoryId: effectiveCategoryId,
            tenantId,
          },
          select: { id: true },
        })
        if (!subcategory) {
          throw new NotFoundException(`Subcategoría con id "${dto.subcategoryId}" no encontrada`)
        }
      }

      // ── VALIDACIÓN STOCK ──────────────────────────────────────────────────
      const effectiveUnitType = dto.unitType ?? current.unitType
      const effectiveName = dto.name ?? current.name
      const effectiveStock = dto.stock ?? Number(current.stock)
      const effectiveStockMinimum = dto.stockMinimum ?? Number(current.stockMinimum)

      this.validateStockQuantity(effectiveStock, effectiveUnitType, effectiveName, 'El stock')
      this.validateStockQuantity(
        effectiveStockMinimum,
        effectiveUnitType,
        effectiveName,
        'El stock mínimo',
      )

      if (dto.imageUrl && dto.imageUrl !== current.imageUrl) {
        await this.getUploads().assertOwnedAssetIfManaged(tenantId, dto.imageUrl)
      }
      const nextReplacedImageUrl = dto.imageUrl && current.imageUrl && dto.imageUrl !== current.imageUrl
        ? current.imageUrl
        : null

      // Never write stock directly; all stock mutations must go through StockMovementService.
      const { stock: requestedStock, ...restDto } = dto

      // Apply metadata (including unitType) before registerManual so unitType validation sees the new type.
      await tx.product.update({
        where: { id },
        data: {
          ...(restDto.categoryId && { categoryId: restDto.categoryId }),
          ...(restDto.subcategoryId !== undefined && {
            subcategoryId: restDto.subcategoryId,
          }),
          supplierId: restDto.supplierId !== undefined ? restDto.supplierId : undefined,
          ...(restDto.name && { name: restDto.name }),
          ...(restDto.description !== undefined && {
            description: restDto.description,
          }),
          ...(restDto.sku && { sku: restDto.sku }),
          ...(restDto.barcode !== undefined && { barcode: restDto.barcode }),
          ...(restDto.imageUrl !== undefined && { imageUrl: restDto.imageUrl }),
          ...(restDto.price !== undefined && { price: restDto.price }),
          ...(restDto.wholesalePrice !== undefined && { wholesalePrice: restDto.wholesalePrice }),
          ...(restDto.cost !== undefined && { cost: restDto.cost }),
          ...(restDto.unitType !== undefined && { unitType: restDto.unitType }),
          ...(restDto.stockMinimum !== undefined && {
            stockMinimum: restDto.stockMinimum,
          }),
          ...(restDto.isActive !== undefined && { isActive: restDto.isActive }),
        },
      })

      if (requestedStock !== undefined && requestedStock !== Number(current.stock)) {
        const delta = requestedStock - Number(current.stock)
        await this.stockMovementService.registerManual(
          tenantId,
          {
            productId: id,
            type: StockMovementType.MANUAL,
            quantity: delta,
            notes: stockNotes?.trim() || 'Ajuste manual desde edición de producto',
          },
          tx,
        )
      }

      const finalProduct = await tx.product.findUnique({
        where: { id },
        include: {
          category: { select: { id: true, name: true } },
          subcategory: { select: { id: true, name: true } },
          supplier: { select: { id: true, name: true } },
        },
      })

      return { updatedProduct: finalProduct, replacedImageUrl: nextReplacedImageUrl }
    })

    if (replacedImageUrl) {
      await this.getUploads().deleteOwnedAssetByUrl(tenantId, replacedImageUrl)
    }

    return updatedProduct
  }

  // ── Deactivate ───────────────────────────────────────────────────────────
  async deactivate(id: string, tenantId: string) {
    await this.findOne(id, tenantId);

    return this.prisma.product.update({
      where: { id },
      data: { isActive: false },
      select: { id: true, name: true, isActive: true },
    });
  }

  // ── Activate ─────────────────────────────────────────────────────────────
  async activate(id: string, tenantId: string) {
    await this.findOne(id, tenantId);

    return this.prisma.product.update({
      where: { id },
      data: { isActive: true },
      select: { id: true, name: true, isActive: true },
    });
  }

  // ── Remove (soft delete) ─────────────────────────────────────────────────
  async remove(id: string, tenantId: string) {
    await this.findOne(id, tenantId);

    await this.prisma.product.update({
      where: { id },
      data: { isActive: false },
    });

    return { message: 'Producto eliminado correctamente' };
  }
}
