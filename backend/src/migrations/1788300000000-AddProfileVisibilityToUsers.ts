import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-field profile privacy choices. Only overrides are stored; an empty
 * object means every field uses its documented default visibility.
 */
export class AddProfileVisibilityToUsers1788300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "profile_visibility" jsonb NOT NULL DEFAULT '{}'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users" DROP COLUMN IF EXISTS "profile_visibility"
    `);
  }
}
