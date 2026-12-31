-- Alinea la base con schema.prisma. Solo amplía tipos y permite NULL: no borra datos.
-- La app guarda NULL cuando no hay teléfono u horario, y el horario como texto libre.
ALTER TABLE `Establishment`
  MODIFY COLUMN `phone` VARCHAR(30) NULL,
  MODIFY COLUMN `hours` TEXT NULL;

ALTER TABLE `AirdropLog`
  MODIFY COLUMN `response_json` TEXT NULL;
