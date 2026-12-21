<?php

require_once(ROOT_DIR . 'lib/Database/namespace.php');
require_once(ROOT_DIR . 'lib/Database/Commands/namespace.php');

/**
 * Baithak: password reset by an emailed link.
 * The old password keeps working until the user sets a new one with the link.
 * Only a SHA-256 hash of each link token is stored. A token works once and expires after one hour.
 */
class BaithakPasswordReset
{
    public const LIFETIME_MINUTES = 60;

    private static function EnsureTable(): void
    {
        ServiceLocator::GetDatabase()->Execute(new AdHocCommand(
            'CREATE TABLE IF NOT EXISTS `baithak_password_resets` (
                `token_hash` CHAR(64) NOT NULL PRIMARY KEY,
                `user_id` INT UNSIGNED NOT NULL,
                `expires_at` DATETIME NOT NULL,
                KEY `user_id` (`user_id`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        ));
    }

    /** Creates a new link token for the user. Earlier tokens of this user stop working. */
    public static function CreateToken(int $userId): string
    {
        self::EnsureTable();
        self::DeleteForUser($userId);
        $token = bin2hex(random_bytes(32));
        $c = new AdHocCommand('INSERT INTO `baithak_password_resets` (`token_hash`, `user_id`, `expires_at`) VALUES (@hash, @user, DATE_ADD(NOW(), INTERVAL ' . self::LIFETIME_MINUTES . ' MINUTE))');
        $c->AddParameter(new Parameter('@hash', hash('sha256', $token)));
        $c->AddParameter(new Parameter('@user', $userId));
        ServiceLocator::GetDatabase()->Execute($c);
        return $token;
    }

    /** Returns the user id for a valid, unexpired token, or null. */
    public static function FindUserId(string $token): ?int
    {
        if (!preg_match('/^[0-9a-f]{64}$/', $token)) {
            return null;
        }
        self::EnsureTable();
        $c = new AdHocCommand('SELECT `user_id` FROM `baithak_password_resets` WHERE `token_hash` = @hash AND `expires_at` > NOW()');
        $c->AddParameter(new Parameter('@hash', hash('sha256', $token)));
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $row = $reader->GetRow();
        $reader->Free();
        return $row ? (int)$row['user_id'] : null;
    }

    public static function DeleteForUser(int $userId): void
    {
        $c = new AdHocCommand('DELETE FROM `baithak_password_resets` WHERE `user_id` = @user OR `expires_at` <= NOW()');
        $c->AddParameter(new Parameter('@user', $userId));
        ServiceLocator::GetDatabase()->Execute($c);
    }
}
