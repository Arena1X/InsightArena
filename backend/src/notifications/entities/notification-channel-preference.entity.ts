import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { NotificationChannel } from './notification-preference.entity';
import { NotificationType } from './notification.entity';

/**
 * A user's explicit choice for one notification type on one channel. Only
 * choices the user has made are stored; everything else resolves through
 * `isChannelEnabled` in ../channel-preferences.ts.
 */
@Entity('notification_channel_preferences')
@Index(['userId', 'type', 'channel'], { unique: true })
export class NotificationChannelPreference {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', enum: NotificationType })
  type: NotificationType;

  @Column({ type: 'varchar', enum: NotificationChannel })
  channel: NotificationChannel;

  @Column({ type: 'boolean' })
  enabled: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
