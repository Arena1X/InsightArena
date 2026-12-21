import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per (user, type, channel) notification preferences, plus a flag on
 * notifications for rows kept only for email delivery because the user turned
 * the in-app channel off for that type.
 */
export class CreateNotificationChannelPreferences1788300000000 implements MigrationInterface {
  name = 'CreateNotificationChannelPreferences1788300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "notification_channel_preferences" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "userId" uuid NOT NULL,
        "type" varchar NOT NULL,
        "channel" varchar NOT NULL,
        "enabled" boolean NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_notification_channel_preferences_user_type_channel"
        ON "notification_channel_preferences" ("userId", "type", "channel")
    `);
    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN "in_app" boolean NOT NULL DEFAULT true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Email-only rows would otherwise surface in users' in-app lists.
    await queryRunner.query(
      `DELETE FROM "notifications" WHERE "in_app" = false`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "in_app"`,
    );
    await queryRunner.query(`DROP TABLE "notification_channel_preferences"`);
  }
}
