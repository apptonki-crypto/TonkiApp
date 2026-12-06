CREATE TABLE `Membership` (
    `membership_id` CHAR(36) NOT NULL,
    `admin_id` CHAR(36) NOT NULL,
    `amount_mxn` DECIMAL(12, 2) NOT NULL,
    `pay_asset_code` VARCHAR(12) NULL,
    `pay_asset_issuer` VARCHAR(56) NULL,
    `pay_amount` DECIMAL(20, 7) NULL,
    `pay_rate_mxn` DECIMAL(20, 8) NULL,
    `pay_destination` VARCHAR(56) NULL,
    `pay_memo` VARCHAR(28) NULL,
    `pay_network` VARCHAR(10) NULL,
    `pay_status` VARCHAR(20) NOT NULL DEFAULT 'awaiting',
    `pay_tx_hash` VARCHAR(64) NULL,
    `pay_confirmed_at` DATETIME(3) NULL,
    `starts_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Membership_pay_memo_key`(`pay_memo`),
    UNIQUE INDEX `Membership_pay_tx_hash_key`(`pay_tx_hash`),
    INDEX `Membership_admin_id_pay_status_idx`(`admin_id`, `pay_status`),
    PRIMARY KEY (`membership_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `Membership` ADD CONSTRAINT `Membership_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `User`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;
