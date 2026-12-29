-- Tarjetas #4 y #5: parte del campaign en la posición de Blend de la wallet de campaigns.
-- Todos los campaigns comparten una wallet (una posición por pool); cada uno guarda cuántos
-- bTokens le tocaron en su supply y al cerrar retira solo esos. Solo agrega una columna nula.
ALTER TABLE `Campaign`
  ADD COLUMN `blend_b_tokens` DECIMAL(20, 7) NULL;
