-- CreateTable
CREATE TABLE `AdPlacement` (
    `placement_id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `price_per_day` DECIMAL(20, 7) NOT NULL,
    `price_asset_code` VARCHAR(12) NOT NULL DEFAULT 'XLM',
    `price_asset_issuer` VARCHAR(56) NULL,
    `capacity_per_day` INTEGER NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AdPlacement_code_key`(`code`),
    PRIMARY KEY (`placement_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdBooking` (
    `booking_id` CHAR(36) NOT NULL,
    `placement_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `admin_id` CHAR(36) NOT NULL,
    `start_day` CHAR(10) NOT NULL,
    `end_day` CHAR(10) NOT NULL,
    `days` INTEGER NOT NULL,
    `price_per_day` DECIMAL(20, 7) NOT NULL,
    `amount` DECIMAL(20, 7) NOT NULL,
    `target_type` VARCHAR(20) NOT NULL DEFAULT 'establishment',
    `target_post_id` CHAR(36) NULL,
    `title` VARCHAR(150) NOT NULL,
    `image_url` VARCHAR(2048) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'awaiting_payment',
    `hold_expires_at` DATETIME(3) NOT NULL,
    `idempotency_key` VARCHAR(64) NOT NULL,
    `pay_asset_code` VARCHAR(12) NULL,
    `pay_asset_issuer` VARCHAR(56) NULL,
    `pay_amount` DECIMAL(20, 7) NULL,
    `pay_destination` VARCHAR(56) NULL,
    `pay_network` VARCHAR(10) NULL,
    `pay_memo` VARCHAR(28) NULL,
    `pay_tx_hash` VARCHAR(64) NULL,
    `pay_confirmed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AdBooking_pay_memo_key`(`pay_memo`),
    UNIQUE INDEX `AdBooking_pay_tx_hash_key`(`pay_tx_hash`),
    INDEX `AdBooking_placement_id_status_start_day_end_day_idx`(`placement_id`, `status`, `start_day`, `end_day`),
    INDEX `AdBooking_establishment_id_created_at_idx`(`establishment_id`, `created_at` DESC),
    INDEX `AdBooking_status_hold_expires_at_idx`(`status`, `hold_expires_at`),
    UNIQUE INDEX `AdBooking_admin_id_idempotency_key_key`(`admin_id`, `idempotency_key`),
    PRIMARY KEY (`booking_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdEvent` (
    `event_id` CHAR(36) NOT NULL,
    `booking_id` CHAR(36) NOT NULL,
    `placement_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `day` CHAR(10) NOT NULL,
    `dedupe_key` CHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AdEvent_dedupe_key_key`(`dedupe_key`),
    INDEX `AdEvent_booking_id_type_day_idx`(`booking_id`, `type`, `day`),
    INDEX `AdEvent_placement_id_type_day_idx`(`placement_id`, `type`, `day`),
    INDEX `AdEvent_user_id_idx`(`user_id`),
    PRIMARY KEY (`event_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Campaign` (
    `campaign_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `admin_id` CHAR(36) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `budget_amount` DECIMAL(20, 7) NOT NULL,
    `asset_code` VARCHAR(12) NOT NULL DEFAULT 'USDC',
    `asset_issuer` VARCHAR(56) NOT NULL,
    `network` VARCHAR(10) NOT NULL DEFAULT 'testnet',
    `start_day` CHAR(10) NOT NULL,
    `end_day` CHAR(10) NOT NULL,
    `criteria` VARCHAR(20) NOT NULL DEFAULT 'visits',
    `max_winners` INTEGER NOT NULL,
    `min_qualified_visits` INTEGER NOT NULL DEFAULT 1,
    `merchant_wallet` VARCHAR(56) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'draft',
    `blocked_reason` VARCHAR(255) NULL,
    `blend_pool_id` VARCHAR(64) NULL,
    `blend_position_id` VARCHAR(64) NULL,
    `closed_at` DATETIME(3) NULL,
    `approved_at` DATETIME(3) NULL,
    `approved_by_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `Campaign_establishment_id_status_idx`(`establishment_id`, `status`),
    INDEX `Campaign_admin_id_created_at_idx`(`admin_id`, `created_at` DESC),
    INDEX `Campaign_status_end_day_idx`(`status`, `end_day`),
    PRIMARY KEY (`campaign_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignLedgerEntry` (
    `entry_id` CHAR(36) NOT NULL,
    `campaign_id` CHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `amount` DECIMAL(20, 7) NOT NULL,
    `asset_code` VARCHAR(12) NOT NULL,
    `asset_issuer` VARCHAR(56) NULL,
    `network` VARCHAR(10) NOT NULL,
    `tx_hash` VARCHAR(64) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `idempotency_key` VARCHAR(80) NOT NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CampaignLedgerEntry_idempotency_key_key`(`idempotency_key`),
    INDEX `CampaignLedgerEntry_campaign_id_kind_status_idx`(`campaign_id`, `kind`, `status`),
    INDEX `CampaignLedgerEntry_tx_hash_idx`(`tx_hash`),
    PRIMARY KEY (`entry_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignReconciliation` (
    `reconciliation_id` CHAR(36) NOT NULL,
    `campaign_id` CHAR(36) NOT NULL,
    `principal` DECIMAL(20, 7) NOT NULL,
    `fees` DECIMAL(20, 7) NOT NULL,
    `realized_yield` DECIMAL(20, 7) NOT NULL,
    `expected_amount` DECIMAL(20, 7) NOT NULL,
    `actual_amount` DECIMAL(20, 7) NOT NULL,
    `shortfall` DECIMAL(20, 7) NOT NULL,
    `net_yield` DECIMAL(20, 7) NOT NULL,
    `has_pending_withdraw` BOOLEAN NOT NULL DEFAULT false,
    `status` VARCHAR(20) NOT NULL,
    `reason` VARCHAR(255) NULL,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CampaignReconciliation_campaign_id_key`(`campaign_id`),
    PRIMARY KEY (`reconciliation_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignSnapshot` (
    `snapshot_id` CHAR(36) NOT NULL,
    `campaign_id` CHAR(36) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending_approval',
    `frozen_at` DATETIME(3) NOT NULL,
    `total_customers_amount` DECIMAL(20, 7) NOT NULL,
    `merchant_amount` DECIMAL(20, 7) NOT NULL,
    `entries_hash` CHAR(64) NOT NULL,
    `approved_by_user_id` CHAR(36) NULL,
    `approved_at` DATETIME(3) NULL,
    `rejected_reason` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CampaignSnapshot_campaign_id_key`(`campaign_id`),
    PRIMARY KEY (`snapshot_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignSnapshotEntry` (
    `entry_id` CHAR(36) NOT NULL,
    `snapshot_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `wallet_address` VARCHAR(56) NOT NULL,
    `qualified_visits` INTEGER NOT NULL,
    `tonkis` INTEGER NOT NULL,
    `spent` DECIMAL(12, 2) NOT NULL,
    `score` DECIMAL(20, 7) NOT NULL,
    `rank` INTEGER NOT NULL,
    `amount` DECIMAL(20, 7) NOT NULL,

    INDEX `CampaignSnapshotEntry_user_id_idx`(`user_id`),
    UNIQUE INDEX `CampaignSnapshotEntry_snapshot_id_user_id_key`(`snapshot_id`, `user_id`),
    PRIMARY KEY (`entry_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignPayout` (
    `payout_id` CHAR(36) NOT NULL,
    `campaign_id` CHAR(36) NOT NULL,
    `snapshot_entry_id` CHAR(36) NULL,
    `recipient_type` VARCHAR(20) NOT NULL,
    `user_id` CHAR(36) NULL,
    `wallet_address` VARCHAR(56) NOT NULL,
    `amount` DECIMAL(20, 7) NOT NULL,
    `asset_code` VARCHAR(12) NOT NULL,
    `asset_issuer` VARCHAR(56) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `idempotency_key` VARCHAR(80) NOT NULL,
    `tx_hash` VARCHAR(64) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `last_error` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `CampaignPayout_snapshot_entry_id_key`(`snapshot_entry_id`),
    UNIQUE INDEX `CampaignPayout_idempotency_key_key`(`idempotency_key`),
    UNIQUE INDEX `CampaignPayout_tx_hash_key`(`tx_hash`),
    INDEX `CampaignPayout_campaign_id_status_idx`(`campaign_id`, `status`),
    PRIMARY KEY (`payout_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PromoOptIn` (
    `opt_in_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `opted_in` BOOLEAN NOT NULL,
    `opted_in_at` DATETIME(3) NULL,
    `opted_out_at` DATETIME(3) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `PromoOptIn_establishment_id_opted_in_idx`(`establishment_id`, `opted_in`),
    UNIQUE INDEX `PromoOptIn_user_id_establishment_id_key`(`user_id`, `establishment_id`),
    PRIMARY KEY (`opt_in_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InactivityEpisode` (
    `episode_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `last_visit_day` CHAR(10) NOT NULL,
    `detected_day` CHAR(10) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `InactivityEpisode_establishment_id_detected_day_idx`(`establishment_id`, `detected_day`),
    UNIQUE INDEX `InactivityEpisode_user_id_establishment_id_last_visit_day_key`(`user_id`, `establishment_id`, `last_visit_day`),
    PRIMARY KEY (`episode_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Coupon` (
    `coupon_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `establishment_id` CHAR(36) NOT NULL,
    `episode_id` CHAR(36) NULL,
    `code` VARCHAR(12) NOT NULL,
    `title` VARCHAR(150) NOT NULL,
    `benefit` VARCHAR(255) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'issued',
    `redeemed_at` DATETIME(3) NULL,
    `redeemed_by_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Coupon_episode_id_key`(`episode_id`),
    UNIQUE INDEX `Coupon_code_key`(`code`),
    INDEX `Coupon_user_id_status_idx`(`user_id`, `status`),
    INDEX `Coupon_establishment_id_status_idx`(`establishment_id`, `status`),
    PRIMARY KEY (`coupon_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxMessage` (
    `message_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `title` VARCHAR(150) NOT NULL,
    `body` TEXT NOT NULL,
    `coupon_id` CHAR(36) NULL,
    `read_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `InboxMessage_coupon_id_key`(`coupon_id`),
    INDEX `InboxMessage_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    PRIMARY KEY (`message_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `JobRun` (
    `run_id` CHAR(36) NOT NULL,
    `job_name` VARCHAR(40) NOT NULL,
    `run_day` CHAR(10) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'running',
    `stats` JSON NULL,
    `started_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,

    UNIQUE INDEX `JobRun_job_name_run_day_key`(`job_name`, `run_day`),
    PRIMARY KEY (`run_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AdBooking` ADD CONSTRAINT `AdBooking_placement_id_fkey` FOREIGN KEY (`placement_id`) REFERENCES `AdPlacement`(`placement_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdBooking` ADD CONSTRAINT `AdBooking_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdBooking` ADD CONSTRAINT `AdBooking_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdBooking` ADD CONSTRAINT `AdBooking_target_post_id_fkey` FOREIGN KEY (`target_post_id`) REFERENCES `Post`(`post_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdEvent` ADD CONSTRAINT `AdEvent_booking_id_fkey` FOREIGN KEY (`booking_id`) REFERENCES `AdBooking`(`booking_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdEvent` ADD CONSTRAINT `AdEvent_placement_id_fkey` FOREIGN KEY (`placement_id`) REFERENCES `AdPlacement`(`placement_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdEvent` ADD CONSTRAINT `AdEvent_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdEvent` ADD CONSTRAINT `AdEvent_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Campaign` ADD CONSTRAINT `Campaign_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Campaign` ADD CONSTRAINT `Campaign_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Campaign` ADD CONSTRAINT `Campaign_approved_by_user_id_fkey` FOREIGN KEY (`approved_by_user_id`) REFERENCES `User`(`user_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignLedgerEntry` ADD CONSTRAINT `CampaignLedgerEntry_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `Campaign`(`campaign_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignReconciliation` ADD CONSTRAINT `CampaignReconciliation_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `Campaign`(`campaign_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignSnapshot` ADD CONSTRAINT `CampaignSnapshot_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `Campaign`(`campaign_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignSnapshot` ADD CONSTRAINT `CampaignSnapshot_approved_by_user_id_fkey` FOREIGN KEY (`approved_by_user_id`) REFERENCES `User`(`user_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignSnapshotEntry` ADD CONSTRAINT `CampaignSnapshotEntry_snapshot_id_fkey` FOREIGN KEY (`snapshot_id`) REFERENCES `CampaignSnapshot`(`snapshot_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignSnapshotEntry` ADD CONSTRAINT `CampaignSnapshotEntry_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignPayout` ADD CONSTRAINT `CampaignPayout_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `Campaign`(`campaign_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignPayout` ADD CONSTRAINT `CampaignPayout_snapshot_entry_id_fkey` FOREIGN KEY (`snapshot_entry_id`) REFERENCES `CampaignSnapshotEntry`(`entry_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignPayout` ADD CONSTRAINT `CampaignPayout_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PromoOptIn` ADD CONSTRAINT `PromoOptIn_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PromoOptIn` ADD CONSTRAINT `PromoOptIn_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InactivityEpisode` ADD CONSTRAINT `InactivityEpisode_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InactivityEpisode` ADD CONSTRAINT `InactivityEpisode_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Coupon` ADD CONSTRAINT `Coupon_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Coupon` ADD CONSTRAINT `Coupon_establishment_id_fkey` FOREIGN KEY (`establishment_id`) REFERENCES `Establishment`(`establishment_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Coupon` ADD CONSTRAINT `Coupon_episode_id_fkey` FOREIGN KEY (`episode_id`) REFERENCES `InactivityEpisode`(`episode_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Coupon` ADD CONSTRAINT `Coupon_redeemed_by_user_id_fkey` FOREIGN KEY (`redeemed_by_user_id`) REFERENCES `User`(`user_id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InboxMessage` ADD CONSTRAINT `InboxMessage_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InboxMessage` ADD CONSTRAINT `InboxMessage_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `Coupon`(`coupon_id`) ON DELETE SET NULL ON UPDATE CASCADE;

