-- AlterTable
ALTER TABLE `AirdropConfig`
  ADD COLUMN `criteria` VARCHAR(10) NOT NULL DEFAULT 'tonkis',
  ADD COLUMN `audience` VARCHAR(10) NOT NULL DEFAULT 'all';
