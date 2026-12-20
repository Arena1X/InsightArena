import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
  DeleteDateColumn,
} from 'typeorm';

export enum NotificationType {
  EventCreated = 'event_created',
  MatchAdded = 'match_added',
  PredictionSubmitted = 'prediction_submitted',
  MatchResolved = 'match_resolved',
  WinnerVerified = 'winner_verified',
  EventCancelled = 'event_cancelled',
  DisputeSlaApproaching = 'dispute_sla_approaching',
  DisputeSlaBreached = 'dispute_sla_breached',
  AchievementUnlocked = 'achievement_unlocked',
  OracleResultDivergence = 'oracle_result_divergence',
  DisputeChainDriftDetected = 'dispute_chain_drift_detected',
  DisputeQuorumValidationFailed = 'dispute_quorum_validation_failed',
}

@Entity('notifications')
@Index(['user_address'])
@Index(['type'])
@Index(['read'])
@Index(['created_at'])
@Index(['user_address', 'read', 'created_at'])
export class Notification {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'varchar' })
  user_address: string;

  @Column({ type: 'varchar' })
  type: string;

  @Column({ type: 'varchar' })
  title: string;

  @Column({ type: 'text' })
  message: string;

  @Column({ type: 'jsonb', nullable: true })
  data: Record<string, unknown> | null;

  @Column({ type: 'boolean', default: false })
  read: boolean;

  /**
   * False when the user turned the in-app channel off for this type: the row
   * is then hidden from their list and only feeds email digests.
   */
  @Column({ type: 'boolean', default: true })
  in_app: boolean;

  @CreateDateColumn({ type: 'timestamp' })
  created_at: Date;

  @DeleteDateColumn()
  deleted_at: Date | null;
}
