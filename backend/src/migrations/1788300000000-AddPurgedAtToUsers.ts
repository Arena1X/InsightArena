import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPurgedAtToUsers1788300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "purged_at" TIMESTAMP`,
    );
    // Accounts deleted before the grace period existed were purged immediately.
    await queryRunner.query(
      `UPDATE "users" SET "purged_at" = "deleted_at" WHERE "deleted_at" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "purged_at"`);
  }
}
