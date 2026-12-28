import { Module } from '@nestjs/common';
import { ProductService } from './product.service';
import { ProductCatalogService } from './product-catalog.service';
import { ProductController } from './product.controller';
import { ProductRequestService } from './product-request.service';
import { ProductRequestController } from './product-request.controller';
import { StockMovementModule } from '../stock-movement/stock-movement.module';
import { UploadModule } from '../upload/upload.module';

@Module({
  imports: [StockMovementModule, UploadModule],
  controllers: [ProductController, ProductRequestController],
  providers: [ProductService, ProductCatalogService, ProductRequestService],
  exports: [ProductService, ProductCatalogService, ProductRequestService],
})
export class ProductModule {}
