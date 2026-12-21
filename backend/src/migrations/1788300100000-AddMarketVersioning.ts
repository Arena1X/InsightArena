import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Adds the updated_at/version pair the market detail ETag is derived from. */
export class AddMarketVersioning1788300100000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumns('markets', [
      new TableColumn({
        name: 'updated_at',
        type: 'timestamptz',
        default: 'now()',
        isNullable: false,
      }),
      new TableColumn({
        name: 'version',
        type: 'int',
        default: 1,
        isNullable: false,
      }),
    ]);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('markets', 'version');
    await queryRunner.dropColumn('markets', 'updated_at');
  }
}
