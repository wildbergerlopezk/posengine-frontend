import { Module } from '@nestjs/common';
import { ProductService } from './product.service';
import { ProductCatalogService } from './product-catalog.service';
import { ProductController } from './product.controller';
import { StockMovementModule } from '../stock-movement/stock-movement.module';
import { UploadModule } from '../upload/upload.module';

@Module({
  imports: [StockMovementModule, UploadModule],
  controllers: [ProductController],
  providers: [ProductService, ProductCatalogService],
  exports: [ProductService, ProductCatalogService],
})
export class ProductModule {}
