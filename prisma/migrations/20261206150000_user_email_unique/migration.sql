-- Un correo, una cuenta. Antes: scripts/merge-duplicate-users.ts para fusionar duplicados.
CREATE UNIQUE INDEX `User_email_key` ON `User`(`email`);
