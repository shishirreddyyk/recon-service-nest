import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsISO4217CurrencyCode,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Request validation at the edge.
 *
 * The engine assumes integer minor units and ISO dates; the DTO is what makes
 * that assumption safe. A float amount is rejected here rather than quietly
 * truncated three layers down.
 */
export class TransactionDto {
  @IsString()
  @MaxLength(64)
  id: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'tradeDate must be YYYY-MM-DD' })
  tradeDate: string;

  @IsString()
  @MaxLength(64)
  account: string;

  @IsISO4217CurrencyCode({ message: 'currency must be a valid ISO 4217 code' })
  currency: string;

  @IsInt({ message: 'amountMinor must be an integer in minor units, never a float' })
  amountMinor: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  reference?: string;
}

export class ReconcileRequestDto {
  @IsArray()
  // Bounded so one request cannot pin the event loop for a minute. A real
  // deployment streams a day's file; this endpoint is for batches.
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => TransactionDto)
  left: TransactionDto[];

  @IsArray()
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => TransactionDto)
  right: TransactionDto[];
}
