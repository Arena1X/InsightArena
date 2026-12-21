import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Scopes predictions."clientIdempotencyKey" per user and market instead of
 * globally, so two users sending the same key can never collide. One prediction
 * per (user, market) is still enforced by UQ_prediction_user_market.
 *
 * No earlier migration creates the column, so it is added here when missing.
 */
export class ScopePredictionIdempotencyKey1788300200000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "predictions" ADD COLUMN IF NOT EXISTS "clientIdempotencyKey" uuid`,
    );
    // Rows that predate the column get their own id as a unique placeholder.
    await queryRunner.query(
      `UPDATE "predictions" SET "clientIdempotencyKey" = "id" WHERE "clientIdempotencyKey" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" ALTER COLUMN "clientIdempotencyKey" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" DROP CONSTRAINT IF EXISTS "UQ_prediction_client_idempotency_key"`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_prediction_client_idempotency_key" ON "predictions" ("clientIdempotencyKey")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The column is kept: it may have existed before this migration, and the
    // global unique constraint cannot be restored once keys repeat across users.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_prediction_client_idempotency_key"`,
    );
  }
}
