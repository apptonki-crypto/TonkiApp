-- AlterTable
ALTER TABLE `AdBooking` ADD COLUMN `campaign_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `Campaign` ADD COLUMN `idempotency_key` VARCHAR(64) NULL;

-- CreateIndex
CREATE INDEX `AdBooking_campaign_id_idx` ON `AdBooking`(`campaign_id`);

-- CreateIndex
CREATE UNIQUE INDEX `Campaign_admin_id_idempotency_key_key` ON `Campaign`(`admin_id`, `idempotency_key`);

-- AddForeignKey
ALTER TABLE `AdBooking` ADD CONSTRAINT `AdBooking_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `Campaign`(`campaign_id`) ON DELETE SET NULL ON UPDATE CASCADE;

